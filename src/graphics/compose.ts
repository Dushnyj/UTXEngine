import type { G16Image, Pixels } from '../utx/index.ts'
import { checkPixels } from '../utx/pixels.ts'
import type { Common, Layer, MaskedRect, Raster, Stroke, Template } from './model.ts'
import { assertRect, crop, type Surface } from './regions.ts'
export type { Surface } from './regions.ts'
import { strokePath, type Span } from './stroke.ts'

export type Rasterize = (
  layer: Extract<Layer, {kind: 'text' | 'image'}>, width: number, height: number,
) => Pixels & { left: number; top: number }

type Paint = (index: number, r: number, g: number, b: number, alpha: number) => void
const byte = (value: number) => Math.round(Math.max(0, Math.min(255, value)))
const luminance = (r: number, g: number, b: number) => (2126 * r + 7152 * g + 722 * b) / 10000

function blend(mode: Common['blend'], d: number, s: number, max: number) {
  switch (mode) {
    case 'multiply': return d * s / max
    case 'screen': return d + s - d * s / max
    case 'normal': return s
  }
}

// Source-over in straight alpha. Only the overlap uses the blend function; a
// multiply layer over a transparent backdrop must still show its original RGB.
function painter(target: Surface, layer: Layer): Paint {
  const { blend: mode } = layer
  const preserve = layer.kind === 'stroke' && layer.preserveAlpha
  const erase = layer.kind === 'stroke' && layer.erase
  const opacity = layer.opacity / 100
  if ('values' in target) {
    const { values } = target
    return (i, r, g, b, alpha) => {
      if (!alpha) return
      const old = values[i]!
      const shade = erase ? 0 : blend(mode, old, luminance(r,g,b) * 257, 65535)
      values[i] = Math.round(old + opacity * (alpha / 255) * (shade - old))
    }
  }
  const { rgba } = target
  return (i, r, g, b, alpha) => {
    if (!alpha) return
    const at = i * 4
    const a = opacity * (alpha / 255)
    const old = rgba[at + 3]!
    if (preserve && (!old || erase)) return
    if (erase) {
      rgba[at + 3] = Math.round(old * (1 - a))
      return
    }
    const out = old + a * (255 - old)
    if (out < 0.5) return // no representable coverage; keep hidden RGB
    const weight = preserve ? a : a * 255 / out
    const coverage = old / 255
    for (let c = 0; c < 3; c++) {
      const d = rgba[at + c]!
      const s = c === 0 ? r : c === 1 ? g : b
      const mixed = s + coverage * (blend(mode, d, s, 255) - s)
      rgba[at + c] = Math.round(d + weight * (mixed - d))
    }
    if (!preserve) rgba[at + 3] = Math.round(out)
  }
}

function adjust(target: Surface, layer: Extract<Layer, {kind: 'adjust'}>) {
  const { brightness, contrast, saturation, hue, blend: mode } = layer
  if (!brightness && !contrast && !saturation && !hue) return
  const opacity = layer.opacity / 100
  const gain = 1 + contrast / 100
  const bias = (brightness - contrast / 2) / 100
  if ('values' in target) {
    const { values } = target
    for (let i = 0; i < values.length; i++) {
      const v = values[i]!
      const corrected = Math.min(65535, Math.max(0, gain * v + 65535 * bias))
      values[i] = Math.round(v + opacity * (blend(mode, v, corrected, 65535) - v))
    }
    return
  }

  // Rotate the R-Y and B-Y chroma axes, then recover green at the same luma.
  const radians = hue * Math.PI / 180
  const cos = Math.cos(radians) * (1 + saturation / 100)
  const sin = Math.sin(radians) * (1 + saturation / 100)
  const { rgba } = target
  function channel(old: number, value: number) {
    const corrected = Math.max(0, Math.min(255, gain * value + 255 * bias))
    return byte(old + opacity * (blend(mode, old, corrected, 255) - old))
  }
  for (let i = 0; i < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue
    const r = rgba[i]!, g = rgba[i + 1]!, b = rgba[i + 2]!
    const y = luminance(r, g, b)
    const red = cos * (r - y) + sin * (b - y)
    const blue = cos * (b - y) - sin * (r - y)
    rgba[i] = channel(r, y + red)
    rgba[i + 1] = channel(g, y - (2126 * red + 722 * blue) / 7152)
    rgba[i + 2] = channel(b, y + blue)
  }
}

