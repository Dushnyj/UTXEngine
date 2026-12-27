// BC3 stores two endpoint bytes and sixteen 3-bit selectors. Work in two
// 24-bit groups to avoid truncating the upper selectors with JS bitwise ops.
function palette(out: Uint8Array, a: number, b: number) {
  out[0] = a
  out[1] = b
  const steps = a > b ? 7 : 5
  for (let i = 1; i < steps; i++) {
    out[i + 1] = Math.round(((steps - i) * a + i * b) / steps)
  }
  if (a <= b) {
    out[6] = 0
    out[7] = 255
  }
}

export function readAlpha(view: DataView, start: number, block: Uint8Array, values: Uint8Array) {
  palette(values, view.getUint8(start), view.getUint8(start + 1))
  for (let half = 0; half < 2; half++) {
    const at = start + 2 + half * 3
    let bits = view.getUint16(at, true) | (view.getUint8(at + 2) << 16)
    for (let i = 0; i < 8; i++) {
      block[half * 32 + 4 * i + 3] = values[bits & 7]!
      bits >>>= 3
    }
  }
}

export function writeAlpha(view: DataView, start: number, block: Uint8Array) {
  let low = 255, high = 0, interiorLow = 255, interiorHigh = 0
  for (let i = 3; i < block.length; i += 4) {
    const value = block[i]!
    low = Math.min(low, value)
    high = Math.max(high, value)
    if (value !== 0 && value !== 255) {
      interiorLow = Math.min(interiorLow, value)
      interiorHigh = Math.max(interiorHigh, value)
    }
  }

  const values = new Uint8Array(8)
  let bestError = Infinity
  let first = 0, last = 0, left = 0, right = 0
  function consider(a: number, b: number) {
    if (bestError === 0 || a < 0 || a > 255 || b < 0 || b > 255) return
    palette(values, a, b)
    let error = 0, lo = 0, hi = 0
    for (let i = 0; i < 16; i++) {
      const sample = block[i * 4 + 3]!
      let nearest = 0
      let distance = Math.abs(sample - a)
      for (let j = 1; j < 8 && distance; j++) {
        const current = Math.abs(sample - values[j]!)
        if (current < distance) {
          distance = current
          nearest = j
        }
      }
      error += distance * distance
      if (error >= bestError) return
      if (i < 8) lo |= nearest << (3 * i)
      else hi |= nearest << (3 * (i - 8))
    }
    bestError = error
    first = a
    last = b
    left = lo
    right = hi
  }

  // Compare the eight-alpha ramp with the six-alpha ramp plus 0/255.
  // Refine from the better fit; constant and exact blocks exit immediately.
  consider(high, low)
  if (interiorLow <= interiorHigh) consider(interiorLow, interiorHigh)
  for (let step = 8; step && bestError; step >>= 1) {
    const a = first, b = last
    consider(a - step, b)
    consider(a + step, b)
    consider(first, b - step)
    consider(first, b + step)
  }
  view.setUint8(start, first)
  view.setUint8(start + 1, last)
  view.setUint16(start + 2, left, true)
  view.setUint8(start + 4, left >>> 16)
  view.setUint16(start + 5, right, true)
  view.setUint8(start + 7, right >>> 16)
}
