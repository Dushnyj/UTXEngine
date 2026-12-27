import { defaults, maxLayers, maxPoints, maxStrokes, validate, type Layer, type Raster, type Stroke, type Template } from './model.ts'

export function blank(mode: Raster['mode'] = 'paint'): Raster {
  return { ...defaults, kind: 'raster', mode, strokes: [] }
}

export function paintTarget(active: Layer | undefined, stroke: Stroke) {
  if (active?.locked) throw new Error('Слой заблокирован.')
  if (active?.kind !== 'raster') return blank(stroke.erase || stroke.preserveAlpha ? 'retouch' : 'paint')
  if (!active.visible || !active.opacity) throw new Error('Включите видимость слоя и задайте непрозрачность.')
  return active
}

// Snapshots are immutable. Reuse checked budgets rather than walking every
// previous brush point and embedded image on every pointerup.
const budgets = new WeakMap<Template, ReturnType<typeof validate>>()
export function budget(template: Template) {
  let result = budgets.get(template)
  if (!result) {
    result = validate(template)
    budgets.set(template, result)
  }
  return result
}

export function appendStroke(doc: Template, index: number, stroke: Stroke): Template {
  const active = doc.layers[index]
  const target = paintTarget(active, stroke)
  const used = budget(doc)
  const extra = validate({ version: 2, layers: [stroke] })
  if (used.points + extra.points > maxPoints || used.strokes >= maxStrokes) {
    throw new Error('Достигнут лимит точек или мазков. Преобразуйте слой в растр.')
  }
  const count = used.count + Number(target !== active)
  if (count > maxLayers) throw new Error('Достигнут лимит слоёв.')
  const layer: Raster = { ...target, strokes: [...target.strokes, stroke] }
  const layers = target === active ? doc.layers.with(index, layer) : [...doc.layers, layer]
  const next: Template = { version: 2, layers }
  if (extra.raw) budget(next)
  else budgets.set(next, { count, points: used.points + extra.points, strokes: used.strokes + 1, raw: used.raw })
  return next
}
