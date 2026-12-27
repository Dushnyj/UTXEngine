import type { Point, Rect } from '../../src/graphics/index.ts'

type Size = Pick<Rect, 'width' | 'height'>
export const centered = { zoom: 0, dx: 0, dy: 0 }
export const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type Handle = typeof handles[number] | 'move'
const scales = [0.0625, 0.125, 0.25, 0.5, 1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64]
const limit = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max))

function origin(available: number, length: number, offset: number) {
  const visible = Math.min(24, Math.ceil(length / 2), available)
  return limit(Math.round((available - length) / 2 + offset), visible - length, available - visible)
}

export function place({ zoom, dx, dy }: typeof centered, view: Size, image: Size) {
  const fit = Math.max(.01, Math.min(32, (view.width - 44) / image.width, (view.height - 44) / image.height))
  const scale = zoom || (fit >= 1 ? Math.floor(fit) : fit)
  const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale))
  return { scale, width, height, x: origin(view.width, width, dx), y: origin(view.height, height, dy) }
}

export function zoomAt(state: typeof centered, view: Size, image: Size, [x, y]: Point, dir: number) {
  const from = place(state, view, image)
  const zoom = dir > 0 ? scales.find(n => n > from.scale) : scales.findLast(n => n < from.scale)
  if (!zoom) return state
  const to = place({ ...centered, zoom }, view, image)
  return {
    zoom,
    dx: x - (x - from.x) * to.width / from.width - (view.width - to.width) / 2,
    dy: y - (y - from.y) * to.height / from.height - (view.height - to.height) / 2,
  }
}

export function boxFromPixels([x, y]: Point, [u, v]: Point): Rect {
  return { x: Math.min(x, u), y: Math.min(y, v), width: Math.abs(x - u) + 1, height: Math.abs(y - v) + 1 }
}

// strokePath's integer texel centres are half a texel from a CSS box's origin.
export function brushCentre([x, y]: Point, { width, height }: Size, diameter: number): Point {
  const offset = diameter % 2 ? .5 : 1
  return [Math.min(width - 1, Math.floor(x * width / 100)) + offset,
    Math.min(height - 1, Math.floor(y * height / 100)) + offset]
}

export function moveBox(box: Rect, handle: Handle, dx: number, dy: number, image: Size): Rect {
  const { x, y, width, height } = box
  if (handle === 'move') {
    return { ...box, x: limit(x + dx, 0, image.width - width), y: limit(y + dy, 0, image.height - height) }
  }
  const left = handle.includes('w') ? limit(x + dx, 0, x + width - 1) : x
  const top = handle.includes('n') ? limit(y + dy, 0, y + height - 1) : y
  const right = handle.includes('e') ? limit(x + width + dx, x + 1, image.width) : x + width
  const bottom = handle.includes('s') ? limit(y + height + dy, y + 1, image.height) : y + height
  return { x: left, y: top, width: right - left, height: bottom - top }
}