function stamp(target: Surface, image: ReturnType<Rasterize>, paint: Paint) {
  const { left, top, width, height, rgba } = image
  checkPixels(image, width, height)
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(top)) throw new Error('Неверное положение растрового слоя.')
  const right = Math.min(target.width, left + width), bottom = Math.min(target.height, top + height)
  for (let y = Math.max(0, top); y < bottom; y++) {
    for (let x = Math.max(0, left); x < right; x++) {
      const at = ((y - top) * width + x - left) * 4
      paint(y * target.width + x, rgba[at]!, rgba[at + 1]!, rgba[at + 2]!, rgba[at + 3]!)
    }
  }
}

function border(w: number, h: number, inset: number, size: number, span: Span) {
  const edge = inset + size
  for (let y = inset; y < h - inset; y++) {
    if (y < edge || y >= h - edge || 2 * edge >= w) span(y, inset, w - inset)
    else {
      span(y, inset, edge)
      span(y, w - edge, w - inset)
    }
  }
}

function ink(target: Surface, layer: Extract<Layer, {kind: 'frame' | 'fill' | 'stroke'}>, dirty?: Span): Span {
  const paint = painter(target, layer)
  const color = parseInt(layer.color.slice(1), 16)
  const r = color >> 16, g = (color >> 8) & 255, b = color & 255
  return (y, left, right) => {
    const end = y * target.width + right
    for (let i = y * target.width + left; i < end; i++) paint(i, r, g, b, 255)
    dirty?.(y, left, right)
  }
}

/** Live painting and template replay share geometry, coverage and blending. */
export function startStroke(target: Surface, layer: Stroke, dirty?: Span) {
  const { width, height } = target
  const diameter = Math.max(1, Math.round(layer.size * Math.min(width, height) / 100))
  const draw = ink(target, layer, dirty)
  const { clip, mask } = layer
  if (!clip) return strokePath(width, height, diameter, draw)
  assertRect(clip, width, height)
  return strokePath(width, height, diameter, (y, left, right) => {
    if (y < clip.y || y >= clip.y + clip.height) return
    left = Math.max(left, clip.x)
    right = Math.min(right, clip.x + clip.width)
    if (left >= right) return
    if (!mask) return draw(y, left, right)
    const offset = (y - clip.y) * clip.width - clip.x
    while (left < right) {
      while (left < right && !mask[offset + left]) left++
      const start = left
      while (left < right && mask[offset + left]) left++
      if (left > start) draw(y, start, left)
    }
  })
}

export function cloneSurface<T extends Surface>(image: T): T {
  return 'rgba' in image ? { ...image, rgba: image.rgba.slice() } : { ...image, values: image.values.slice() }
}

export function transparent(width: number, height: number): Pixels {
  return { width, height, rgba: new Uint8Array(width * height * 4) }
}

export type RasterState = { bottom: Surface; ink: Surface }

// A replacement includes zero-alpha texels. A paste on a transparent paint
// layer, by contrast, composites over its neighbours rather than clearing them.
function write(target: Surface, rect: MaskedRect, image?: Surface) {
  assertRect(rect, target.width, target.height)
  const { x, y, width, height, mask } = rect
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      const i = dy * width + dx
      if (mask && !mask[i]) continue
      const j = (dy + y) * target.width + dx + x
      if ('values' in target) {
        if (!image) target.values[j] = 0
        else if ('values' in image) target.values[j] = image.values[i]!
        else {
          const c = image.rgba
          target.values[j] = Math.round(luminance(c[i*4]!, c[i*4+1]!, c[i*4+2]!) * 257 * c[i*4+3]! / 255)
        }
      } else {
        const to = j * 4, rgba = target.rgba
        if (!image) rgba[to + 3] = 0
        else if ('values' in image) {
          rgba[to] = rgba[to+1] = rgba[to+2] = Math.round(image.values[i]! / 257)
          rgba[to+3] = 255
        } else {
          const src = image.rgba
          const at = i * 4
          rgba[to] = src[at]!; rgba[to+1] = src[at+1]!; rgba[to+2] = src[at+2]!; rgba[to+3] = src[at+3]!
        }
      }
    }
  }
}

export function beginRaster(bottom: Surface, layer: Raster): RasterState {
  const ink = layer.mode === 'paint' ? transparent(bottom.width, bottom.height) : cloneSurface(bottom)
  if (layer.clear) write(ink, layer.clear)
  if (layer.patch) {
    const { x, y, image, mask } = layer.patch
    write(ink, { x, y, width: image.width, height: image.height, ...(mask && { mask }) }, image)
  }
  return { bottom, ink }
}

