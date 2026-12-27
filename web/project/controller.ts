import type { Address, ProjectState, SavedProject, Source } from './format.ts'
import type { Open, Save, Stored } from './worker.ts'
import type { Package, Texture } from '../workspace.ts'
import type { Edits, Progress } from '../transfer/edits.ts'
import type { Replacement } from '../transfer/protocol.ts'

declare const PROJECT_CODE: string

// Hashing, parsing and embedding PNGs must not block drawing. Workers only live for one request.
function execute(job: Save, signal: AbortSignal): Promise<Stored>
function execute(job: Open, signal: AbortSignal): Promise<SavedProject>
async function execute(job: Open | Save, signal: AbortSignal) {
  signal.throwIfAborted()
  const url = URL.createObjectURL(new Blob([PROJECT_CODE], { type: 'text/javascript' }))
  let worker: Worker | undefined
  let abort: (() => void) | undefined
  try {
    return await new Promise<Stored | SavedProject>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker = new Worker(url)
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result)
      worker.onerror = event => reject(new Error(event.message || 'Ошибка обработки проекта.'))
      worker.onmessageerror = () => reject(new Error('Ошибка передачи проекта.'))
      worker.postMessage(job)
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    worker?.terminate()
    URL.revokeObjectURL(url)
  }
}

export const address = (t: Texture): Address => ({ file: t.file, texture: t.path })
const source = ({ path, original }: Package): Source => ({ path, original })
const cache = new WeakMap<File, string>()

export function resolveProject(state: ProjectState, packages: Package[]) {
  const files = new Map(packages.map(p => [p.path, p]))
  const required = new Set<Package>()
  const rows = new Map<Package, Map<string, Texture>>()
  const resolve = ({ file, texture }: Address, level: number) => {
    const pack = files.get(file)
    if (!pack?.catalog) throw new Error('Сначала откройте оригинал: ' + file)
    let byPath = rows.get(pack)
    if (!byPath) {
      byPath = new Map(pack.rows.map(t => [t.path, t]))
      rows.set(pack, byPath)
    }
    const row = byPath.get(texture)
    if (!row?.item.levels[level]) throw new Error(`Не найдено: ${file} / ${texture}, MIP ${level}.`)
    required.add(pack)
    const palette = row.item.palette
    if (palette && 'external' in palette) {
      const name = palette.external.packageName + '.utx'
      const owners = packages.filter(p => p.name.toLowerCase() === name.toLowerCase())
      if (owners.length !== 1 || !owners[0]?.catalog) throw new Error('Откройте один оригинал палитры: ' + name)
      required.add(owners[0])
    }
    return row
  }
  const plans = new Map<string, Replacement[]>()
  for (const { file, edit } of state.documents) {
    const row = resolve({ file, texture: edit.path }, edit.level)
    const edits = plans.get(row.pack) ?? []
    edits.push(edit)
    plans.set(row.pack, edits)
  }
  if (state.pending) {
    const { targets, level } = state.pending
    const unique = new Set(targets.map(t => resolve(t, level).id))
    if (unique.size !== targets.length) throw new Error('Повторяющиеся цели в проекте.')
  }
  return { sources: [...required].map(source), plans }
}

export async function encodeProject(state: ProjectState, packages: Package[], signal: AbortSignal) {
  const { sources } = resolveProject(state, packages)
  const hashes = new Map<string, string>()
  for (const s of sources) {
    const hash = cache.get(s.original)
    if (hash) hashes.set(s.path, hash)
  }
  const result = await execute({ kind: 'save', sources, state, hashes }, signal)
  for (const s of sources) cache.set(s.original, result.hashes.get(s.path)!)
  return { blob: result.blob, names: sources.map(s => s.path) }
}

export async function restoreProject(blob: Blob, packages: Package[], edits: Edits, signal: AbortSignal, progress: Progress) {
  const project = await execute({ kind: 'open', blob, sources: packages.map(source) }, signal)
  const { sources, plans } = resolveProject(project.state, packages)
  const checked = new Set(project.sources.map(s => s.path))
  if (sources.some(s => !checked.has(s.path))) throw new Error('В проекте отсутствует контрольная сумма палитры.')
  signal.throwIfAborted()
  if (plans.size || edits.documents.size) await edits.restore(plans, signal, progress)
  return project.state
}
