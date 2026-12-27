import { decode, encode, hasPngSignature, type BitDepth, type DecodedPng } from 'fast-png'
import { Unzlib } from 'fflate'
import type { TextureEdit, TextureSource, UtxPackage } from '../utx/index.ts'

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let b = 0; b < 8; b++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value
})

function crc(data: Uint8Array) {
  let n = 0xffffffff
  for (let i = 0; i < data.length; i++) n = (n >>> 8) ^ crcTable[(n ^ data[i]!) & 255]!
  return ~n >>> 0
}

function palette(pkg: UtxPackage, path: string) {
  const colors = pkg.palette(path)
  if (pkg.texture(path).palette?.masked) colors[3] = 0
  return colors
}

// PNG tRNS is positional. fast-png 8.0.0 drops *every* opaque entry, shifting alpha
// to the wrong index for palettes with holes. Emit RGB PLTE and a separate tRNS.
function withAlpha(png: Uint8Array, colors: Uint8Array) {
  const alpha = colors.filter((_, i) => i % 4 === 3)
  const length = alpha.findLastIndex(a => a !== 255) + 1
  if (!length) return png
  const afterPalette = 8 + (12 + 13) + (12 + 3 * 256)
  const data = new Uint8Array(png.length + 12 + length)
  data.set(png.subarray(0, afterPalette))
  const chunk = data.subarray(afterPalette, afterPalette + 12 + length)
  const view = new DataView(chunk.buffer, chunk.byteOffset)
  view.setUint32(0, length)
  chunk.set([116, 82, 78, 83], 4) // tRNS
  chunk.set(alpha.subarray(0, length), 8)
  view.setUint32(8 + length, crc(chunk.subarray(4, 8 + length)))
  data.set(png.subarray(afterPalette), afterPalette + chunk.length)
  return data
}

export function exportPng(pkg: UtxPackage, path: string, level = 0, rgbaOnly = false): Uint8Array {
  const info = pkg.texture(path)
  if (!rgbaOnly && (info.format === 'G16' || info.format === 'P8')) {
    const native = pkg.native(path, level)
    const { width, height } = native
    if (native.format === 'G16') return encode({ width, height, depth: 16, channels: 1, data: native.values })
    const colors = palette(pkg, path)
    const rgb = Array.from({ length: 256 }, (_, i) => Array.from(colors.subarray(i * 4, i * 4 + 3)))
    return withAlpha(encode({ width, height, depth: 8, channels: 1, data: native.indices, palette: rgb }), colors)
  }
  const { width, height, rgba } = pkg.pixels(path, level)
  return encode({ width, height, depth: 8, channels: 4, data: rgba })
}

class PngError extends Error {}

function requirePng(ok: unknown): asserts ok {
  if (!ok) throw new PngError('Некорректная структура или повреждённые данные PNG.')
}

function scanlineBytes(width: number, height: number, bits: number, interlace: number) {
  if (!interlace) return height * (1 + Math.ceil(width * bits / 8))
  // Adam7: only non-empty passes carry row filter bytes.
  const passes = [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] as const
  let total = 0
  for (const [x, y, dx, dy] of passes) {
    if (x >= width || y >= height) continue
    total += Math.ceil((height - y) / dy) * (1 + Math.ceil(Math.ceil((width - x) / dx) * bits / 8))
  }
  return total
}