// Layer opacity is applied once to the finished layer, not per dab. On the
// live path the same projector runs only on newly covered scanline segments.
export function projectRaster(target: Surface, state: RasterState, layer: Raster): Span {
  const { bottom, ink } = state
  const paint = painter(target, layer)
  const amount = layer.opacity / 100
  const mix = (d: number, s: number, max: number) => Math.round(d + amount * (blend(layer.blend, d, s, max) - d))
  return (y, left, right) => {
    const first = y * target.width + left, end = y * target.width + right
    if (layer.mode === 'paint' && 'rgba' in ink) {
      if ('values' in target && 'values' in bottom) target.values.set(bottom.values.subarray(first, end), first)
      if ('rgba' in target && 'rgba' in bottom) target.rgba.set(bottom.rgba.subarray(first * 4, end * 4), first * 4)
      const c = ink.rgba
      for (let i = first; i < end; i++) {
        const at = i * 4
        if (c[at + 3]) paint(i, c[at]!, c[at + 1]!, c[at + 2]!, c[at + 3]!)
      }
    } else if ('values' in target && 'values' in ink && 'values' in bottom) {
      for (let i = first; i < end; i++) {
        const d = bottom.values[i]!, s = ink.values[i]!
        target.values[i] = d === s ? d : mix(d, s, 65535)
      }
    } else if ('rgba' in target && 'rgba' in ink && 'rgba' in bottom) {
      const out = target.rgba, bg = bottom.rgba, src = ink.rgba
      if (layer.blend === 'normal' && amount === 1) {
        out.set(src.subarray(first * 4, end * 4), first * 4)
        return
      }
      for (let k = first * 4; k < end * 4; k += 4) {
        const old = bg[k+3]!, alpha = src[k+3]!
        const a = old * (1 - amount) + alpha * amount
        const weight = a ? alpha * amount / a : amount
        for (let c = k; c < k + 3; c++) {
          const d = bg[c]!, s = src[c]!
          const color = d === s ? s : s + (blend(layer.blend, d, s, 255) - s) * old / 255
          out[c] = Math.round(d + weight * (color - d))
        }
        out[k+3] = Math.round(a)
      }
    }
  }
}

function replay(ink: Surface, layer: Stroke) {
  if (!layer.visible || !layer.opacity) return
  const add = startStroke(ink, layer)
  for (const point of layer.points) add(point)
}

export function compose(source: Pixels, template: Template, rasterize?: Rasterize): Pixels
export function compose(source: G16Image, template: Template, rasterize?: Rasterize): G16Image
export function compose(source: Surface, template: Template, rasterize?: Rasterize,
  retain?: (state: RasterState) => void): Surface
/** Render a validated template bottom to top without mutating its inputs. */
export function compose(source: Surface, template: Template, rasterize?: Rasterize,
  retain?: (state: RasterState) => void): Surface {
  const { width, height } = source
  let target: Surface
  if ('rgba' in source) {
    checkPixels(source, width, height)
    target = { width, height, rgba: new Uint8Array(source.rgba) }
  } else {
    if (source.format !== 'G16' || !(source.values instanceof Uint16Array) || source.values.length !== width * height ||
      !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) {
      throw new Error('Недопустимый размер или данные G16.')
    }
    target = { format: 'G16', width, height, values: new Uint16Array(source.values) }
  }
  const short = Math.min(width, height)
  const px = (value: number) => Math.round(value * short / 100)
  for (const layer of template.layers) {
    if (!layer.visible || !layer.opacity) continue
    if (layer.kind === 'adjust') {
      adjust(target, layer)
      continue
    }
    if (layer.kind === 'region') {
      const { rect } = layer
      const image = compose(crop(target, rect), layer.template, rasterize)
      const state = { bottom: cloneSurface(target), ink: target }
      write(target, rect, image)
      const render = projectRaster(target, state, { ...layer, kind: 'raster', mode: 'retouch', strokes: [] })
      for (let y = rect.y; y < rect.y + rect.height; y++) render(y, rect.x, rect.x + rect.width)
      continue
    }
    if (layer.kind === 'raster') {
      const state = beginRaster(target, layer)
      for (const stroke of layer.strokes) replay(state.ink, stroke)
      target = cloneSurface(state.bottom)
      const render = projectRaster(target, state, layer)
      for (let y = 0; y < height; y++) render(y, 0, width)
      if (layer === template.layers.at(-1)) retain?.(state)
      continue
    }
    if (layer.kind === 'stroke') {
      replay(target, layer)
      continue
    }
    if (layer.kind === 'image' || layer.kind === 'text') {
      if (!rasterize) throw new Error('Для текста и изображений требуется растеризация.')
      stamp(target, rasterize(layer, width, height), painter(target, layer))
      continue
    }
    const span = ink(target, layer)
    if (layer.kind === 'frame') border(width, height, px(layer.inset), Math.max(1, px(layer.thickness)), span)
    else for (let y = 0; y < height; y++) span(y, 0, width)
  }
  return target
}
