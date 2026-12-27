import type { Template } from '../../src/graphics/index.ts'

type Resource = string | ArrayBufferLike
const resources = new WeakMap<Template, Set<Resource>>()

function allocations(template: Template) {
  const saved = resources.get(template)
  if (saved) return saved
  const items = new Set<Resource>()
  for (const layer of template.layers) {
    if (layer.kind === 'image') items.add(layer.src)
    if (layer.kind === 'stroke' && layer.mask) items.add(layer.mask.buffer)
    if (layer.kind === 'region') {
      if (layer.rect.mask) items.add(layer.rect.mask.buffer)
      for (const item of allocations(layer.template)) items.add(item)
    }
    if (layer.kind !== 'raster') continue
    const { patch, clear } = layer
    if (patch) {
      const { image, mask } = patch
      items.add('rgba' in image ? image.rgba.buffer : image.values.buffer)
      if (mask) items.add(mask.buffer)
    }
    if (clear?.mask) items.add(clear.mask.buffer)
    for (const stroke of layer.strokes) if (stroke.mask) items.add(stroke.mask.buffer)
  }
  resources.set(template, items)
  return items
}

// Undo records share immutable pixels, embedded PNGs and masks. Limit those
// separately from point counts: many rotations can retain unique large rasters.
export function trimHistory(history: { template: Template }[], current: Template, limit = 256 * 1024 * 1024) {
  const seen = new Set<Resource>()
  for (let i = history.length; i >= 0; i--) {
    const template = i === history.length ? current : history[i]!.template
    for (const item of allocations(template)) {
      if (seen.has(item)) continue
      seen.add(item)
      limit -= typeof item === 'string' ? item.length * 2 : item.byteLength
    }
    if (limit < 0 || history.length - i > 256) {
      history.splice(0, i + 1)
      break
    }
  }
}
