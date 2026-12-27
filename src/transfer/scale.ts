import type { TextureEdit } from '../utx/index.ts'

export type Fit = 'exact' | 'fit' | 'crop' | 'stretch'
type Image = TextureEdit['image']
type Tap = [index: number, weight: number]

// Cover/contain need only the final footprint, never a gigantic intermediate canvas.
function axis(input: number, output: number, scaled: number, smooth: boolean): Tap[][] {
  const offset = Math.floor((output - scaled) / 2)
  const ratio = input / scaled
  return Array.from({ length: output }, (_, pos): Tap[] => {
    const n = pos - offset
    if (n < 0 || n >= scaled) return []
    const mid = (n + 0.5) * ratio
    if (!smooth) return [[Math.floor(mid), 1]]
    if (ratio <= 1) {
      const t = Math.max(0, Math.min(input - 1, mid - 0.5))
      const i = Math.floor(t)
      return t === i ? [[i, 1]] : [[i, 1 - (t - i)], [i + 1, t - i]]
    }
    const a = n * ratio, b = Math.min(input, (n + 1) * ratio)
    const result: Tap[] = []
    for (let i = Math.floor(a); i < b; i++) {
      result.push([i, (Math.min(b, i + 1) - Math.max(a, i)) / (b - a)])
    }
    return result
  })
}

/** Indexed images carry no palette. Only an actual letterbox needs a caller-selected P8 index. */
export function resize(image: Image, width: number, height: number, fit: Fit, smooth: boolean, paddingIndex?: number): Image {
  const count = image.width * image.height
  const valid = 'rgba' in image ? image.rgba instanceof Uint8Array && image.rgba.length === count * 4
    : image.format === 'P8' ? image.indices instanceof Uint8Array && image.indices.length === count
    : image.format === 'G16' && image.values instanceof Uint16Array && image.values.length === count
  if (!valid || ![image.width, image.height, width, height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) ||
      !['exact','fit','crop','stretch'].includes(fit) || typeof smooth !== 'boolean' ||
      (paddingIndex !== undefined && (!Number.isInteger(paddingIndex) || paddingIndex < 0 || paddingIndex > 255))) {
    throw new RangeError('Недопустимый размер, данные или параметры масштабирования.')
  }
  if (image.width === width && image.height === height) return image
  if (fit === 'exact') {
    throw new Error(`Изображение ${image.width} × ${image.height}, нужно ${width} × ${height}. Выберите способ подгонки.`)
  }
  const scale = (fit === 'fit' ? Math.min : Math.max)(width / image.width, height / image.height)
  const xs = axis(image.width, width, fit === 'stretch' ? width : Math.max(1, Math.round(image.width * scale)), smooth)
  const ys = axis(image.height, height, fit === 'stretch' ? height : Math.max(1, Math.round(image.height * scale)), smooth)
  const size = width * height
  if ('format' in image && image.format === 'P8') {
    if (smooth) throw new Error('Для интерполяции индексов нужны цвета палитры.')
    if (paddingIndex === undefined && (xs.some(t => !t.length) || ys.some(t => !t.length))) {
      throw new Error('Для полей P8 нужен индекс цвета фона. Используйте prepareReplacement с палитрой пакета.')
    }
    const indices = new Uint8Array(size)
    if (paddingIndex) indices.fill(paddingIndex)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = xs[x]![0], j = ys[y]![0]
      if (i && j) indices[y * width + x] = image.indices[j[0] * image.width + i[0]]!
    }
    return { format: 'P8', width, height, indices }
  }
  if ('format' in image) {
    const values = new Uint16Array(size)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let sum = 0
      for (const [j, wy] of ys[y]!) for (const [i, wx] of xs[x]!) {
        sum += image.values[j * image.width + i]! * wy * wx
      }
      values[y * width + x] = Math.round(sum)
    }
    return { format: 'G16', width, height, values }
  }
  const rgba = new Uint8Array(size * 4)
  const src = image.rgba
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pos = (y * width + x) * 4
    let r = 0, g = 0, b = 0, a = 0
    for (const [j, wy] of ys[y]!) for (const [i, wx] of xs[x]!) {
      const at = (j * image.width + i) * 4
      if (!smooth) {
        rgba[pos] = src[at]!
        rgba[pos + 1] = src[at + 1]!
        rgba[pos + 2] = src[at + 2]!
        rgba[pos + 3] = src[at + 3]!
      } else {
        const w = wy * wx * src[at + 3]!
        r += src[at]! * w; g += src[at + 1]! * w; b += src[at + 2]! * w; a += w
      }
    }
    if (a) {
      rgba[pos] = Math.round(r / a)
      rgba[pos + 1] = Math.round(g / a)
      rgba[pos + 2] = Math.round(b / a)
      rgba[pos + 3] = Math.round(a)
    }
  }
  return { width, height, rgba }
}
