import { parseTemplate, serialize, type Template } from '../../src/graphics/index.ts'
import { parseRecipe, serializeRecipe, type Asset, type Operation } from '../../src/sdk/index.ts'
import { packagePath } from '../../src/transfer/index.ts'
import { sha256 } from '../../src/sdk/sources.ts'
import type { Picture, Replacement } from '../transfer/protocol.ts'
import { toRecipe, type DocumentTarget } from '../transfer/recipe.ts'

export type Address = { file: string; texture: string }
export type Pending = { targets: Address[]; level: number; template: Template; resume?: string }
export type ProjectView = {
  layout: 'tiles' | 'small' | 'list' | 'details'; size: number; bg: number; selection: Address[]
}
export type ProjectState = { documents: DocumentTarget[]; view: ProjectView; pending?: Pending }
export type Source = { path: string; original: File }
export type SavedProject = { state: ProjectState; sources: { path: string; hash: string }[] }
const max = 160 * 1024 * 1024

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new Error('Повреждённый или несовместимый проект UTX Engine.')
}
function validAddress(a: Address) {
  return a && typeof a.file === 'string' && a.file.length <= 4096 &&
    typeof a.texture === 'string' && a.texture.length > 0 && a.texture.length <= 1024
}
function required(state: ProjectState) {
  return new Set([...state.documents.map(d => d.file), ...state.pending?.targets.map(t => t.file) ?? []])
}
export async function checksum(source: Source) {
  return { path: packagePath(source.path), hash: await sha256(new Uint8Array(await source.original.arrayBuffer())) }
}

/** Files are read only to pin their identities. The project never embeds an original or a generated UTX. */
export async function saveProject(state: ProjectState, originals: Source[], known = new Map<string, string>()) {
  const sources: SavedProject['sources'] = []
  const missing = required(state)
  for (const original of originals) {
    const hash = known.get(original.path)
    if (hash) sources.push({ path: packagePath(original.path), hash })
    else {
      const source = await checksum(original)
      sources.push(source)
      known.set(source.path, source.hash)
    }
    missing.delete(original.path)
  }
  ensure(!missing.size && sources.length > 0 && sources.length <= 10000 &&
    new Set(sources.map(s => s.path)).size === sources.length)
  const { recipe, sessions, names } = await toRecipe(state.documents)
  const pending = state.pending && { ...state.pending, template: JSON.parse(serialize(state.pending.template)) }
  const blob = new Blob([JSON.stringify({ version: 1, format: 'utxproj', sources, view: state.view, pending,
    recipe: JSON.parse(serializeRecipe(recipe)), sessions, names })], { type: 'application/json' })
  if (blob.size > max) throw new Error('Размер проекта превышает 160 МиБ.')
  return blob
}

function restoreStack(assets: Map<string, Asset>, pictures: Map<string, File>, ops: Operation[],
  sessions: Record<string, string>, sessionTemplates: Map<string, Set<string>>): Replacement {
  const { texture: path, level } = ops[0]!
  const templates: Template[] = []
  let picture: Picture | undefined
  for (const op of ops) {
    const asset = assets.get(op.asset)!
    if (asset.kind === 'png') {
      ensure(!templates.length && !picture)
      picture = { path, level, frozen: true, input: pictures.get(asset.id)!, fit: asset.fit, smooth: asset.smooth }
    } else templates.push(asset.template)
  }
  const template = templates.pop()
  if (!template) { ensure(picture); return picture }
  const last = ops.at(-1)!
  const session = sessions[last.id]
  ensure(Object.hasOwn(sessions, last.id) && typeof session === 'string' && session.length > 0 && session.length <= 128)
  // Structured cloning across worker waves can give one session several equal template objects.
  const keys = sessionTemplates.get(session) ?? new Set<string>()
  if (keys.size && !keys.has(last.asset)) {
    const other = assets.get(keys.values().next().value!)!
    ensure(other.kind === 'template' && serialize(other.template) === serialize(template))
  }
  keys.add(last.asset)
  sessionTemplates.set(session, keys)
  return { path, level, session, base: 'original', template,
    ...(picture || templates.length ? { under: { ...(picture && { picture }), templates } } : {}) }
}

