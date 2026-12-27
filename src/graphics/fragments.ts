import { encode } from 'fast-png'
import { blank } from './paintLayer.ts'
import { crop, transform, type Rect, type Surface } from './regions.ts'
import type { MaskedRect, Patch, Raster } from './model.ts'

export const bounds = (width: number, height: number): Rect => ({ x: 0, y: 0, width, height })
export const geometry = ({ x, y, width, height }: Rect): Rect => ({ x, y, width, height })
export function extent(p: Patch): MaskedRect {
  return { x: p.x, y: p.y, width: p.image.width, height: p.image.height, ...(p.mask && { mask: p.mask }) }
}

export function pixelsIn(source: Surface, rect: MaskedRect): Patch {
  const image = crop(source, rect)
  if (rect.mask) {
    for (let i = 0; i < rect.mask.length; i++) {
      if (rect.mask[i]) continue
      if ('rgba' in image) image.rgba.fill(0, i * 4, i * 4 + 4)
      else image.values[i] = 0
    }
  }
  return { x: rect.x, y: rect.y, image, ...(rect.mask && { mask: rect.mask }) }
}

export function encodeFragment(image: Surface) {
  const { width, height } = image
  return 'values' in image
    ? encode({ width, height, depth: 16, channels: 1, data: image.values })
    : encode({ width, height, depth: 8, channels: 4, data: image.rgba })
}

export interface Transform { degrees: number; flipX: boolean; flipY: boolean; smooth: boolean }
export const identity: Transform = { degrees: 0, flipX: false, flipY: false, smooth: false }

export function reshape(p: Patch, rect: Rect, t: Transform): Patch {
  const { x, y, width, height } = rect
  const { degrees, flipX, flipY, smooth } = t
  if (width === p.image.width && height === p.image.height && !degrees && !flipX && !flipY) return { ...p, x, y }
  const image = transform(p.image, width, height, degrees, flipX, flipY, smooth)
  if (!p.mask && degrees % 90 === 0) return { x, y, image }
  const values = p.mask ? Uint16Array.from(p.mask) : new Uint16Array(p.image.width * p.image.height).fill(255)
  const mask = transform({ width: p.image.width, height: p.image.height, format: 'G16', values },
    width, height, degrees, flipX, flipY, false)
  if (!('values' in mask)) throw new Error('Повреждена маска преобразования.')
  return { x, y, image, mask: Uint8Array.from(mask.values) }
}

export function tight(rect: Rect, mask: Uint8Array): MaskedRect {
  let left = rect.width, right = 0, top = rect.height, bottom = 0
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const x = i % rect.width, y = Math.floor(i / rect.width)
    left = Math.min(left, x); right = Math.max(right, x + 1)
    top = Math.min(top, y); bottom = y + 1
  }
  if (left >= right) throw new Error('В области нет выделенных пикселей.')
  const width = right - left, height = bottom - top
  const data = new Uint8Array(width * height)
  for (let i = 0; i < height; i++) {
    const start = (i + top) * rect.width + left
    data.set(mask.subarray(start, start + width), i * width)
  }
  return { x: rect.x + left, y: rect.y + top, width, height, mask: data }
}

/** Flatten backdrop-dependent effects to the exact changed texels. Never
 * bake the rest of the atlas into an otherwise portable layer. */
export function baked(image: Surface, name: string, before?: Surface): Raster {
  const { width, height } = image
  const mask = new Uint8Array(width * height)
  if (!before && 'rgba' in image) {
    for (let i = 0; i < mask.length; i++) if (image.rgba[4*i+3]) mask[i] = 255
  } else if (before && 'values' in before && 'values' in image) {
    for (let i = 0; i < mask.length; i++) if (image.values[i] !== before.values[i]) mask[i] = 255
  } else if (before && 'rgba' in before && 'rgba' in image) {
    for (let i = 0; i < mask.length * 4; i++) if (image.rgba[i] !== before.rgba[i]) mask[i >> 2] = 255
  } else throw new Error('Несовместимые поверхности для объединения.')
  const rect = tight(bounds(width, height), mask)
  return { ...blank(before ? 'retouch' : 'paint'), name, patch: pixelsIn(image, before ? rect : geometry(rect)) }
}
