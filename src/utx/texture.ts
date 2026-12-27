import { Reader, UtxError, type ByteSource } from './binary.ts'
import type { PaletteLink, TextureExport } from './directory.ts'

export type TextureFormat = 'DXT1' | 'DXT3' | 'DXT5' | 'RGBA8' | 'G16' | 'P8'
export interface MipLevel {
  readonly width: number
  readonly height: number
  /** Absolute offset within the original .utx file, including its envelope. */
  readonly offset: number
  readonly length: number
}
export interface TextureInfo {
  readonly editable: boolean
  readonly palette?: { readonly masked: boolean } & ({ readonly offset: number } | { readonly external: PaletteLink })
  readonly emptyTailLevels: number
  readonly path: string
  readonly format: TextureFormat
  readonly width: number
  readonly height: number
  readonly levels: readonly MipLevel[]
}

export function byteLength(format: TextureFormat, width: number, height: number) {
  if (format === 'P8') return width * height
  if (format === 'G16') return width * height * 2
  if (format === 'RGBA8') return width * height * 4
  return Math.ceil(width / 4) * Math.ceil(height / 4) * (format === 'DXT1' ? 8 : 16)
}

function propertyLength(r: Reader, tag: number) {
  const code = (tag >> 4) & 7
  if (code < 5) return [1, 2, 4, 12, 16][code]!
  return code === 5 ? r.u8() : code === 6 ? r.u16() : r.u32()
}

const required: ReadonlyMap<string, number> = new Map([
  ['Format', 1], ['UBits', 1], ['VBits', 1], ['USize', 2], ['VSize', 2],
])

function readProperties(r: Reader, names: readonly string[]) {
  const props = new Map<string, number>()
  let masked = false
  let paletteRef: number | undefined
  for (let count = 0; ; count++) {
    const key = names[r.index()]
    if (!key || count > 1024) throw new UtxError('texture', 'Invalid property list', r.position)
    if (key === 'None') break
    const tag = r.u8()
    const type = tag & 15
    if (type === 0 || (type === 10 && !names[r.index()])) {
      throw new UtxError('texture', 'Invalid property type or struct name', r.position)
    }
    const length = propertyLength(r, tag)
    if (key === 'bMasked' && type === 3) {
      masked = !!(tag & 128)
    } else if (key === 'Palette' && type === 5 && !(tag & 128)) {
      const start = r.position
      if (paletteRef !== undefined) throw new UtxError('texture', 'Duplicate Palette', start)
      paletteRef = r.index()
      if (r.position - start !== length) throw new UtxError('texture', 'Invalid palette reference', start)
    } else if (required.has(key)) {
      if (props.has(key) || required.get(key) !== type || (tag & 128) || length !== (type === 1 ? 1 : 4)) {
        throw new UtxError('texture', `Invalid property ${key}`, r.position)
      }
      props.set(key, type === 1 ? r.u8() : r.u32())
    } else if (type !== 3) { // bool values live in the tag itself
      if (tag & 128) {
        const first = r.u8()
        if (first & 128) r.skip(first & 64 ? 3 : 1)
      }
      r.skip(length)
    }
  }
  const formatId = props.get('Format') ?? 0 // UE2 default is a paletted texture.
  const format = formats.get(formatId)
  if (!format) throw new UtxError('profile', `Unsupported texture format: ${formatId}`, r.position)
  const width = props.get('USize')
  const height = props.get('VSize')
  if (!width || !height || width > 4096 || height > 4096 ||
      width !== 2 ** (props.get('UBits') ?? 0) || height !== 2 ** (props.get('VBits') ?? 0)) {
    throw new UtxError('texture', 'Inconsistent texture dimensions', r.position)
  }
  return { format, width, height, paletteRef, masked }
}

export const formatIds: Readonly<Record<TextureFormat, number>> = {
  P8: 0, DXT1: 3, RGBA8: 5, DXT3: 7, DXT5: 8, G16: 10,
}
const formats = new Map(Object.entries(formatIds).map(([format, id]) => [id, format as TextureFormat]))

