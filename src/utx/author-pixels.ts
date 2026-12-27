import { UtxError } from './binary.ts'
import type { NativeImage } from './build.ts'
import { MAX_FILE_BYTES } from './envelope.ts'
import { encodeG16, filterG16 } from './g16.ts'
import { checkColors, quantizeIndices, type ColorTable } from './p8.ts'
import { checkPixels, decode, encodePixels, filterMip, type Pixels } from './pixels.ts'
import { byteLength, type TextureFormat } from './texture.ts'

export interface TextureSource {
  readonly path: string
  readonly format: TextureFormat
  /** RGBA pixels for colour formats, native G16 values for heights, indices or RGBA for P8. */
  readonly image: Pixels | NativeImage
  /** Includes level zero. Defaults to a single image. */
  readonly mips?: number | 'full'
  /** Required for P8: 256 RGBA entries. */
  readonly palette?: Uint8Array
  /** P8 only: index zero is transparent. */
  readonly masked?: boolean
}

export interface EncodedTexture {
  readonly path: string
  readonly format: TextureFormat
  readonly width: number
  readonly height: number
  readonly levels: readonly Uint8Array[]
  readonly palette?: Uint8Array
  readonly masked?: boolean
}

function validSide(side: number) {
  return Number.isInteger(side) && side >= 1 && side <= 4096 && (side & (side - 1)) === 0
}

function indexedLevels(image: TextureSource['image'], table: ColorTable, count: number) {
  const { width, height } = image
  let indices: Uint8Array
  if ('format' in image) {
    if (image.format !== 'P8' || !(image.indices instanceof Uint8Array) || image.indices.length !== width * height) {
      throw new UtxError('edit', 'Expected a P8 index for every texel')
    }
    indices = new Uint8Array(image.indices)
  } else {
    checkPixels(image, width, height)
    indices = quantizeIndices(table, image)
  }
  const levels = [indices]
  // Filter the actual palette colours (including the mask), never the numeric indices.
  while (levels.length < count) {
    const level = levels.length - 1
    const pixels = decode('P8', Math.max(1, width >> level), Math.max(1, height >> level), indices, table)
    indices = quantizeIndices(table, filterMip(pixels, 'P8'))
    levels.push(indices)
  }
  return levels
}

/** Encode all levels independently of an existing package. No buffers alias the caller's images. */
export function encodeTexture(source: TextureSource, maxBytes = MAX_FILE_BYTES): EncodedTexture {
  if (!source?.image || typeof source.image !== 'object') throw new UtxError('edit', 'Missing texture image')
  const { path, format, image, palette, masked, mips = 1 } = source
  const { width, height } = image
  if (!validSide(width) || !validSide(height)) throw new UtxError('edit', 'Expected power-of-two dimensions from 1 to 4096')
  const max = 1 + Math.log2(Math.max(width, height))
  const count = mips === 'full' ? max : mips
  if (!Number.isInteger(count) || count < 1 || count > max) throw new UtxError('edit', 'Invalid MIP count')
  // Preflight the entire payload before any encoding, including sub-4x4 DXT blocks.
  let bytes = format === 'P8' ? 1024 : 0
  for (let i = 0; i < count; i++) bytes += byteLength(format, Math.max(1, width >> i), Math.max(1, height >> i))
  if (!Number.isSafeInteger(maxBytes) || bytes > maxBytes) throw new UtxError('bounds', 'Texture exceeds package budget')
  const info = { path, format, width, height }
  if (format === 'P8') {
    if (!palette || (masked !== undefined && typeof masked !== 'boolean')) throw new UtxError('edit', 'Invalid P8 settings')
    checkColors(palette)
    const table = { colors: new Uint8Array(palette), masked: masked ?? false }
    return { ...info, levels: indexedLevels(image, table, count), palette: table.colors, masked: table.masked }
  }
  if (palette !== undefined || masked !== undefined) throw new UtxError('edit', 'Palette settings require P8')
  const levels: Uint8Array[] = []
  if (format === 'G16') {
    if (!('format' in image) || image.format !== 'G16') throw new UtxError('edit', 'Expected native G16 samples')
    let heights = image
    levels.push(encodeG16(heights))
    while (levels.length < count) {
      heights = filterG16(heights)
      levels.push(encodeG16(heights))
    }
  } else {
    if (format !== 'RGBA8' && format !== 'DXT1' && format !== 'DXT3' && format !== 'DXT5') {
      throw new UtxError('edit', 'Unsupported texture format')
    }
    if ('format' in image) throw new UtxError('edit', 'Expected RGBA pixels')
    checkPixels(image, width, height)
    let pixels = image
    levels.push(encodePixels(format, pixels))
    while (levels.length < count) {
      // Avoid accumulating compression error by filtering source pixels, not refitted DXT endpoints.
      pixels = filterMip(pixels, format)
      levels.push(encodePixels(format, pixels))
    }
  }
  return { ...info, levels }
}
