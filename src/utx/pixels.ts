import { UtxError } from './binary.ts'
import { blockReader, dxt1Alpha, writeBlock } from './bc.ts'
import { byteLength, type TextureFormat } from './texture.ts'

export interface Pixels {
  readonly width: number
  readonly height: number
  readonly rgba: Uint8Array
}

export function checkPixels(image: Pixels, width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > 4096 || height > 4096 ||
      image.width !== width || image.height !== height ||
      !(image.rgba instanceof Uint8Array) || image.rgba.length !== width * height * 4) {
    throw new UtxError('edit', 'Invalid RGBA dimensions or byte length')
  }
}

function swapRedBlue(data: Uint8Array) {
  const result = new Uint8Array(data)
  for (let i = 0; i < data.length; i += 4) {
    result[i] = data[i + 2]!
    result[i + 2] = data[i]!
  }
  return result
}

export function decode(
  format: TextureFormat, width: number, height: number, data: Uint8Array,
  palette?: { colors: Uint8Array; masked: boolean },
): Pixels {
  if (data.length !== byteLength(format, width, height)) throw new UtxError('texture', 'Invalid pixel data length')
  if (format === 'RGBA8') return { width, height, rgba: swapRedBlue(data) }
  const rgba = new Uint8Array(width * height * 4)
  if (format === 'G16') {
    const view = new DataView(data.buffer, data.byteOffset, data.length)
    for (let i = 0; i < width * height; i++) {
      const shade = Math.round(view.getUint16(i * 2, true) / 257)
      const at = i * 4
      rgba[at] = rgba[at + 1] = rgba[at + 2] = shade
      rgba[at + 3] = 255
    }
    return { width, height, rgba }
  }
  if (format === 'P8') {
    if (!palette || palette.colors.length !== 1024) throw new UtxError('texture', 'Missing P8 palette')
    const { colors, masked } = palette
    for (let i = 0; i < data.length; i++) {
      const from = data[i]! * 4
      const at = i * 4
      rgba[at] = colors[from]!
      rgba[at + 1] = colors[from + 1]!
      rgba[at + 2] = colors[from + 2]!
      rgba[at + 3] = masked && from === 0 ? 0 : colors[from + 3]!
    }
    return { width, height, rgba }
  }
  const block = new Uint8Array(64)
  // Both views have the same native byte order. Copy a pixel per word without
  // allocating a separate subarray for each of the four rows of every block.
  const dst = new Uint32Array(rgba.buffer)
  const src = new Uint32Array(block.buffer)
  const readBlock = blockReader(new DataView(data.buffer, data.byteOffset, data.length), format)
  let offset = 0
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      readBlock(offset, block)
      offset += format === 'DXT1' ? 8 : 16
      const length = Math.min(4, width - x)
      for (let row = 0; row < Math.min(4, height - y); row++) {
        const start = (y + row) * width + x
        for (let col = 0; col < length; col++) dst[start + col] = src[row * 4 + col]!
      }
    }
  }
  return { width, height, rgba }
}

function sameColor(a: Uint8Array, b: Uint8Array, i: number, j = i) {
  return a[i] === b[j] && a[i + 1] === b[j + 1] && a[i + 2] === b[j + 2]
}

// BC1's transparent selector has no independent RGB. A change to a hidden
// colour or an alpha value that leaves the mask intact must not refit a block.
function sameDxt1Pixel(a: Uint8Array, b: Uint8Array, i: number, j = i) {
  const alpha = dxt1Alpha(b[j + 3]!)
  return alpha === dxt1Alpha(a[i + 3]!) && (!alpha || sameColor(a, b, i, j))
}

function samePixel(a: Uint8Array, b: Uint8Array, i: number, j = i) {
  return a[i + 3] === b[j + 3] && sameColor(a, b, i, j)
}

export function blockChanged(original: Uint8Array, encoded: Uint8Array, offset: number, stride: number) {
  for (let i = offset; i < offset + stride; i++) if (original[i] !== encoded[i]) return true
  return false
}

/** Propagate only requested edits that survived compression. Refitting endpoints
 * can move unrelated texels in a block; those must not repaint custom MIPs. */
