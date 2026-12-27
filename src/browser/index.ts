import { decodeBase64 } from '../graphics/base64.ts'
import type { Rasterize } from '../graphics/compose.ts'
import { maxTemplate, validate, type Template } from '../graphics/model.ts'

type RasterLayer = Parameters<Rasterize>[0]
const maxPixels = 32 * 1024 * 1024
const maxCacheBytes = 32 * 1024 * 1024

function* imageSources(template: Template): Generator<string> {
  for (const layer of template.layers) {
    if (!layer.visible || !layer.opacity) continue
    if (layer.kind === 'region') yield* imageSources(layer.template)
    if (layer.kind === 'image') yield layer.src
  }
}

function validSide(n: number) {
  return Number.isInteger(n) && n >= 1 && n <= 4096
}

async function bitmap(src: string, remaining: number) {
  const bytes = decodeBase64(src.slice(src.indexOf(',') + 1), maxTemplate)
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 33 || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
      !validSide(header.getUint32(16)) || !validSide(header.getUint32(20))) {
    throw new Error('Недопустимый размер PNG в шаблоне.')
  }
  const pixels = header.getUint32(16) * header.getUint32(20)
  if (pixels > remaining) throw new Error('Суммарный размер изображений превышает 32 Мп.')
  if (typeof createImageBitmap !== 'function') throw new Error('Для изображений требуется createImageBitmap.')
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
  if (!validSide(image.width) || !validSide(image.height) || image.width * image.height !== pixels) {
    image.close()
    throw new Error('Недопустимый размер PNG в шаблоне.')
  }
  return image
}

// Keep the UTX samples out of the browser's premultiplied pixel pipeline.
function raster(layer: RasterLayer, w: number, h: number, pictures: Map<string, ImageBitmap>) {
  if (!validSide(w) || !validSide(h)) throw new RangeError('Размер холста должен быть от 1 до 4096 по каждой оси.')
  if (typeof OffscreenCanvas !== 'function') throw new Error('Для растеризации требуется OffscreenCanvas.')
  const ctx = new OffscreenCanvas(w, h).getContext('2d')
  if (!ctx) throw new Error('Не удалось создать холст.')
  const x = Math.round(layer.x * w / 100), y = Math.round(layer.y * h / 100)
  if (layer.kind === 'image') {
    const img = pictures.get(layer.src)
    if (!img) throw new Error('Изображение не подготовлено для растеризации.')
    const width = Math.max(1, Math.round(w * layer.width / 100))
    const height = Math.max(1, Math.round(width * img.height / img.width))
    ctx.imageSmoothingEnabled = layer.smooth
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, Math.round(x - width / 2), Math.round(y - height / 2), width, height)
  } else {
    const side = Math.min(w, h)
    const size = Math.max(1, Math.round(side * layer.size / 100))
    ctx.font = (layer.bold ? 'bold ' : '') + size + 'px Arial, sans-serif'
    ctx.textAlign = layer.align
    ctx.textBaseline = 'middle'
    if (layer.outline) {
      ctx.strokeStyle = layer.outlineColor
      ctx.lineJoin = 'round'
      ctx.lineWidth = Math.max(1, side * layer.outline / 100) * 2
      ctx.strokeText(layer.text, x, y)
    }
    ctx.fillStyle = layer.color
    ctx.fillText(layer.text, x, y)
  }
  const rgba = new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer)
  return { width: w, height: h, left: 0, top: 0, rgba }
}

/**
 * Prepare the visible PNGs once for synchronous compose() calls in a browser or worker.
 * Treat templates and returned pixel buffers as immutable while reusing the cache.
 * Text uses the system Arial/sans-serif fallback. Call close() in a finally block.
 */
export async function createBrowserRasterizer(templates: readonly Template[]): Promise<{
  rasterize: Rasterize
  close(): void
}> {
  const pictures = new Map<string, ImageBitmap>()
  const cache = new Map<RasterLayer, ReturnType<Rasterize>>()
  let bytes = 0, closed = false

  function close() {
    closed = true
    pictures.forEach(img => img.close())
    pictures.clear()
    cache.clear()
  }

  try {
    let remaining = maxPixels
    for (const template of new Set(templates)) {
      validate(template)
      for (const src of imageSources(template)) {
        if (pictures.has(src)) continue
        const img = await bitmap(src, remaining)
        pictures.set(src, img)
        remaining -= img.width * img.height
      }
    }
  } catch (error) {
    close()
    throw error
  }

  const rasterize: Rasterize = (layer, w, h) => {
    if (closed) throw new Error('Растеризатор уже закрыт.')
    const old = cache.get(layer)
    if (old?.width === w && old.height === h) return old
    const result = raster(layer, w, h, pictures)
    const added = result.rgba.byteLength - (old?.rgba.byteLength ?? 0)
    if (bytes + added <= maxCacheBytes) {
      bytes += added
      cache.set(layer, result)
    }
    return result
  }
  return { rasterize, close }
}