// Native Material layout varies with the UE2 licensee version, not the filename.
function skipMaterial(r: Reader, licensee: number) {
  if (licensee <= 10) return
  if (licensee <= 28) { r.skip(4); return }
  // 123/30 ends at the variable-length shader string. Later versions append a word.
  if (licensee <= 36) {
    r.skip(licensee === 30 ? 1066 : licensee === 36 ? 1058 : 1067)
    for (let i = 0; i < 17; i++) r.string(65536)
    if (licensee !== 30) r.skip(4)
    return
  }
  r.skip(36)
  const entries = r.count(128)
  for (let i = 0; i < entries; i++) {
    r.string(1024)
    const extras = r.u8()
    for (let j = 0; j < extras; j++) r.string(1024)
  }
  r.string(65536)
  r.skip(4)
}

export function paletteOffset(body: ByteSource, names: readonly string[], ref: TextureExport) {
  const colors = new Reader(body, ref.start, ref.end)
  if (names[colors.index()] !== 'None' || colors.index() !== 256 || colors.remaining !== 1024) {
    throw new UtxError('texture', 'Unsupported palette layout', ref.start)
  }
  return colors.position
}

export function readTextureRecord(
  body: ByteSource, entry: TextureExport, names: readonly string[], prefix: number,
  profile: {
    licensee: number
    palettes: ReadonlyMap<number, TextureExport>
    externalPalettes: ReadonlyMap<number, PaletteLink>
  } = { licensee: 37, palettes: new Map(), externalPalettes: new Map() },
): { info: TextureInfo; masked: boolean } {
  const r = new Reader(body, entry.start, entry.end)
  const { format, width, height, paletteRef, masked } = readProperties(r, names)
  let palette: TextureInfo['palette']
  if (format === 'P8') {
    const ref = profile.palettes.get(paletteRef ?? 0)
    if (ref) {
      palette = Object.freeze({ offset: paletteOffset(body, names, ref) + prefix, masked })
    } else {
      const external = profile.externalPalettes.get(paletteRef ?? 0)
      if (!external) throw new UtxError('texture', 'Invalid palette reference', r.position)
      palette = Object.freeze({ external, masked })
    }
  }
  skipMaterial(r, profile.licensee)
  const count = r.count(1 + Math.log2(Math.max(width, height)))
  if (!count) throw new UtxError('texture', 'Missing mip levels', r.position)
  const levels: MipLevel[] = []
  let emptyTailLevels = 0
  for (let i = 0; i < count; i++) {
    const w = Math.max(1, width >> i)
    const h = Math.max(1, height >> i)
    const end = r.u32()
    const length = r.index()
    // Some non-square DXT chains have explicit empty records below 2 pixels on one axis.
    // They carry no block to decode. Keep their headers in place, never synthesize pixels.
    const empty = length === 0 && i > 0 && format.startsWith('DXT') && Math.min(w, h) === 1
    if ((!empty && (emptyTailLevels > 0 || length !== byteLength(format, w, h))) || end !== r.position + length) {
      throw new UtxError('texture', 'Invalid mip size or end pointer', r.position)
    }
    const offset = prefix + r.skip(length)
    if (r.u32() !== w || r.u32() !== h || 2 ** r.u8() !== w || 2 ** r.u8() !== h) {
      throw new UtxError('texture', 'Invalid mip dimensions', r.position)
    }
    if (empty) emptyTailLevels++
    else levels.push(Object.freeze({ width: w, height: h, offset, length }))
  }
  if (r.remaining) throw new UtxError('texture', 'Unexpected texture data', r.position)
  return { masked, info: Object.freeze({ path: entry.path, format, width, height, editable: true, emptyTailLevels,
    ...(palette && { palette }), levels: Object.freeze(levels) }) }
}

export function readTexture(...args: Parameters<typeof readTextureRecord>): TextureInfo {
  return readTextureRecord(...args).info
}
