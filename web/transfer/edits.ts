import type { Images } from '../images.ts'
import type { Package, Texture, Workspace } from '../workspace.ts'
import type { Assembly, Drawing, Picture, Plane, Replacement } from './protocol.ts'
import { trimEdits } from './history.ts'
import { waves } from './waves.ts'

export type Change = { row: Texture; edit: Replacement }
export type Progress = (done: number, total: number, label: string) => void
export type Draft = { pack: Package; result: Assembly }
type State = Map<string, Draft>
const editKey = (e: Replacement) => JSON.stringify([e.path, e.level])

function fromDocument(edit: Drawing, prior?: Replacement): Drawing {
  if (edit.base === 'original') return edit
  const result = { ...edit, base: 'original' as const }
  if (!prior) return result
  if ('input' in prior) return { ...result, under: { picture: prior, templates: [] } }
  return { ...result, under: { ...prior.under, templates: [...(prior.under?.templates ?? []), prior.template] } }
}

/** A transaction is visible only once every affected package has built successfully.
 * History stores file references. Never quantize the result of a previous lossy edit again. */
export class Edits {
  private readonly workspace: Workspace
  private readonly images: Images
  private past: State[] = []
  private future: State[] = []
  private state: State = new Map()
  private batchRunning = false
  modified = new Set<string>()
  constructor(workspace: Workspace, images: Images) {
    this.workspace = workspace
    this.images = images
  }
  private changed: State = new Map()
  private readonly byLevel = new Map<string, Map<string, Replacement>>()
  get documents(): ReadonlyMap<string, Draft> { return this.state }
  get drafts(): ReadonlyMap<string, Draft> { return this.changed }
  get busy() { return this.batchRunning }
  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }

  private publish(next: State) {
    const changed = new Set([...this.state.keys(), ...next.keys()])
    const entries = Array.from(changed).filter(id => this.state.get(id) !== next.get(id)).map(id => ({
      id, file: next.get(id)?.result.file ?? this.state.get(id)!.pack.original,
    }))
    this.state = next
    this.changed = new Map([...next].filter(([, entry]) => entry.result.bytes > 0))
    this.modified = new Set([...this.changed].flatMap(([id, entry]) => entry.result.changed.map(path => id + ':' + path)))
    this.byLevel.clear()
    for (const [id, entry] of next) this.byLevel.set(id, new Map(entry.result.edits.map(e => [editKey(e), e])))
    this.images.clear()
    this.workspace.switchFiles(entries)
  }

  undo() {
    if (!this.past.length || this.batchRunning) return
    this.future.push(this.state)
    trimEdits(this.future)
    this.publish(this.past.pop()!)
  }
  redo() {
    if (!this.future.length || this.batchRunning) return
    this.past.push(this.state)
    trimEdits(this.past)
    this.publish(this.future.pop()!)
  }
  forget(ids: string[]) {
    const closed = new Set(ids)
    for (const id of ids) {
      this.state.delete(id)
      this.changed.delete(id)
      this.byLevel.delete(id)
    }
    this.past = []
    this.future = []
    this.modified = new Set([...this.modified].filter(k => !closed.has(k.split(':')[0]!)))
  }
  async canvas(row: Texture, edit: Drawing, plane: Plane, thumbnail = false) {
    const draft = this.changed.get(row.pack)
    edit = fromDocument(edit, this.byLevel.get(row.pack)?.get(editKey(edit)))
    return this.workspace.library.transfer(row.pack, {
      kind: 'canvas', edit, plane, thumbnail, ...(draft && { original: draft.pack.original }),
    })
  }
  async preview(row: Texture, edit: Picture) {
    const draft = this.state.get(row.pack)
    return this.workspace.library.transfer(row.pack, {
      kind: 'preview', edit, ...(draft && { original: draft.pack.original }),
    })
  }
  async apply(changes: Change[], signal: AbortSignal, progress: Progress) {
    const plans = new Map<string, Map<string, Replacement>>()
    for (const { row, edit } of changes) {
      let pending = plans.get(row.pack)
      if (!pending) {
        const previous = this.state.get(row.pack)?.result.edits ?? []
        pending = new Map(previous.map(e => [editKey(e), e]))
        plans.set(row.pack, pending)
      }
      const key = editKey(edit)
      pending.set(key, 'template' in edit ? fromDocument(edit, pending.get(key)) : edit)
    }
    await this.commit(new Map([...plans].map(([id, edits]) => [id, [...edits.values()]])), signal, progress)
  }
  async reset(ids: string[], signal: AbortSignal, progress: Progress, remove?: Replacement) {
    const plans = new Map<string, Replacement[]>()
    for (const id of ids) {
      const current = this.state.get(id)
      if (current) plans.set(id, remove ? current.result.edits.filter(e => e !== remove) : [])
    }
    await this.commit(plans, signal, progress)
  }
  // Replace all documents in one transaction. Preserve the prior project in Undo.
  async restore(plans: Map<string, Replacement[]>, signal: AbortSignal, progress: Progress) {
    const next = new Map(plans)
    for (const id of this.state.keys()) if (!next.has(id)) next.set(id, [])
    await this.commit(next, signal, progress)
  }
  private async commit(plans: Map<string, Replacement[]>, signal: AbortSignal, progress: Progress) {
    if (this.batchRunning) throw new Error('Выполняется другая сборка.')
    this.batchRunning = true
    try {
      const next = new Map(this.state)
      const packs = new Map(this.workspace.get().packages.map(p => [p.id, p]))
      const jobs = [...plans].map(([id, edits]) => {
        const pack = packs.get(id)
        if (!pack?.catalog) throw new Error('Пакет закрыт.')
        return { id, pack, parts: waves(pack.catalog.textures, edits) }
      })
      const total = jobs.reduce((n, job) => n + job.parts.length, 0)
      // One imported image or batch template can span several workers. Preserve identity
      // across structured clones so history and projects store one copy per source.
      const images = new Map<File, File>()
      let done = 0, touched = false
      for (const { id, pack, parts } of jobs) {
        if (next.delete(id)) touched = true
        let original = this.state.has(id) ? pack.original : undefined
        let result: Assembly | undefined
        for (const edits of parts) {
          signal.throwIfAborted()
          progress(done++, total, pack.name)
          const inputs = edits.map(edit => {
            if ('template' in edit || edit.frozen) return edit
            const input = images.get(edit.input)
            return input ? { ...edit, input, frozen: true } : edit
          })
          // Each verified copy is the next wave's source. The visible package
          // stays untouched until ALL packages and all disjoint waves succeed.
          const part = await this.workspace.library.transfer(id, {
            kind: 'assemble', edits: inputs, ...(original && { original }),
          })
          part.edits = inputs.map((edit, index) => {
            if ('template' in edit || edit.frozen) return edit
            const stored = part.edits[index]
            if (!stored || !('input' in stored) || !stored.frozen) throw new Error('Нет сохранённого изображения.')
            images.set(edit.input, stored.input)
            return stored
          })
          if (part.bytes) original = part.file
          else part.file = original ?? pack.original
          if (!result) result = part
          else {
            result.file = part.file
            result.bytes += part.bytes
            result.levels += part.levels
            result.edits.push(...part.edits)
            result.changed.push(...part.changed)
          }
        }
        if (result && (result.bytes || result.edits.some(e => 'template' in e))) {
          next.set(id, { pack, result })
          touched = true
        }
      }
      signal.throwIfAborted()
      if (!touched) throw new Error('После кодирования данные не изменились. Исходная копия сохранена.')
      this.past.push(this.state)
      trimEdits(this.past)
      this.future = []
      this.publish(next)
    } finally { this.batchRunning = false }
  }
}