// fast-png inflates unbounded IDAT and ICC chunks before it decodes the scanlines.
// Validate the exact output length in small streaming windows first; omit metadata.
function inspect(bytes: Uint8Array) {
  if (bytes.length > 160 * 1024 * 1024) throw new PngError('Размер PNG превышает 160 МиБ.')
  if (!hasPngSignature(bytes) || bytes.length < 45) throw new PngError('Файл не является корректным PNG.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const width = view.getUint32(16), height = view.getUint32(20)
  if (!width || !height || width > 4096 || height > 4096) {
    throw new PngError('Размер PNG должен быть от 1 до 4096 пикселей по каждой стороне.')
  }
  const depth = bytes[24]!, color = bytes[25]!, interlace = bytes[28]!
  const channels = [1, 0, 3, 1, 2, 0, 4][color]
  requirePng(channels && bytes[26] === 0 && bytes[27] === 0 && interlace <= 1)
  requirePng(depth === 8 || (depth === 16 && color !== 3) || ([1, 2, 4].includes(depth) && (color === 0 || color === 3)))
  if (interlace && depth < 8) throw new PngError('Для PNG с глубиной менее 8 бит отключите чересстрочную запись.')
  const expected = scanlineBytes(width, height, channels * depth, interlace)
  let length = 0, trailer = 0, a = 1, b = 0
  const stream = new Unzlib(data => {
    length += data.length
    requirePng(length <= expected)
    // fflate intentionally does not check zlib's Adler-32. Chunk CRCs alone do
    // not detect a truncated stream rewrapped in otherwise valid PNG chunks.
    for (let i = 0; i < data.length; i++) {
      a += data[i]!
      b += a
      if ((i & 4095) === 4095) { a %= 65521; b %= 65521 }
    }
    a %= 65521
    b %= 65521
  })
  const raw = new Uint8Array(bytes.length)
  raw.set(bytes.subarray(0, 8))
  let used = 8, entries = 0, started = false, ended = false, chunks = 0
  let transparency: Uint8Array | undefined
  for (let at = 8; at + 12 <= bytes.length; ) {
    const size = view.getUint32(at)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    const end = at + 12 + size
    requirePng(end <= bytes.length && ++chunks <= 65536 && (at === 8) === (type === 'IHDR'))
    requirePng(view.getUint32(end - 4) === crc(bytes.subarray(at + 4, end - 4)))
    const data = bytes.subarray(at + 8, end - 4)
    if (started && type !== 'IDAT') ended = true
    if (type === 'IHDR') requirePng(size === 13)
    else if (type === 'PLTE') {
      requirePng(!started && !entries && color !== 0 && color !== 4 && size > 0 && size <= 768 && size % 3 === 0)
      entries = size / 3
      if (color === 3) requirePng(entries <= 2 ** depth)
    } else if (type === 'tRNS') {
      requirePng(!started && !transparency && size && (color === 3 ? size <= entries :
        color === 0 ? size === 2 : color === 2 && size === 6))
      transparency = data
    } else if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      throw new PngError('Анимированный PNG не поддерживается. Сохраните один кадр.')
    } else if (type === 'IDAT') {
      requirePng(!ended && (color !== 3 || entries))
      started = true
      for (let i = Math.max(0, size - 4); i < size; i++) trailer = (trailer << 8) | data[i]!
      for (let i = 0; i < data.length; i += 8192) stream.push(data.subarray(i, i + 8192))
    } else if (type === 'IEND') {
      requirePng(!size && started && end === bytes.length)
      stream.push(new Uint8Array(), true)
      requirePng(length === expected && trailer === ((b << 16) | a))
    } else requirePng(bytes[at + 4]! & 32)
    if (type === 'IHDR' || type === 'IDAT' || type === 'IEND' || (color === 3 && type === 'PLTE')) {
      raw.set(bytes.subarray(at, end), used)
      used += end - at
    }
    if (type === 'IEND') return { png: decode(raw.subarray(0, used)), transparency }
    at = end
  }
  throw new PngError('В PNG отсутствует завершающий блок.')
}

function unpack(png: DecodedPng, depth: BitDepth) {
  const { width, height, data } = png
  if (depth >= 8) return data
  const samples = new Uint8Array(width * height)
  const stride = Math.ceil(width * depth / 8)
  const mask = (1 << depth) - 1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = data[y * stride + Math.floor(x * depth / 8)]!
      samples[y * width + x] = (byte >>> (8 - depth - x * depth % 8)) & mask
    }
  }
  return samples
}

