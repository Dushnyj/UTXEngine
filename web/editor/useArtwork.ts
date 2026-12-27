import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Edits } from '../transfer/edits.ts'
import type { Drawing } from '../transfer/protocol.ts'
import { download } from '../transfer/output.ts'
import { readFragment } from '../../src/transfer/index.ts'
import { describe, type Texture } from '../workspace.ts'
import {
  assertRect, baked, blank, bounds, defaults, encodeFragment, extent, fillRegion, geometry, gradient,
  identity, maxTemplate, parseTemplate, pixelsIn, polygonMask, reshape, tight, type Layer, type MaskedRect,
  type Patch, type Point, type Raster, type Rect, type Surface, type Transform,
} from '../../src/graphics/index.ts'
import type { Stack } from './useLayers.ts'
import type { BrushSettings } from './controls.tsx'

export type Tool = 'select' | 'wand' | 'lasso' | 'bucket' | 'gradient' | null
export type Merge = 'single' | 'down' | 'chosen' | 'visible'
const clipboardByWorkspace = new WeakMap<Edits, Patch>()
interface Options {
  edits: Edits; row: Texture; spec: Drawing; stack: Stack
  brush: BrushSettings | null; setBrush: (b: BrushSettings | null) => void
  setLoading: (state: boolean) => void; error: (msg: string) => void
}

