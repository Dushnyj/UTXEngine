import { UtxError } from './binary.ts'
import { assemble, previewLevel, type NativeImage, type TextureEdit } from './build.ts'
import { readDirectory } from './directory.ts'
import { MAX_FILE_BYTES, readEnvelope, readLevel } from './envelope.ts'
import { decodeG16 } from './g16.ts'
import { bindPalettes, listPalettes, type OpenOptions, type PaletteEdit } from './palettes.ts'
import { decode } from './pixels.ts'
import { paletteOffset, readTexture } from './texture.ts'

export { UtxError } from './binary.ts'
export { createUtx, inspectAuthoredUtx, rebuildUtx, type AuthorOptions, type AuthoredUtx,
  type PackageChanges, type TextureSource } from './author.ts'
export { MAX_FILE_BYTES } from './envelope.ts'
export type { BlockMap, ChangedLevel, ChangedPalette, NativeImage, TextureEdit } from './build.ts'
export type { G16Image } from './g16.ts'
export type { P8Image } from './p8.ts'
export type { OpenOptions, PaletteEdit, PaletteInfo } from './palettes.ts'
export type { Pixels } from './pixels.ts'
export type { PaletteLink } from './directory.ts'
export type { MipLevel, TextureFormat, TextureInfo } from './texture.ts'

function indexPackage(filename: string, source: Uint8Array) {
  const body = readEnvelope(filename, source)
  const directory = readDirectory(body, body.container)
  const textures = Object.freeze(directory.textures.map(entry =>
    readTexture(body, entry, directory.names, body.prefix, directory)))
  const byPath = new Map(textures.map(info => [info.path.toLowerCase(), info]))

  function texture(path: string) {
    const info = byPath.get(path.toLowerCase())
    if (!info) throw new UtxError('edit', `Texture not found: ${path}`)
    return info
  }

  const { version, licensee, otherExports } = directory
  const palettes = listPalettes(body, directory, textures)
  return { textures, texture, palettes, version, licensee, otherExports, container: body.container }
}

/** Only explicitly supplied files are accessible. Object names are not filesystem paths. */
export function readPalette(filename: string, input: Uint8Array, path: string) {
  const body = readEnvelope(filename, input)
  const directory = readDirectory(body, body.container)
  const matches = [...directory.palettes.values()].filter(p => p.path.toLowerCase() === path.toLowerCase())
  if (matches.length !== 1) throw new UtxError('texture', `Palette missing or ambiguous: ${path}`)
  const offset = paletteOffset(body, directory.names, matches[0]!)
  return readLevel(filename, input, body.prefix + offset, 1024)
}

/** Snapshot, never a file handle. Decoded pixels are not retained by the index. */
export function openUtx(filename: string, input: Uint8Array, options: OpenOptions = {}) {
  if (input.length > MAX_FILE_BYTES) throw new UtxError('bounds', 'Package too large')
  const source = new Uint8Array(input)
  const index = indexPackage(filename, source)
  const { texture } = index
  const { paletteColors, plan } = bindPalettes(filename, source, index.palettes, options)
  const initial = plan([])

  function read(path: string, level: number) {
    const info = texture(path)
    const mip = info.levels[level]
    if (!Number.isInteger(level) || !mip) throw new UtxError('edit', 'Invalid mip level')
    return { info, mip, data: readLevel(filename, source, mip.offset, mip.length) }
  }

  function pixels(path: string, level = 0) {
    const { info, mip, data } = read(path, level)
    return decode(info.format, mip.width, mip.height, data, info.palette ? initial.table(info) : undefined)
  }

  /** Unlike pixels(), this preserves duplicate colour indices and the full height range. */
  function native(path: string, level = 0): NativeImage {
    const { info, mip: { width, height }, data } = read(path, level)
    if (info.format === 'P8') return { format: 'P8', width, height, indices: data }
    if (info.format === 'G16') return decodeG16(width, height, data)
    throw new UtxError('edit', 'Native samples require a P8 or G16 texture')
  }

  function palette(path: string) {
    return new Uint8Array(initial.table(texture(path)).colors)
  }

  function preview(edit: TextureEdit, paletteEdits: readonly PaletteEdit[] = []) {
    return previewLevel(filename, source, index, edit, plan(paletteEdits)).pixels
  }

  /** Actual changed DXT blocks at the edited MIP, before any file is written. */
  function previewBlocks(edit: TextureEdit, paletteEdits: readonly PaletteEdit[] = []) {
    return previewLevel(filename, source, index, edit, plan(paletteEdits), true)
  }

  /** Consume rendered images one group at a time. All explicit MIPs of a texture must stay together. */
  function buildGroups(groups: Iterable<readonly TextureEdit[]>, paletteEdits: readonly PaletteEdit[] = []) {
    return assemble(filename, source, index, groups, plan(paletteEdits), bytes => indexPackage(filename, bytes))
  }

  function build(edits: readonly TextureEdit[], paletteEdits: readonly PaletteEdit[] = []) {
    return buildGroups([edits], paletteEdits)
  }

  return Object.freeze({ filename, ...index, pixels, native, palette, paletteColors, preview, previewBlocks, build, buildGroups })
}

export type UtxPackage = ReturnType<typeof openUtx>