export function dxtMipParent(format: 'DXT1' | 'DXT3' | 'DXT5', original: Uint8Array,
  encoded: Uint8Array, old: Pixels, requested: Pixels): Pixels {
  const { width, height } = old
  const stride = format === 'DXT1' ? 8 : 16
  const same = format === 'DXT1' ? sameDxt1Pixel : samePixel
  const block = new Uint8Array(64)
  const readBlock = blockReader(new DataView(encoded.buffer, encoded.byteOffset, encoded.length), format)
  let rgba: Uint8Array | undefined
  let offset = 0
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4, offset += stride) {
      if (!blockChanged(original, encoded, offset, stride)) continue
      readBlock(offset, block)
      for (let j = 0; j < Math.min(4, height - y); j++) {
        for (let i = 0; i < Math.min(4, width - x); i++) {
          const at = ((y + j) * width + x + i) * 4
          const from = (j * 4 + i) * 4
          if (same(old.rgba, requested.rgba, at) || same(old.rgba, block, at, from)) continue
          rgba ??= new Uint8Array(old.rgba)
          for (let c = 0; c < 4; c++) rgba[at + c] = block[from + c]!
        }
      }
    }
  }
  return rgba ? { width, height, rgba } : old
}

/** Keep original blocks even when encoding an unchanged pixel would round differently. */
export function encodeChanges(format: Exclude<TextureFormat, 'P8' | 'G16'>,
  data: Uint8Array, old: Pixels, next: Pixels) {
  checkPixels(next, old.width, old.height)
  return encodePixels(format, next, { data, old })
}

/** New textures have no clean blocks: even a fully transparent BC1 block needs selectors. */
export function encodePixels(format: Exclude<TextureFormat, 'P8' | 'G16'>, next: Pixels,
  previous?: { data: Uint8Array; old: Pixels }) {
  const { width, height } = next
  if (format === 'RGBA8') return swapRedBlue(next.rgba)
  const result = previous ? new Uint8Array(previous.data) : new Uint8Array(byteLength(format, width, height))
  const old = previous?.old
  const view = new DataView(result.buffer)
  const block = new Uint8Array(64)
  let offset = 0
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      let colorDirty = !old, alphaDirty = !old
      for (let i = 0; i < 16; i++) {
        const px = Math.min(x + i % 4, width - 1)
        const py = Math.min(y + (i >> 2), height - 1)
        const at = (py * width + px) * 4
        if (old && format === 'DXT1') {
          // Colour and coverage share a single BC1 palette and selector field.
          if (!sameDxt1Pixel(old.rgba, next.rgba, at)) colorDirty = true
        } else if (old) {
          if (old.rgba[at + 3] !== next.rgba[at + 3]) alphaDirty = true
          if (!sameColor(old.rgba, next.rgba, at)) colorDirty = true
        }
        for (let c = 0; c < 4; c++) block[4 * i + c] = next.rgba[at + c]!
      }
      if (colorDirty || alphaDirty) writeBlock(view, offset, format, block, colorDirty, alphaDirty)
      offset += format === 'DXT1' ? 8 : 16
    }
  }
  return result
}

/** Regenerate only touched footprints, using alpha-weighted RGB to avoid transparent fringes. */
export function nextMip(old: Pixels, next: Pixels, lower: Pixels, format: TextureFormat = 'RGBA8'): Pixels {
  return filterMip(next, format, { old, lower })
}

export function filterMip(next: Pixels, format: TextureFormat, previous?: { old: Pixels; lower: Pixels }): Pixels {
  const width = previous?.lower.width ?? Math.max(1, next.width >> 1)
  const height = previous?.lower.height ?? Math.max(1, next.height >> 1)
  const rgba = previous ? new Uint8Array(previous.lower.rgba) : new Uint8Array(width * height * 4)
  const old = previous?.old
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0, n = 0
      let dirty = !old
      for (let dy = 0; dy < Math.min(2, next.height); dy++) {
        for (let dx = 0; dx < Math.min(2, next.width); dx++) {
          const at = ((2 * y + dy) * next.width + 2 * x + dx) * 4
          let alpha = next.rgba[at + 3]!
          if (format === 'DXT1') {
            if (old && !sameDxt1Pixel(old.rgba, next.rgba, at)) dirty = true
            alpha = dxt1Alpha(alpha)
          } else if (old && !samePixel(old.rgba, next.rgba, at)) dirty = true
          r += next.rgba[at]! * alpha
          g += next.rgba[at + 1]! * alpha
          b += next.rgba[at + 2]! * alpha
          a += alpha
          n++
        }
      }
      if (!dirty) continue
      const at = (y * width + x) * 4
      rgba[at] = a ? Math.round(r / a) : 0
      rgba[at + 1] = a ? Math.round(g / a) : 0
      rgba[at + 2] = a ? Math.round(b / a) : 0
      rgba[at + 3] = Math.round(a / n)
    }
  }
  return { width, height, rgba }
}