export function useArtwork({ edits, row, spec, stack, brush, setBrush, setLoading, error }: Options) {
  const { width, height } = row.item.levels[spec.level]!
  const full = bounds(width, height)
  const { active, layers, index } = stack
  const getSurface = useRef<(() => Surface | undefined) | null>(null)
  const [tool, switchTool] = useState<Tool>(null)
  const [area, setArea] = useState<MaskedRect | null>(null)
  const [floating, float] = useState<Layer | null>(null)
  const [clipboard, store] = useState(() => clipboardByWorkspace.get(edits))
  const [group, setGroup] = useState<{ document: Drawing['template']; items: Layer[] } | null>(null)
  const marked = group?.document === stack.template ? group.items : []
  function mark(items: Layer[]) {
    setGroup(items.length ? { document: stack.template, items } : null)
  }
  const [primary, foreground] = useState('#ffffff')
  const [secondary, background] = useState('#000000')
  const [tolerance, setTolerance] = useState(8)
  const [vertical, setVertical] = useState(false)
  const [smooth, setSmooth] = useState(false)
  const [pen, setPen] = useState<BrushSettings | null>(null)
  const [pencil, setPencil] = useState(false)
  const rect: MaskedRect = area ?? full
  const side = Math.min(width, height)
  const selected = layers.filter(l => l === active || marked.includes(l))
  const selection = useMemo(() => area ? geometry(area) : null, [area])
  const target = floating === active && active?.kind === 'raster' && active.patch && !active.strokes.length ? active : null
  const color = brush?.color ?? primary

  function select(region: MaskedRect | null) {
    setArea(region)
    float(null)
  }
  const selections = useRef(new WeakMap<Drawing['template'], { id: string; area: MaskedRect | null; floating: Layer | null }>())
  useLayoutEffect(() => () => {
    selections.current.set(stack.template, { id: row.id, area, floating })
  }, [row.id, stack.template, area, floating])
  useLayoutEffect(() => {
    const prior = selections.current.get(stack.template)
    if (prior?.id === row.id) { setArea(prior.area); float(prior.floating) }
    else if (prior) select(null)
  }, [row.id, stack.template])
  function choose(mode: Tool) {
    if (brush) { setPen(brush); foreground(brush.color) }
    setBrush(null)
    switchTool(mode)
  }
  function changeBrush(next: BrushSettings | null) {
    switchTool(null)
    const last = next ?? brush
    if (last) { setPen(last); foreground(last.color) }
    setBrush(next)
  }
  function draw(kind: 'brush' | 'erase' | 'pencil', toggle = true) {
    const erase = kind === 'erase'
    if (toggle && brush && brush.erase === erase && pencil === (kind === 'pencil')) return changeBrush(null)
    const current = brush ?? pen
    const unit = 100 / side
    const size = kind === 'pencil' ? unit : current?.size ?? Math.min(100, unit * 2)
    setPencil(kind === 'pencil')
    changeBrush({ size, erase, color, opacity: current?.opacity ?? 100,
      ...(current?.preserveAlpha && !erase && { preserveAlpha: true }) })
  }
  function setColor(value: string) {
    foreground(value)
    if (brush) changeBrush({ ...brush, color: value })
  }
  function swap() {
    background(color)
    setColor(secondary)
  }
  function pick(index: number, multiple: boolean, range: boolean) {
    choose(null)
    float(null)
    const item = layers[index]
    if (range && item && stack.index >= 0) {
      mark(layers.slice(Math.min(index, stack.index), Math.max(index, stack.index) + 1))
    } else if (multiple && item && active) {
      if (item !== active && selected.includes(item)) {
        mark(selected.filter(s => s !== item))
        return
      }
      mark(selected)
    } else mark([])
    stack.select(index)
  }
  function read() {
    const current = getSurface.current?.()
    if (!current) throw new Error('Дождитесь готовности вкладки «Слои».')
    return current
  }
  function guard(task: () => void) {
    try { error(''); task() } catch (e) { error(describe(e)) }
  }
  async function load(task: () => Promise<void>) {
    setLoading(true)
    try { error(''); await task() }
    catch (e) { error(describe(e)) }
    finally { setLoading(false) }
  }
  function transform(to: Rect, changes: Partial<Transform> = {}) {
    guard(() => {
      assertRect(to, width, height)
      const input = target?.patch ?? pixelsIn(read(), rect)
      const patch = reshape(input, to, { ...identity, smooth, ...changes })
      const layer = target ? { ...target, patch } :
        { ...blank('retouch'), name: 'Преобразование', patch, clear: rect }
      if (active?.locked) throw new Error('Слой заблокирован.')
      if (target ? stack.change(layers.with(index, layer), index) : stack.append(layer)) {
        float(layer)
        setArea(extent(patch))
      }
    })
  }
  function copy(cut = false) {
    guard(() => {
      const fragment = pixelsIn(read(), rect)
      clipboardByWorkspace.set(edits, fragment)
      store(fragment)
      if (cut) clear()
    })
  }
  function clear() {
    if (active?.locked) return error('Слой заблокирован.')
    if (stack.append({ ...blank('retouch'), clear: rect, name: 'Очистка области' })) float(null)
  }
  function paste(input = clipboard) {
    if (!input) return
    guard(() => {
      const { image } = input
      const x = area?.x ?? Math.min(width - image.width, input.x)
      const y = area?.y ?? Math.min(height - image.height, input.y)
      const patch = { ...input, x, y }
      assertRect(extent(patch), width, height)
      const layer = { ...blank('values' in image ? 'retouch' : 'paint'), patch, name: 'Вставка' }
      if (stack.append(layer)) {
        choose('select')
        setArea(extent(patch))
        float(layer)
      }
    })
  }
  function save() {
    guard(() => {
      const { image } = pixelsIn(read(), rect)
      const png = encodeFragment(image)
      const name = row.name.replace(/[\\/:*?"<>|]/g, '_') + '_' + rect.x + '_' + rect.y + '.png'
      download(name, new Blob([new Uint8Array(png)], { type: 'image/png' }))
    })
  }
  function importCell(file: File, json: boolean) {
    void load(async () => {
      if (json) {
        if (file.size > maxTemplate) throw new Error('Шаблон превышает 24 МиБ.')
        const template = parseTemplate(await file.text())
        stack.append({ kind: 'region', ...defaults, name: 'Шаблон области', rect, template })
      } else {
        if (file.size > 160 * 1024 * 1024) throw new Error('Файл PNG превышает 160 МиБ.')
        const image = readFragment(new Uint8Array(await file.arrayBuffer()))
        const patch = reshape({ x: 0, y: 0, image }, rect, { ...identity, smooth })
        if (rect.mask) patch.mask = rect.mask
        stack.append({ ...blank('retouch'), name: 'Замена области', patch })
      }
      float(null)
    })
  }
  function fill(x: number, y: number) {
    guard(() => {
      const region = tool === 'wand' ? full : rect
      const mask = fillRegion(read(), region, x, y, tolerance, tool === 'wand' ? undefined : rect.mask)
      if (tool === 'wand') {
        select(tight(region, mask))
        return
      }
      const part = tight(region, mask)
      const { mask: clipped } = part
      const image = gradient(part, color, color, false)
      stack.append({ ...blank(), name: 'Ведро', patch: { x: part.x, y: part.y, image, ...(clipped && { mask: clipped }) } })
    })
  }
  function lasso(points: Point[]) {
    guard(() => {
      const shape = tight(full, polygonMask(full, points))
      select(shape)
      switchTool('select')
    })
  }
  function fade() {
    guard(() => {
      const image = gradient(rect, color, secondary, vertical)
      const patch = { x: rect.x, y: rect.y, image, ...(rect.mask && { mask: rect.mask }) }
      stack.append({ ...blank(), name: 'Градиент', patch })
    })
  }

  async function render(layers: Layer[], isolated: boolean): Promise<Surface> {
    const edit = { ...spec, template: { version: 2 as const, layers } }
    const { pixels, heights } = await edits.canvas(row, edit, isolated ? 'isolated' : 'layers')
    return heights ? { format: 'G16', width, height, values: heights } : pixels
  }
  function merge(how: Merge) {
    if (!active && how !== 'visible') return
    const chosen = how === 'visible' ? layers.filter(l => l.visible) :
      how === 'single' ? layers.slice(index, index + 1) : how === 'down' ? layers.slice(index - 1, index + 1) : selected
    if (!chosen.length || chosen.some(l => l.locked || !l.visible)) return error('Выберите видимые незаблокированные слои.')
    void load(async () => {
      const top = layers.indexOf(chosen.at(-1)!)
      const under = layers.slice(0, top).filter(l => !chosen.includes(l))
      // Non-adjacent layers can't be moved through a visible intervening
      // layer without altering z-order. Bake their contribution in place.
      const interleaved = layers.slice(layers.indexOf(chosen[0]!), top).some(l => l.visible && !chosen.includes(l))
      const context = interleaved || chosen.some(l => l.kind === 'adjust' || l.kind === 'region' ||
        (l.kind === 'raster' && l.mode === 'retouch') || (l.kind === 'stroke' && l.erase) ||
        (how !== 'single' && l.blend !== 'normal'))
      const name = how === 'single' ? active?.name || 'Растр' : 'Объединённый слой'
      let layer: Raster
      if (context) {
        const before = await render(under, false)
        const after = await render(layers.slice(0, top + 1), false)
        layer = baked(after, name, before)
      } else {
        const input = how === 'single' ? chosen.map(l => ({ ...l, ...defaults })) : chosen
        layer = baked(await render(input, true), name)
        if (how === 'single' && active) {
          layer.blend = active.blend
          layer.opacity = active.opacity
        }
      }
      if (!stack.change([...under, layer, ...layers.slice(top + 1)], under.length)) return
      if (how === 'single' && layer.patch && layer.mode === 'paint') {
        choose('select')
        float(layer)
        setArea(extent(layer.patch))
      } else select(null)
    })
  }
  return { tool, choose, area, rect, selection, select, target, transform, copy, save, clear, paste, clipboard, importCell,
    primary: color, secondary, setColor, background, swap, tolerance, setTolerance, vertical, setVertical, fade,
    smooth, setSmooth, fill, lasso, getSurface, draw, changeBrush, pencil, setPencil, pick, selected, merge,
    width, height, full, format: row.format }
}

export type Artwork = ReturnType<typeof useArtwork>
