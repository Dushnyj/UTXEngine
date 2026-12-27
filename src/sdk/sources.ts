import { MAX_FILE_BYTES, openUtx, readPalette, UtxError, type PaletteLink, type TextureInfo, type UtxPackage } from '../utx/index.ts'
import { readLevel } from '../utx/envelope.ts'
import { digest, filePath } from './recipe.ts'
import { SdkError, type Diagnostic, type Fingerprint, type Original } from './types.ts'

export function failure(error: unknown, stage: Diagnostic['stage'], code: Diagnostic['code']): Diagnostic {
  if (error instanceof SdkError) return error.diagnostic
  const cause = error instanceof UtxError ? { code: error.code,
    ...(error.offset !== undefined && { offset: error.offset }) } : undefined
  if (cause?.code === 'container') code = 'unsupported-container'
  if (cause?.code === 'verify') { stage = 'verify'; code = 'verify-failed' }
  return { severity: 'error', stage, code, message: error instanceof Error ? error.message : String(error),
    ...(cause && { cause }) }
}

function problem(code: Diagnostic['code'], message: string, file: string, dependency?: string): never {
  throw new SdkError({ code, message, file, stage: 'source', severity: 'error', ...(dependency && { dependency }) })
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('SHA-256 requires Web Crypto in a secure context')
  const result = await subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(result), v => v.toString(16).padStart(2, '0')).join('')
}

type Source = { path: string; name: string; load(): Promise<{ bytes: Uint8Array<ArrayBuffer>; hash: string }> }

function register(input: Original): Source {
  const path = filePath(input.path)
  if (!path) problem('invalid-source', 'Expected a relative UTX path', input.path)
  const name = path.split('/').at(-1)!
  function copy(bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_FILE_BYTES) {
      problem('invalid-source', 'Invalid UTX buffer or size', input.path)
    }
    return new Uint8Array(bytes)
  }
  if ('bytes' in input) {
    const bytes = copy(input.bytes)
    let hash: Promise<string> | undefined
    return { path, name, async load() { return { bytes, hash: await (hash ??= sha256(bytes)) } } }
  }
  const expected = input.sha256
  if (!digest(expected) || typeof input.read !== 'function') problem('invalid-source', 'Expected a pinned reader', path)
  const read = input.read.bind(input)
  return { path, name, async load() {
    const bytes = copy(await read())
    const hash = await sha256(bytes)
    if (hash !== expected) problem('source-changed', 'Reader no longer returns the registered original', path)
    return { bytes, hash }
  } }
}

export function sources(inputs: readonly Original[]) {
  const paths = new Map<string, Source>()
  const names = new Map<string, Source[]>()
  for (const input of inputs) {
    const source = register(input)
    const key = source.path.normalize('NFC').toLowerCase(), name = source.name.toLowerCase()
    if (paths.has(key)) problem('duplicate-source', 'Ambiguous package path', source.path)
    paths.set(key, source)
    const owners = names.get(name) ?? []
    owners.push(source)
    names.set(name, owners)
  }

  async function load(path: string) {
    const key = filePath(path)?.normalize('NFC').toLowerCase()
    const source = key && paths.get(key)
    if (!source) problem('file-missing', 'Package not registered', path)
    const { bytes, hash } = await source.load()
    const colors = new Map<string, Uint8Array>()
    const linkKey = (link: PaletteLink) => JSON.stringify([link.packageName, link.path]).toLowerCase()
    let pkg: UtxPackage
    try {
      pkg = openUtx(source.name, bytes, { resolvePalette: link => colors.get(linkKey(link)) })
    } catch (error) {
      throw new SdkError({ ...failure(error, 'open', 'invalid-package'), file: source.path }, error)
    }
    async function prepare(info: TextureInfo) {
      if (!info.palette || !('external' in info.palette)) return
      const link = info.palette.external
      const id = linkKey(link)
      if (colors.has(id)) return
      const dependency = link.packageName + '.utx'
      const owners = names.get(dependency.toLowerCase())
      if (!owners?.length) problem('palette-missing', 'External palette package not supplied', path, dependency)
      if (owners.length !== 1) problem('palette-ambiguous', 'Multiple external palette packages', path, dependency)
      const owner = owners[0]!
      try {
        const original = await owner.load()
        colors.set(id, readPalette(owner.name, original.bytes, link.path))
      } catch (error) {
        throw new SdkError({ ...failure(error, 'source', 'palette-missing'), file: path, dependency: owner.path }, error)
      }
    }

    async function fingerprint(info: TextureInfo, level: number): Promise<Fingerprint> {
      await prepare(info)
      const mips = info.levels.slice(level)
      const { width, height } = mips[0]!
      const size = mips.reduce((n, m) => n + m.length, 0)
      const payload = new Uint8Array(size + (info.palette ? 1025 : 0))
      let offset = 0
      for (const m of mips) {
        payload.set(readLevel(pkg.filename, bytes, m.offset, m.length), offset)
        offset += m.length
      }
      if (info.palette) {
        payload.set(pkg.palette(info.path), offset)
        payload[offset + 1024] = Number(info.palette.masked)
      }
      return { width, height, format: info.format, levels: info.levels.length,
        packageSha256: hash, contentSha256: await sha256(payload) }
    }
    return { pkg, hash, path: source.path, prepare, fingerprint }
  }

  async function catalog(path: string) {
    try {
      const current = await load(path)
      const diagnostics: Diagnostic[] = []
      for (const info of current.pkg.textures) {
        if (!info.palette || !('external' in info.palette)) continue
        try { await current.prepare(info) }
        catch (error) {
          diagnostics.push({ ...failure(error, 'source', 'palette-missing'), file: current.path, texture: info.path })
        }
      }
      return { pkg: current.pkg, diagnostics }
    } catch (error) {
      throw new SdkError({ ...failure(error, 'source', 'source-read'), file: path }, error)
    }
  }
  async function open(path: string): Promise<UtxPackage> {
    return (await catalog(path)).pkg
  }
  return { open, catalog, load }
}

export type Library = ReturnType<typeof sources>