export async function readProject(blob: Blob): Promise<SavedProject> {
  ensure(blob.size <= max)
  const input = JSON.parse(await blob.text())
  ensure(input?.format === 'utxproj' && input.version === 1 && Array.isArray(input.sources) &&
    input.sources.length && input.sources.length <= 10000 && input.sessions && input.names &&
    [input.names, input.sessions].every(obj => typeof obj === 'object' && !Array.isArray(obj)))
  const paths = new Set<string>()
  const sources: SavedProject['sources'] = []
  for (const s of input.sources) {
    ensure(s && typeof s.path === 'string' && packagePath(s.path) === s.path &&
      typeof s.hash === 'string' && /^[a-f0-9]{64}$/.test(s.hash) && !paths.has(s.path))
    paths.add(s.path)
    sources.push({ path: s.path, hash: s.hash })
  }
  const { view, pending } = input
  ensure(view && ['tiles','small','list','details'].includes(view.layout) &&
    Number.isInteger(view.size) && view.size >= 32 && view.size <= 256 &&
    Number.isInteger(view.bg) && view.bg >= 0 && view.bg <= 4 && Array.isArray(view.selection) &&
    view.selection.length <= 100000 && view.selection.every(validAddress))
  if (pending !== undefined) {
    ensure(pending && Array.isArray(pending.targets) && pending.targets.length && pending.targets.length <= 100000 &&
      pending.targets.every(validAddress) && Number.isInteger(pending.level) && pending.level >= 0 && pending.level <= 12 &&
      (pending.resume === undefined || (typeof pending.resume === 'string' && pending.resume.length <= 128)))
  }
  const recipe = parseRecipe(JSON.stringify(input.recipe))
  const assets = new Map(recipe.assets.map(a => [a.id, a]))
  const pictures = new Map<string, File>()
  for (const a of recipe.assets) if (a.kind === 'png') {
    const name = input.names[a.id]
    ensure(typeof name === 'string' && name.length <= 255 && !/[/\\\0]/.test(name))
    pictures.set(a.id, new File([new Uint8Array(a.png)], name, { type: 'image/png' }))
  }
  const stacks = new Map<string, Operation[]>()
  for (const op of recipe.operations) {
    ensure(op.enabled !== false && !op.expected && !op.pendingPin)
    const key = JSON.stringify([op.file, op.texture.toLowerCase(), op.level])
    const list = stacks.get(key) ?? []
    list.push(op)
    stacks.set(key, list)
  }
  const sessions = new Map<string, Set<string>>()
  const documents = [...stacks.values()].map(ops => ({
    file: ops[0]!.file, edit: restoreStack(assets, pictures, ops, input.sessions, sessions),
  }))
  const state: ProjectState = { documents, view, ...(pending && { pending: {
    level: pending.level, targets: pending.targets, template: parseTemplate(JSON.stringify(pending.template)),
    ...(pending.resume && { resume: pending.resume }),
  } }) }
  const needed = required(state)
  ensure(needed.size > 0 && [...needed].every(name => paths.has(name)))
  return { sources, state }
}

export async function matchProject(project: SavedProject, originals: Source[]) {
  const available = new Map(originals.map(s => [s.path, s]))
  const missing = project.sources.filter(s => !available.has(s.path))
  if (missing.length) throw new Error('Сначала откройте оригиналы: ' + missing.map(s => s.path).join(', '))
  for (const { path, hash } of project.sources) {
    if ((await checksum(available.get(path)!)).hash !== hash) {
      throw new Error('Оригинал изменился: ' + path + '. Проект не применён.')
    }
  }
}
