import { UtxError } from './binary.ts'
import { checkPixels, type Pixels } from './pixels.ts'

/** Unquantized unsigned grayscale samples, in row-major order. */
export interface G16Image {
  readonly format: 'G16'
  readonly width: number
  readonly height: number
  readonly values: Uint16Array
}

function validSide(side: number) {
  return Number.isInteger(side) && side >= 1 && side <= 4096
}

function checkImage(image: G16Image) {
  if (image?.format !== 'G16' || !validSide(image.width) || !validSide(image.height) ||
      !(image.values instanceof Uint16Array) || image.values.length !== image.width * image.height) {
    throw new UtxError('edit', 'Invalid G16 image dimensions or sample buffer')
  }
}

export function decodeG16(width: number, height: number, data: Uint8Array): G16Image {
  if (!validSide(width) || !validSide(height) || !(data instanceof Uint8Array) ||
      data.length !== width * height * 2) {
    throw new UtxError('texture', 'Invalid G16 texture dimensions or byte length')
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const values = new Uint16Array(width * height)
  for (let i = 0; i < values.length; i++) values[i] = view.getUint16(2 * i, true)
  return { format: 'G16', width, height, values }
}

export function encodeG16(image: G16Image): Uint8Array {
  checkImage(image)
  const bytes = new Uint8Array(image.values.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < image.values.length; i++) view.setUint16(2 * i, image.values[i]!, true)
  return bytes
}

/** A preview is not a new height map: preserve all samples still in the same 8-bit bin. */
export function convertG16(old: G16Image, edit: Pixels): G16Image {
  checkImage(old)
  const { width, height } = old
  checkPixels(edit, width, height)
  const values = new Uint16Array(old.values)
  for (let i = 0; i < values.length; i++) {
    const at = i * 4
    const shade = edit.rgba[at]!
    if (edit.rgba[at + 1] !== shade || edit.rgba[at + 2] !== shade || edit.rgba[at + 3] !== 255) {
      throw new UtxError('edit', 'G16 requires opaque grayscale pixels')
    }
    if (shade !== Math.round(old.values[i]! / 257)) values[i] = 257 * shade
  }
  return { format: 'G16', width, height, values }
}

/** Update only footprints touched in the preceding level, without passing through RGBA. */
export function nextG16(old: G16Image, next: G16Image, lower: G16Image): G16Image {
  checkImage(old)
  checkImage(next)
  checkImage(lower)
  const { width, height } = lower
  const columns = Math.min(2, old.width)
  const rows = Math.min(2, old.height)
  if (old.width !== next.width || old.height !== next.height || columns * rows === 1 ||
      width * columns !== old.width || height * rows !== old.height) {
    throw new UtxError('edit', 'Inconsistent G16 mip dimensions')
  }
  return filterG16(next, { old, lower })
}

export function filterG16(next: G16Image, previous?: { old: G16Image; lower: G16Image }): G16Image {
  const columns = Math.min(2, next.width), rows = Math.min(2, next.height)
  const width = next.width / columns, height = next.height / rows
  const values = previous ? new Uint16Array(previous.lower.values) : new Uint16Array(width * height)
  const old = previous?.old
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, changed = !old
      for (let dy = 0; dy < rows; dy++) {
        const start = (y * rows + dy) * next.width + x * columns
        for (let dx = 0; dx < columns; dx++) {
          const sample = next.values[start + dx]!
          if (old && sample !== old.values[start + dx]) changed = true
          sum += sample
        }
      }
      if (changed) values[y * width + x] = Math.round(sum / (columns * rows))
    }
  }
  return { format: 'G16', width, height, values }
}