function pixels({ png, transparency }: ReturnType<typeof inspect>, pkg: UtxPackage | null, path: string,
  preserveHeight = true): TextureEdit['image'] {
  const { width, height, channels, depth } = png
  const format = pkg ? pkg.texture(path).format : 'G16'
  const data = unpack(png, depth)
  const key = transparency && new DataView(transparency.buffer, transparency.byteOffset, transparency.byteLength)
  if (preserveHeight && format === 'G16' && depth === 16 && data instanceof Uint16Array) {
    if (channels === 1 && !key) return { format, width, height, values: data }
    // Validate before downconversion: 65534 alpha must not round up to opaque,
    // nor may distinct 16-bit RGB samples round to the same 8-bit grey.
    const values = new Uint16Array(width * height)
    let opaqueGrey = true
    for (let i = 0; i < values.length; i++) {
      const at = i * channels, shade = data[at]!
      const tinted = channels >= 3 && (shade !== data[at + 1] || shade !== data[at + 2])
      const keyed = key && shade === key.getUint16(0) &&
        (channels === 1 || (shade === key.getUint16(2) && shade === key.getUint16(4)))
      if (tinted || keyed || (channels % 2 === 0 && data[at + channels - 1] !== 65535)) {
        opaqueGrey = false
        break
      }
      values[i] = shade
    }
    if (opaqueGrey) return { format, width, height, values }
    if (pkg) throw new PngError('Для G16 нужен непрозрачный серый PNG.')
  }
  if (png.palette) {
    const table = new Uint8Array(png.palette.length * 4)
    for (const [i, color] of png.palette.entries()) {
      table.set(color, i * 4)
      table[i * 4 + 3] = transparency?.[i] ?? 255
    }
    const original = pkg && format === 'P8' && table.length === 1024 ? palette(pkg, path) : undefined
    // An 8-bit index always fits a complete 256-entry table. Keep duplicates.
    if (format === 'P8' && original?.every((v, i) => table[i] === v)) {
      return { format, width, height, indices: new Uint8Array(data) }
    }
    const rgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i++) {
      const at = data[i]! * 4
      requirePng(at < table.length)
      rgba[4 * i] = table[at]!
      rgba[4 * i + 1] = table[at + 1]!
      rgba[4 * i + 2] = table[at + 2]!
      rgba[4 * i + 3] = table[at + 3]!
    }
    return { width, height, rgba }
  }
  if (channels === 4 && depth === 8 && data instanceof Uint8Array) return { width, height, rgba: data }
  const rgba = new Uint8Array(width * height * 4)
  const max = (1 << depth) - 1
  for (let i = 0; i < width * height; i++) {
    const at = i * channels
    const r = data[at]!, g = channels < 3 ? r : data[at + 1]!, b = channels < 3 ? r : data[at + 2]!
    const transparent = key && r === key.getUint16(0) && (channels === 1 || (g === key.getUint16(2) && b === key.getUint16(4)))
    rgba[4 * i] = Math.round(r * 255 / max)
    rgba[4 * i + 1] = Math.round(g * 255 / max)
    rgba[4 * i + 2] = Math.round(b * 255 / max)
    rgba[4 * i + 3] = transparent ? 0 : channels % 2 === 0 ? Math.round(data[at + channels - 1]! * 255 / max) : 255
  }
  return { width, height, rgba }
}

/** Atlas fragments don't inherit the target's palette. Preserve native 16-bit grey. */
export function readFragment(bytes: Uint8Array) {
  const image = pixels(inspect(bytes), null, '')
  if ('format' in image && image.format === 'P8') throw new PngError('Не удалось развернуть палитру.')
  return image
}

/** Import a PNG without an existing destination. No implicit resize, palette
 * quantization or colour-to-height conversion when creating a package. */
export function textureFromPng(path: string, bytes: Uint8Array,
  options: Pick<TextureSource, 'format' | 'mips'>): TextureSource {
  const { format, mips = 1 } = options
  const parsed = inspect(bytes)
  const { png, transparency } = parsed
  const { width, height } = png
  if (format === 'P8') {
    if (!png.palette) throw new PngError('Для P8 нужен индексированный PNG с палитрой.')
    const palette = new Uint8Array(1024)
    for (let i = 0; i < 256; i++) {
      const color = png.palette[i]
      if (color) palette.set(color, i * 4)
      palette[i * 4 + 3] = transparency?.[i] ?? 255
    }
    const indices = new Uint8Array(unpack(png, png.depth))
    for (const index of indices) requirePng(index < png.palette.length)
    return { path, format, mips, palette, masked: palette[3] === 0,
      image: { format, width, height, indices } }
  }
  const image = pixels(parsed, null, '', format === 'G16')
  if (format === 'G16') {
    if ('format' in image && image.format === 'G16') return { path, format, mips, image }
    if (!('rgba' in image) || png.depth === 16) throw new PngError('Для G16 нужен непрозрачный серый PNG.')
    const values = new Uint16Array(width * height)
    for (let i = 0; i < values.length; i++) {
      const at = i * 4, gray = image.rgba[at]!
      if (gray !== image.rgba[at + 1] || gray !== image.rgba[at + 2] || image.rgba[at + 3] !== 255) {
        throw new PngError('Для G16 нужен непрозрачный серый PNG.')
      }
      values[i] = gray * 257
    }
    return { path, format, mips, image: { format, width, height, values } }
  }
  return { path, format, mips, image }
}

/** Preserve the input geometry. Validation against a specific target mip belongs to the caller. */
export function importPng(bytes: Uint8Array, pkg: UtxPackage, path: string): TextureEdit['image'] {
  let image: ReturnType<typeof inspect>
  try { image = inspect(bytes) }
  catch (error) {
    if (error instanceof PngError) throw error
    throw new PngError('Не удалось декодировать PNG. Проверьте целостность изображения.', { cause: error })
  }
  return pixels(image, pkg, path)
}
