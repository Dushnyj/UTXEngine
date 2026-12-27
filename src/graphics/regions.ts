import type { G16Image, Pixels } from '../utx/index.ts'

export type Rect = { x: number; y: number; width: number; height: number }
export type Surface = Pixels | G16Image

const maxSide = 4096

function assertSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > maxSide || height > maxSide) {
    throw new RangeError('Размер по каждой оси должен быть целым числом от 1 до 4096.')
  }
}

export function assertRect(rect: Rect, width: number, height: number): void {
  assertSize(width, height)
  assertSize(rect.width, rect.height)
  if (!Number.isInteger(rect.x) || !Number.isInteger(rect.y) || rect.x < 0 || rect.y < 0 ||
      rect.x + rect.width > width || rect.y + rect.height > height) {
    throw new RangeError('Область должна находиться внутри изображения и иметь целые координаты.')
  }
}

function samples(source: Surface) {
  const { width, height } = source
  assertSize(width, height)
  if ('rgba' in source) {
    if (!(source.rgba instanceof Uint8Array) || source.rgba.length !== width * height * 4) {
      throw new RangeError('Недопустимые данные RGBA.')
    }
    return source.rgba
  }
  if (source.format !== 'G16' || !(source.values instanceof Uint16Array) || source.values.length !== width * height) {
    throw new RangeError('Недопустимые данные G16.')
  }
  return source.values
}

function prepare(source: Surface, width: number, height: number) {
  assertSize(width, height)
  const input = samples(source)
  const result: Surface = input instanceof Uint16Array
    ? { format: 'G16', width, height, values: new Uint16Array(width * height) }
    : { width, height, rgba: new Uint8Array(width * height * 4) }
  const output = 'rgba' in result ? result.rgba : result.values
  return { input, output, result, channels: 'rgba' in result ? 4 : 1 }
}

export function crop(source: Surface, rect: Rect): Surface {
  assertRect(rect, source.width, source.height)
  const { input, output, result, channels } = prepare(source, rect.width, rect.height)
  const length = rect.width * channels
  for (let y = 0; y < rect.height; y++) {
    const start = ((rect.y + y) * source.width + rect.x) * channels
    output.set(input.subarray(start, start + length), y * length)
  }
  return result
}

// Flip in source space, then rotate clockwise. Inverse-map destination pixel
// centres through the rotated bounding box so no intermediate bitmap is needed.
export function transform(source: Surface, width: number, height: number, degrees: number,
  flipX: boolean, flipY: boolean, smooth: boolean): Surface {
  if (!Number.isFinite(degrees)) throw new RangeError('Недопустимый угол поворота.')
  const { input, output, result, channels } = prepare(source, width, height)
  const sw = source.width, sh = source.height
  const angle = degrees % 360 * Math.PI / 180
  const quarter = degrees % 90 === 0
  const cos = quarter ? Math.round(Math.cos(angle)) : Math.cos(angle)
  const sin = quarter ? Math.round(Math.sin(angle)) : Math.sin(angle)
  const boxW = sw * Math.abs(cos) + sh * Math.abs(sin)
  const boxH = sh * Math.abs(cos) + sw * Math.abs(sin)
  for (let y = 0; y < height; y++) {
    const dy = (y + 0.5 - height / 2) * boxH / height
    for (let x = 0; x < width; x++) {
      const dx = (x + 0.5 - width / 2) * boxW / width
      const u = sw / 2 + (flipX ? -1 : 1) * (dx * cos + dy * sin)
      const v = sh / 2 + (flipY ? -1 : 1) * (dy * cos - dx * sin)
      if (u < 0 || v < 0 || u >= sw || v >= sh) continue
      const out = (y * width + x) * channels
      if (!smooth || (Number.isInteger(u - 0.5) && Number.isInteger(v - 0.5))) {
        const index = (Math.floor(v) * sw + Math.floor(u)) * channels
        for (let k = 0; k < channels; k++) output[out + k] = input[index + k]!
        continue
      }

      const px = Math.max(0, u - 0.5), py = Math.max(0, v - 0.5)
      const x0 = Math.floor(px), y0 = Math.floor(py)
      const tx = px - x0, ty = py - y0
      const a = (y0 * sw + x0) * channels
      const b = x0 + 1 < sw ? a + channels : a
      const c = y0 + 1 < sh ? a + sw * channels : a
      const d = c + (b - a)
      let wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty
      let divisor = 1
      if (channels === 4) {
        const aa = wa * input[a + 3]!, ab = wb * input[b + 3]!
        const ac = wc * input[c + 3]!, ad = wd * input[d + 3]!
        const alpha = aa + ab + ac + ad
        output[out + 3] = Math.round(alpha)
        // Premultiply only for interpolation. If all samples are invisible,
        // interpolate their hidden RGB instead of discarding it.
        if (alpha > 0) {
          wa = aa; wb = ab; wc = ac; wd = ad
          divisor = alpha
        }
      }
      for (let k = 0; k < (channels === 4 ? 3 : 1); k++) {
        output[out + k] = Math.round((wa * input[a + k]! + wb * input[b + k]! +
          wc * input[c + k]! + wd * input[d + k]!) / divisor)
      }
    }
  }
  return result
}

