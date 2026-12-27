import { readAlpha, writeAlpha } from './alpha.ts'

// BC2 and BC3 always use the four-colour mode, with a separate alpha block.
type Format = 'DXT1' | 'DXT3' | 'DXT5'
type RGB = readonly [number, number, number]
type Color = [number, number, number]
type Palette = [Color, Color, Color, Color]

/** BC1 has a one-bit mask. Editing, mip generation and fitting share this cutoff. */
export function dxt1Alpha(alpha: number) {
  return alpha >= 128 ? 255 : 0
}

function newPalette(): Palette {
  return [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]
}

function unpack(value: number, out: Color) {
  const r = value >> 11
  const g = (value >> 5) & 63
  const b = value & 31
  out[0] = (r << 3) | (r >> 2)
  out[1] = (g << 2) | (g >> 4)
  out[2] = (b << 3) | (b >> 2)
}

function pack(rgb: RGB) {
  const q = (v: number, max: number) => Math.round(Math.min(255, Math.max(0, v)) * max / 255)
  return (q(rgb[0], 31) << 11) | (q(rgb[1], 63) << 5) | q(rgb[2], 31)
}

function palette(colors: Palette, first: number, last: number, cutout: boolean) {
  unpack(first, colors[0])
  unpack(last, colors[1])
  for (let i = 0; i < 3; i++) {
    const a = colors[0][i]!, b = colors[1][i]!
    colors[2][i] = cutout ? (a + b) >> 1 : Math.floor((2 * a + b + 1) / 3)
    colors[3][i] = cutout ? 0 : Math.floor((a + 2 * b + 1) / 3)
  }
}

/** Reuse the two small palettes across an entire mip level. */
export function blockReader(view: DataView, format: Format) {
  const colors = newPalette()
  const alpha = new Uint8Array(8)
  return (start: number, block: Uint8Array) => {
    const at = start + (format === 'DXT1' ? 0 : 8)
    const first = view.getUint16(at, true)
    const last = view.getUint16(at + 2, true)
    const cutout = format === 'DXT1' && first <= last
    palette(colors, first, last, cutout)
    const selectors = view.getUint32(at + 4, true)
    if (format === 'DXT5') readAlpha(view, start, block, alpha)
    for (let i = 0; i < 16; i++) {
      const index = (selectors >>> (i * 2)) & 3
      const color = colors[index]!
      block[i * 4] = color[0]
      block[i * 4 + 1] = color[1]
      block[i * 4 + 2] = color[2]
      if (format === 'DXT1') block[i * 4 + 3] = cutout && index === 3 ? 0 : 255
      if (format === 'DXT3') {
        block[i * 4 + 3] = ((view.getUint8(start + (i >> 1)) >> ((i % 2) * 4)) & 15) * 17
      }
    }
  }
}

function distance(a: RGB, b: RGB) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
}

interface Fit { first: number; last: number; selectors: number; error: number }

function fit(samples: RGB[], weights: number[], a: number, b: number, cutout: boolean, colors: Palette): Fit {
  let first = cutout ? Math.min(a, b) : Math.max(a, b)
  let last = cutout ? Math.max(a, b) : Math.min(a, b)
  if (first === last && !cutout) {
    // Opaque BC1 uses the four-colour ordering even for constant blocks.
    if (first === 0) first++
    else last--
  }
  palette(colors, first, last, cutout)
  let error = 0
  let selectors = 0
  for (let i = 0; i < 16; i++) {
    if (weights[i] === 0) {
      if (cutout) selectors |= 3 << (2 * i)
      continue
    }
    const pixel = samples[i]!
    let best = 0
    let loss = distance(pixel, colors[0]!)
    for (let j = 1; j < (cutout ? 3 : 4); j++) {
      const current = distance(pixel, colors[j]!)
      if (current < loss) {
        best = j
        loss = current
      }
    }
    selectors |= best << (2 * i)
    error += loss * weights[i]!
  }
  return { first, last, selectors, error }
}

// Given a selector set, solve the two-endpoint least-squares problem for each channel.
function refine(samples: RGB[], weights: number[], best: Fit, cutout: boolean, colors: Palette) {
  const factors = cutout ? [1, 0, 0.5, 0] : [1, 0, 2 / 3, 1 / 3]
  let aa = 0, ab = 0, bb = 0
  const left = [0, 0, 0], right = [0, 0, 0]
  for (let i = 0; i < 16; i++) {
    const a = factors[(best.selectors >>> (2 * i)) & 3]!
    const b = 1 - a
    const w = weights[i]!
    aa += a * a * w
    ab += a * b * w
    bb += b * b * w
    for (let c = 0; c < 3; c++) {
      left[c] = left[c]! + samples[i]![c]! * a * w
      right[c] = right[c]! + samples[i]![c]! * b * w
    }
  }
  const determinant = aa * bb - ab * ab
  if (determinant < 1e-8) return best
  const x = (c: number) => (left[c]! * bb - right[c]! * ab) / determinant
  const y = (c: number) => (right[c]! * aa - left[c]! * ab) / determinant
  return fit(samples, weights, pack([x(0), x(1), x(2)]), pack([y(0), y(1), y(2)]), cutout, colors)
}

export function writeBlock(
  view: DataView, start: number, format: Format, block: Uint8Array, colorDirty: boolean, alphaDirty: boolean,
) {
  if (alphaDirty && format === 'DXT5') writeAlpha(view, start, block)
  if (alphaDirty && format === 'DXT3') {
    for (let i = 0; i < 8; i++) {
      const lo = Math.round(block[i * 8 + 3]! / 17)
      const hi = Math.round(block[i * 8 + 7]! / 17)
      view.setUint8(start + i, lo | (hi << 4))
    }
  }
  if (!colorDirty && format !== 'DXT1') return

  const colors = newPalette()
  const samples: RGB[] = []
  const weights: number[] = []
  const candidates = new Set<number>()
  let cutout = false
  for (let i = 0; i < 16; i++) {
    const pixel: RGB = [block[i * 4]!, block[i * 4 + 1]!, block[i * 4 + 2]!]
    const alpha = block[i * 4 + 3]!
    const weight = format === 'DXT1' ? dxt1Alpha(alpha) / 255 : format === 'DXT3' ? Math.round(alpha / 17) : alpha
    if (!weight && format === 'DXT1') cutout = true
    if (weight) candidates.add(pack(pixel))
    samples.push(pixel)
    weights.push(weight)
  }

  // At most sixteen candidates; edits of existing blocks usually have only 2–5.
  const values = [...candidates]
  let best = fit(samples, weights, values[0] ?? 0, values[0] ?? 0, cutout, colors)
  for (let i = 0; i < values.length && best.error; i++) {
    for (let j = i + 1; j < values.length; j++) {
      const next = fit(samples, weights, values[i]!, values[j]!, cutout, colors)
      if (next.error < best.error) best = next
    }
  }
  for (let pass = 0; pass < 4 && best.error; pass++) {
    const next = refine(samples, weights, best, cutout, colors)
    if (next.error >= best.error) break
    best = next
  }

  const at = start + (format === 'DXT1' ? 0 : 8)
  view.setUint16(at, best.first, true)
  view.setUint16(at + 2, best.last, true)
  view.setUint32(at + 4, best.selectors, true)
}
