import { encodeTexture, type EncodedTexture, type TextureSource } from './author-pixels.ts'
import { objectParts, serialize } from './author-layout.ts'
import { dxt1Alpha } from './bc.ts'
import { UtxError } from './binary.ts'
import { readDirectory } from './directory.ts'
import { MAX_FILE_BYTES, readEnvelope, validateFilename } from './envelope.ts'
import { readTextureRecord, type TextureInfo } from './texture.ts'

export type { TextureSource } from './author-pixels.ts'

export interface AuthorOptions {
  /** Raw 16 bytes in package order. Omit for a fresh identity. */
  readonly guid?: Uint8Array
}

export interface PackageChanges {
  readonly add?: readonly TextureSource[]
  /** Re-encode these original paths, optionally changing format, geometry or MIP count. */
  readonly replace?: readonly TextureSource[]
  /** Resolve from the original directory, not from intermediate names. Swaps are legal. */
  readonly rename?: readonly { readonly from: string; readonly to: string }[]
  readonly remove?: readonly string[]
}

export interface AuthoredUtx {
  readonly filename: string
  readonly bytes: Uint8Array
}

function identity(guid?: Uint8Array) {
  if (guid === undefined) return globalThis.crypto.getRandomValues(new Uint8Array(16))
  if (!(guid instanceof Uint8Array) || guid.length !== 16 || !guid.some(Boolean)) {
    throw new UtxError('edit', 'Expected a nonzero 16-byte package GUID')
  }
  return new Uint8Array(guid)
}

function readStandalone(filename: string, input: Uint8Array) {
  if (!(input instanceof Uint8Array)) throw new UtxError('edit', 'Expected package bytes')
  const body = readEnvelope(filename, input)
  if (body.container !== 'Unreal') throw new UtxError('profile', 'Only standalone authored UTX can be restructured')
  const dir = readDirectory(body, body.container)
  if (dir.version !== 123 || dir.licensee !== 37) throw new UtxError('profile', 'Unsupported authoring version')
  const infos: TextureInfo[] = []
  const textures = dir.textures.map((entry): EncodedTexture => {
    const { info, masked } = readTextureRecord(body, entry, dir.names, 0, dir)
    if (info.emptyTailLevels || (info.palette && !('offset' in info.palette))) {
      throw new UtxError('profile', 'Only complete local texture data can be restructured')
    }
    infos.push(info)
    const { path, width, height, format, palette } = info
    const levels = info.levels.map(mip => input.subarray(mip.offset, mip.offset + mip.length))
    if (palette && 'offset' in palette) {
      return { path, width, height, format, levels, masked, palette: input.subarray(palette.offset, palette.offset + 1024) }
    }
    return { path, width, height, format, levels, masked }
  })
  return { infos, textures, guid: identity(input.subarray(36, 52)) }
}

function original(filename: string, input: Uint8Array) {
  const snapshot = readStandalone(filename, input)
  // Reader support alone does not make rewriting safe. Prove that the layout we
  // can reproduce accounts for every byte, including unknown properties/exports.
  serialize(snapshot.textures, snapshot.guid, input)
  return snapshot
}

/** A stricter operation than openUtx: unknown layouts remain available for fixed-size edits only. */
export function inspectAuthoredUtx(filename: string, input: Uint8Array): readonly TextureInfo[] {
  return Object.freeze(original(filename, input).infos)
}

function equalBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function build(filename: string, textures: EncodedTexture[], guid: Uint8Array): AuthoredUtx {
  if (!textures.length) throw new UtxError('edit', 'At least one texture is required')
  const bytes = serialize(textures, guid)
  // Pass the finished bytes through the production directory and property readers.
  const check = readStandalone(filename, bytes)
  if (!equalBytes(check.guid, guid) || check.textures.length !== textures.length) {
    throw new UtxError('verify', 'Unexpected package identity or texture count')
  }
  for (const [i, expected] of textures.entries()) {
    const actual = check.textures[i]!
    if (actual.path !== expected.path || actual.format !== expected.format ||
        actual.width !== expected.width || actual.height !== expected.height ||
        !!actual.masked !== !!expected.masked || actual.levels.length !== expected.levels.length ||
        !actual.levels.every((data, j) => equalBytes(data, expected.levels[j]!)) ||
        (expected.palette && (!actual.palette || !equalBytes(actual.palette, expected.palette)))) {
      throw new UtxError('verify', 'Mismatch after reopening ' + expected.path)
    }
  }
  return { filename, bytes }
}

function encode(source: TextureSource, budget: number): EncodedTexture {
  objectParts(source?.path)
  const texture = encodeTexture(source, budget)
  if (texture.format === 'DXT1' && 'rgba' in source.image) {
    const { rgba } = source.image
    for (let i = 3; i < rgba.length; i += 4) {
      if (!dxt1Alpha(rgba[i]!)) return { ...texture, masked: true }
    }
  }
  return texture
}

function payloadSize(texture: EncodedTexture) {
  return texture.levels.reduce((sum, level) => sum + level.length, texture.palette?.length ?? 0)
}

/** A new package, not an edit against a donor. The caller owns all returned bytes. */
export function createUtx(filename: string, sources: readonly TextureSource[], options: AuthorOptions = {}): AuthoredUtx {
  validateFilename(filename)
  if (!Array.isArray(sources) || sources.length > 200_000) throw new UtxError('edit', 'Invalid texture list')
  const guid = identity(options.guid)
  let budget = MAX_FILE_BYTES
  const textures: EncodedTexture[] = []
  for (const source of sources) {
    const texture = encode(source, budget)
    textures.push(texture)
    budget -= payloadSize(texture)
  }
  return build(filename, textures, guid)
}

/** Only packages fully covered by this writer may change structure. Untouched
 * compressed levels are copied directly, never decoded or recompressed. */
export function rebuildUtx(filename: string, input: Uint8Array, changes: PackageChanges,
  options: AuthorOptions = {}): AuthoredUtx {
  const { textures, guid } = original(filename, input)
  const { rename = [], remove = [], replace = [], add = [] } = changes
  if (![rename, remove, replace, add].every(Array.isArray)) throw new UtxError('edit', 'Invalid package changes')
  const available = new Set(textures.map(t => t.path.toLowerCase()))
  function claim(path: string) {
    objectParts(path)
    const key = path.toLowerCase()
    if (!available.delete(key)) throw new UtxError('edit', 'Unknown or repeated source path: ' + path)
    return key
  }
  const removed = new Set(remove.map(claim))
  const names = new Map(rename.map(({ from, to }) => {
    objectParts(to)
    return [claim(from), to]
  }))
  const replacements = new Map(replace.map(s => [claim(s.path), s]))
  if (textures.length - removed.size + add.length > 200_000) throw new UtxError('bounds', 'Too many exports')
  const output: EncodedTexture[] = []
  let budget = MAX_FILE_BYTES
  function include(t: EncodedTexture) {
    budget -= payloadSize(t)
    if (budget < 0) throw new UtxError('bounds', 'Package too large')
    output.push(t)
  }
  for (const texture of textures) {
    const key = texture.path.toLowerCase()
    if (removed.has(key)) continue
    const replacement = replacements.get(key)
    const t = replacement ? encode(replacement, budget) : texture
    include({ ...t, path: names.get(key) ?? texture.path })
  }
  for (const source of add) include(encode(source, budget))
  const changed = rename.length || remove.length || replace.length || add.length
  return build(filename, output, options.guid === undefined && !changed ? guid : identity(options.guid))
}