export function fillRegion(source: Surface, rect: Rect, x: number, y: number, tolerance: number,
  limit?: Uint8Array): Uint8Array {
  assertRect(rect, source.width, source.height)
  const { width, height } = rect
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < rect.x || y < rect.y ||
      x >= rect.x + width || y >= rect.y + height) throw new RangeError('Точка за пределами области.')
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 255) {
    throw new RangeError('Допуск должен быть от 0 до 255.')
  }
  const input = samples(source)
  const seed = y * source.width + x
  const mask = new Uint8Array(width * height)
  if (limit && (limit.length !== mask.length || !limit[(y - rect.y) * width + x - rect.x])) {
    throw new RangeError('Точка находится вне выделения.')
  }
  if (tolerance === 255 && !limit) return mask.fill(255)
  function matches(i: number, local: number) {
    if (limit && !limit[local]) return false
    if (input instanceof Uint16Array) return Math.abs(input[i]! - input[seed]!) <= tolerance * 257
    for (let k = 0; k < 4; k++) {
      if (Math.abs(input[4 * i + k]! - input[4 * seed + k]!) > tolerance) return false
    }
    return true
  }

  // Iterative DFS: store the direction back to each parent in the result itself.
  // 0 = unseen, 1..4 = active, 255 = finished or root. No per-pixel stack.
  let pos = (y - rect.y) * width + x - rect.x
  mask[pos] = 255
  const back = [0, 1, -1, width, -width]
  while (true) {
    const col = pos % width, row = Math.floor(pos / width)
    const i = (row + rect.y) * source.width + rect.x + col
    if (col > 0 && !mask[pos - 1] && matches(i - 1, pos - 1)) mask[--pos] = 1
    else if (col + 1 < width && !mask[pos + 1] && matches(i + 1, pos + 1)) mask[++pos] = 2
    else if (row > 0 && !mask[pos - width] && matches(i - source.width, pos - width)) mask[pos -= width] = 3
    else if (row + 1 < height && !mask[pos + width] && matches(i + source.width, pos + width)) mask[pos += width] = 4
    else {
      const direction = mask[pos]!
      if (direction === 255) return mask
      mask[pos] = 255
      pos += back[direction]!
    }
  }
}

// Even-odd scan conversion at pixel centres. Half-open edges count a shared
// vertex once; intersections may lie outside the requested rectangle.
export function polygonMask(rect: Rect, points: [number, number][]): Uint8Array {
  assertRect(rect, maxSide, maxSide)
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('Недопустимая точка контура.')
  }
  const mask = new Uint8Array(rect.width * rect.height)
  if (points.length < 3) return mask
  const crossings: number[] = []
  for (let row = 0; row < rect.height; row++) {
    const y = rect.y + row + 0.5
    crossings.length = 0
    for (let j = points.length - 1, i = 0; i < points.length; j = i++) {
      const [x0, y0] = points[j]!, [x1, y1] = points[i]!
      if ((y0 > y) === (y1 > y)) continue
      crossings.push(Math.ceil(x0 + (y - y0) * (x1 - x0) / (y1 - y0) - 0.5) - rect.x)
    }
    crossings.sort((a, b) => a - b)
    const start = row * rect.width
    for (let i = 0; i < crossings.length; i += 2) {
      const left = Math.max(0, crossings[i]!), right = Math.min(rect.width, crossings[i + 1]!)
      if (left < right) mask.fill(255, start + left, start + right)
    }
  }
  return mask
}

function rgb(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new RangeError('Цвет должен быть в формате #RRGGBB.')
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
}

export function gradient(rect: Rect, from: string, to: string, vertical: boolean): Pixels {
  assertRect(rect, maxSide, maxSide)
  const a = rgb(from), b = rgb(to)
  const { width, height } = rect
  const rgba = new Uint8Array(width * height * 4)
  const last = Math.max(1, (vertical ? height : width) - 1)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    const n = vertical ? y : x
    for (let k = 0; k < 3; k++) rgba[i + k] = Math.round((a[k]! * (last - n) + b[k]! * n) / last)
    rgba[i + 3] = 255
  }
  return { width, height, rgba }
}
