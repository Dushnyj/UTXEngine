import { UtxError } from './binary.ts'
import { checkPixels, type Pixels } from './pixels.ts'

/** One original palette index per texel, including duplicate or transparent entries. */
export interface P8Image {
  readonly format: 'P8'
  readonly width: number
  readonly height: number
  readonly indices: Uint8Array
}

export interface ColorTable {
  readonly colors: Uint8Array
  readonly masked: boolean
}

export function checkColors(colors: Uint8Array) {
  if (!(colors instanceof Uint8Array) || colors.byteLength !== 256 * 4) {
    throw new UtxError('edit', 'Expected 256 RGBA palette entries')
  }
}

// Compare in premultiplied RGBA space. Evaluate full integer products to avoid
// rounding low-alpha candidates together. A tie selects the lowest legal index.
function nearest(colors: Uint8Array, masked: boolean, pixels: Uint8Array, at: number) {
  const alpha = pixels[at + 3]!
  if (masked && alpha === 0) return 0
  const r = pixels[at]! * alpha
  const g = pixels[at + 1]! * alpha
  const b = pixels[at + 2]! * alpha
  let best = -1
  let loss = Infinity
  for (let i = masked ? 1 : 0; i < 256; i++) {
    const color = i * 4
    const a = colors[color + 3]!
    const distance = (r - colors[color]! * a) ** 2 + (g - colors[color + 1]! * a) ** 2 +
      (b - colors[color + 2]! * a) ** 2 + ((alpha - a) * 255) ** 2
    if (distance < loss) {
      best = i
      loss = distance
      if (loss === 0) break
    }
  }
  return best
}

/** Quantize changed samples only. Unchanged samples retain their exact original index. */
export function mapToIndices(
  table: ColorTable, original: Uint8Array, before: Pixels, after: Pixels,
): Uint8Array {
  const { width, height } = before
  checkPixels(after, width, height)
  return quantizeIndices(table, after, { original, before })
}

export function quantizeIndices(table: ColorTable, after: Pixels, previous?: { original: Uint8Array; before: Pixels }) {
  const { colors, masked } = table
  checkColors(colors)
  const out = previous ? new Uint8Array(previous.original) : new Uint8Array(after.width * after.height)
  const before = previous?.before
  const cache = new Map<number, number>()
  const { rgba } = after
  for (let i = 0; i < out.length; i++) {
    const pos = i * 4
    if (before && before.rgba[pos] === rgba[pos] && before.rgba[pos + 1] === rgba[pos + 1] &&
        before.rgba[pos + 2] === rgba[pos + 2] && before.rgba[pos + 3] === rgba[pos + 3]) continue
    const key = rgba[pos]! | (rgba[pos + 1]! << 8) | (rgba[pos + 2]! << 16) | (rgba[pos + 3]! << 24)
    let index = cache.get(key)
    if (index === undefined) {
      index = nearest(colors, masked, rgba, pos)
      if (cache.size < 65_536) cache.set(key, index)
    }
    out[i] = index
  }
  return out
}
