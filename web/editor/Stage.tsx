import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { ChevronLeft, ChevronRight, Grid2X2, Maximize, Minus, PictureInPicture2, Pipette, Plus, Contrast } from 'lucide-react'
import { useBounds } from '../gallery.tsx'
import { dimensions, number, type Texture } from '../workspace.ts'
import type { Edits } from '../transfer/edits.ts'
import type { Drawing, Plane } from '../transfer/protocol.ts'
import { clamp, type BrushSettings } from './controls.tsx'
import { defaults, type Point, type Rect, type Stroke, type Surface } from '../../src/graphics/index.ts'
import type { Stack } from './useLayers.ts'
import { useCanvas, type Pen } from './useCanvas.ts'
import { boxFromPixels, brushCentre, centered, handles, moveBox, place, zoomAt, type Handle } from './viewport.ts'

type Position = { clientX: number; clientY: number }
type Gesture = { pointer: number } & (
  | { kind: 'stroke'; layer: Stroke; pen: Pen | undefined; straight: boolean }
  | { kind: 'pan' | 'box' | 'lasso' | 'layer'; move: (e: PointerEvent) => void; done?: () => void }
)

const planes: [Plane, string][] = [['base', 'Основа'], ['layers', 'Слои'], ['encoded', 'В UTX']]
const pct = (n: number) => Math.round(n * 1000) / 1000
function point(e: Position, rect: DOMRect): Point {
  return [pct(clamp((e.clientX - rect.x) * 100 / rect.width, 0, 100)),
    pct(clamp((e.clientY - rect.y) * 100 / rect.height, 0, 100))]
}

// The overlay is independent of the working canvas. A resize preview only changes
// CSS dimensions; uploading the mask again on each pointermove would be expensive.
function Mask({ mask, width, height }: { mask: Uint8Array; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    const stripe = ctx.createImageData(width, Math.min(64, height))
    for (let y = 0; y < height; y += stripe.height) {
      for (let i = 0; i < stripe.width * stripe.height; i++) {
        const p = i + y * width
        if (!mask[p]) { stripe.data[i * 4 + 3] = 0; continue }
        const edge = p % width === 0 || p % width === width - 1 ||
          !mask[p - 1] || !mask[p + 1] || !mask[p - width] || !mask[p + width]
        stripe.data[i * 4] = 135
        stripe.data[i * 4 + 1] = 219
        stripe.data[i * 4 + 2] = 255
        stripe.data[i * 4 + 3] = edge ? 128 : 30
      }
      ctx.putImageData(stripe, 0, y)
    }
  }, [mask, width, height])
  return <canvas ref={ref} width={width} height={height}/>
}

function Ghost({ source, rect, mask }: { source: HTMLCanvasElement; rect: Rect; mask: Uint8Array | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    const { width, height, x, y } = rect
    ctx.drawImage(source, x, y, width, height, 0, 0, width, height)
    if (!mask) return
    const image = ctx.getImageData(0, 0, width, height)
    for (let i = 0; i < mask.length; i++) if (!mask[i]) image.data[i*4+3] = 0
    ctx.putImageData(image, 0, 0)
  }, [source, rect, mask])
  return <canvas className="art-ghost" ref={ref} width={rect.width} height={rect.height}/>
}

interface Props {
  edits: Edits; row: Texture; spec: Drawing; stack: Stack
  brush: BrushSettings | null; setBrush: (settings: BrushSettings | null) => void
  index: number; count: number; navigate: (i: number) => void
  selection: Rect | null; mask: Uint8Array | null; select: (rect: Rect | null) => void
  selecting: boolean; onTransform: (to: Rect) => void
  filling: boolean; onFill: (x: number, y: number) => void
  lasso: boolean; onLasso: (points: Point[]) => void
  getSurface: RefObject<(() => Surface | undefined) | null>
}

export function Stage({ edits, row, spec, stack, brush, setBrush, index, count, navigate,
  selection, mask, select, selecting, onTransform, filling, onFill, lasso, onLasso, getSurface }: Props) {
  const [viewport, size] = useBounds<HTMLDivElement>()
  const [plane, setPlane] = useState<Plane>('layers')
  const [view, setView] = useState(centered)
  const [grid, setGrid] = useState(false)
  const [showBlocks, setShowBlocks] = useState(false)
  const [background, setBackground] = useState(0)
  const [dropper, setDropper] = useState(false)
  const [actual, setActual] = useState(true)
  const [alt, setAlt] = useState(false)
  const [space, setSpace] = useState(false)
  const [panning, setPanning] = useState(false)
  const [draft, setDraft] = useState<{ rect: Rect; creating: boolean } | null>(null)
  const active = stack.active
  const editing = brush && active?.kind === 'raster' ? stack.index : null
  const { ref, pen, status, error, blocks, getSurface: read } = useCanvas(edits, row, spec, plane, editing)
  const image = row.item.levels[spec.level]!
  const { width, height } = image
  const paper = place(view, size, image)
  const { scale } = paper
  const small = width <= 128 && height <= 128
  const movable = active && 'x' in active && active.visible && !active.locked
  const canSample = brush ? !brush.erase : active && !active.locked && 'color' in active && !(active.kind === 'stroke' && active.erase)
  const taking = canSample && (dropper || alt)
  const canPaint = brush && !active?.locked && (!stack.full || active?.kind === 'raster')
  const transformable = selecting && !lasso && !taking && !active?.locked && !space && !panning
  const box = draft?.rect ?? selection
  const gesture = useRef<Gesture | null>(null)
  const last = useRef<Point | null>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const outline = useRef<HTMLDivElement>(null)
  const trace = useRef<SVGPolylineElement>(null)
  const mouse = useRef<Position | null>(null)
  const diameter = Math.max(1, Math.round((brush?.size ?? 0) * Math.min(width, height) / 100))

  function syncPreview() {
    const ctx = preview.current?.getContext('2d')
    if (ctx && ref.current) {
      ctx.globalCompositeOperation = 'copy'
      ctx.drawImage(ref.current, 0, 0)
    }
  }
  function draw(live: Pen | undefined) {
    if (!live) return
    live.draw()
    syncPreview()
  }
  function startPen(layer: Stroke) {
    return pen(layer, stack.active, stack.index === stack.layers.length - 1)
  }
  function clear() {
    const current = gesture.current
    gesture.current = null
    if (current?.kind === 'pan') setPanning(false)
    if (current?.kind === 'box') setDraft(null)
    trace.current?.removeAttribute('points')
    return current
  }
  function cancel() {
    const current = clear()
    if (current?.kind === 'stroke') current.pen?.finish()
  }

  useLayoutEffect(() => {
    getSurface.current = read
    return () => { getSurface.current = null }
  }, [getSurface, read])
  useLayoutEffect(() => {
    last.current = null
    setView(centered)
    setDropper(false)
  }, [row.id, spec.level])
  useLayoutEffect(() => {
    if (selecting || filling || lasso) setPlane('layers')
  }, [selecting, filling, lasso])
  useLayoutEffect(() => setDropper(false), [stack.index, selecting, filling, lasso, brush?.erase])
  useLayoutEffect(() => cancel, [row.id, spec.level, stack.index, brush, selecting, filling, lasso])
  useLayoutEffect(() => {
    // Layer dragging changes spec on each move; only speculative pixels need rollback.
    if (gesture.current?.kind === 'stroke') cancel()
  }, [spec, selection, mask])
  useLayoutEffect(() => {
    if (status === 'ready') syncPreview()
  }, [row, spec, plane, editing, status, actual])
  useLayoutEffect(() => {
    const current = gesture.current
    if (plane === 'layers' && status === 'ready' && current?.kind === 'stroke' && !current.straight && !current.pen) {
      // Pointerdown may have arrived while loading the base or comparing previews.
      current.pen = startPen(current.layer)
      draw(current.pen)
    }
  })

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (viewport.current?.closest('[inert]')) return
      if (e.key === 'Escape' && (gesture.current || selection || dropper)) {
        e.preventDefault()
        cancel()
        setDropper(false)
        if (selection) select(null)
        return
      }
      if (gesture.current?.kind === 'stroke' && (e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault()
        cancel()
        return
      }
      if (e.target instanceof HTMLElement && e.target.matches('input, textarea, select, [contenteditable=true]')) return
      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey) {
        if (e.target instanceof HTMLButtonElement && !viewport.current?.matches(':hover')) return
        e.preventDefault()
        setSpace(true)
      }
      if (e.key === 'Alt' && !e.ctrlKey && canSample) {
        if (viewport.current?.matches(':hover')) e.preventDefault()
        setAlt(true)
      }
    }
    function release(e: KeyboardEvent) {
      if (e.code === 'Space') setSpace(false)
      if (e.key === 'Alt') setAlt(false)
    }
    function blur() { cancel(); setSpace(false); setAlt(false) }
    window.addEventListener('keydown', key, true)
    window.addEventListener('keyup', release, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('keyup', release, true)
      window.removeEventListener('blur', blur)
    }
  }, [selection, select, dropper, canSample])

  function magnify(dir: number, anchor: Point = [size.width / 2, size.height / 2]) {
    setView(old => zoomAt(old, size, image, anchor, dir))
  }
  useEffect(() => {
    const el = viewport.current!
    function wheel(e: WheelEvent) {
      if (!e.deltaY || e.target instanceof Element && e.target.closest('.art-preview-error')) return
      e.preventDefault()
      if (gesture.current) return
      const rect = el.getBoundingClientRect()
      magnify(-e.deltaY, [e.clientX - rect.x, e.clientY - rect.y])
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [size, image])

  const centre = (p: Point) => brushCentre(p, image, diameter)
  function cursorAt(e: Position | null, rect?: DOMRect) {
    const ring = outline.current
    if (!ring) return
    if (!e || !rect || e.clientX < rect.left || e.clientY < rect.top || e.clientX >= rect.right || e.clientY >= rect.bottom) {
      ring.hidden = true
      return
    }
    const [x, y] = centre(point(e, rect))
    ring.hidden = false
    ring.style.left = x * 100 / width + '%'
    ring.style.top = y * 100 / height + '%'
  }
  useLayoutEffect(() => {
    if (outline.current) cursorAt(mouse.current, ref.current?.getBoundingClientRect())
  }, [paper.x, paper.y, scale, diameter, canPaint, taking, space, panning, lasso, selecting, filling])

  function begin(e: PointerEvent<HTMLElement>, handle?: Handle) {
    e.stopPropagation()
    if (!e.isPrimary || (e.button !== 0 && e.button !== 1) || gesture.current) return
    const canvas = ref.current!
    const pointer = e.pointerId
    const startX = e.clientX, startY = e.clientY
    if (e.button === 1 || space || (e.pointerType === 'touch' && !handle &&
      (e.target !== canvas || !(taking || selecting || lasso || filling || brush || movable)))) {
      e.preventDefault()
      viewport.current!.setPointerCapture(pointer)
      const dx = paper.x - (size.width - paper.width) / 2, dy = paper.y - (size.height - paper.height) / 2
      setPanning(true)
      gesture.current = { kind: 'pan', pointer, move: ev => setView({ zoom: view.zoom,
        dx: dx + ev.clientX - startX, dy: dy + ev.clientY - startY }) }
      return
    }
    if (!handle && e.target !== canvas) return
    const rect = canvas.getBoundingClientRect()
    cursorAt(e, rect)
    const absolute = (ev: Position): Point => [clamp((ev.clientX - rect.x) * width / rect.width, 0, width),
      clamp((ev.clientY - rect.y) * height / rect.height, 0, height)]
    const pixel = (ev: Position): Point => {
      const [x, y] = absolute(ev)
      return [Math.min(width - 1, Math.floor(x)), Math.min(height - 1, Math.floor(y))]
    }
    const origin = pixel(e)
    if (taking || e.altKey) {
      if (status !== 'ready' || !canSample) return
      const data = canvas.getContext('2d')!.getImageData(...origin, 1, 1).data
      const color = '#' + Array.from(data.subarray(0, 3), n => n.toString(16).padStart(2, '0')).join('')
      if (brush) setBrush({ ...brush, color })
      else if (active && 'color' in active) stack.update({ ...active, color })
      setDropper(false)
      return
    }
    if (lasso) {
      viewport.current!.setPointerCapture(pointer)
      const points: Point[] = [absolute(e)]
      let path = points[0]!.join(',')
      gesture.current = { kind: 'lasso', pointer, move: ev => {
        const p = absolute(ev), prev = points.at(-1)!
        if (p[0] === prev[0] && p[1] === prev[1]) return
        points.push(p)
        path += ' ' + p.join(',')
        trace.current?.setAttribute('points', path + ' ' + points[0]!.join(','))
      }, done: () => { if (points.length >= 3) onLasso(points) } }
      return
    }
    if (selecting) {
      const from = handle && selection
      if (from && active?.locked) return
      viewport.current!.setPointerCapture(pointer)
      if (plane !== 'layers') setPlane('layers')
      let target = from || boxFromPixels(origin, origin)
      const move = (ev: PointerEvent) => {
        target = from && handle ? moveBox(from, handle, Math.round((ev.clientX - startX) * width / rect.width),
          Math.round((ev.clientY - startY) * height / rect.height), image) : boxFromPixels(origin, pixel(ev))
        setDraft({ rect: target, creating: !from })
      }
      move(e)
      gesture.current = { kind: 'box', pointer, move, done: () => {
        if (!from) select(target)
        else if (from.x !== target.x || from.y !== target.y || from.width !== target.width || from.height !== target.height) {
          onTransform(target)
        }
      } }
      return
    }
    if (active?.locked) return
    if (filling) {
      if (plane !== 'layers') setPlane('layers')
      onFill(...origin)
      return
    }
    if (brush ? !canPaint : !movable) return
    canvas.setPointerCapture(pointer)
    if (plane !== 'layers') setPlane('layers')
    const start = point(e, rect)
    if (brush) {
      const straight = e.shiftKey
      const layer: Stroke = { kind: 'stroke', ...defaults, ...brush, points: straight ? [last.current ?? start, start] : [start] }
      if (selection) {
        layer.clip = selection
        if (mask) layer.mask = mask
      }
      const live = straight ? undefined : startPen(layer)
      gesture.current = { kind: 'stroke', pointer, layer, pen: live, straight }
      if (straight) trace.current?.setAttribute('points', layer.points.map(centre).join(' '))
      draw(live)
    } else if (movable) {
      const key = 'pointer:' + e.timeStamp
      const [x0, y0] = start
      let prevX = x0, prevY = y0
      gesture.current = { kind: 'layer', pointer, move: ev => {
        const [x, y] = point(ev, rect)
        if (x === prevX && y === prevY) return
        prevX = x; prevY = y
        stack.update({ ...active,
          x: pct(clamp(active.x + x - x0, -100, 200)), y: pct(clamp(active.y + y - y0, -100, 200)) }, key)
      } }
    }
  }

  function advance(e: PointerEvent) {
    if (!e.isPrimary) return
    const current = gesture.current
    if (current && current.pointer !== e.pointerId) return
    mouse.current = { clientX: e.clientX, clientY: e.clientY }
    const mini = preview.current
    if (mini && status === 'ready') {
      const area = mini.getBoundingClientRect()
      mini.parentElement!.style.opacity = e.clientX > area.left - 16 && e.clientY > area.top - 36 ? '0' : ''
    }
    if (current && current.kind !== 'stroke') { current.move(e); return }
    if (!outline.current && !current) return
    const rect = ref.current!.getBoundingClientRect()
    cursorAt(e, rect)
    if (!current) return
    const { points } = current.layer
    if (current.straight) {
      points[1] = point(e, rect)
      trace.current?.setAttribute('points', points.map(centre).join(' '))
      return
    }
    const before = points.length
    const append = (p: Point) => {
      const tail = points.at(-1)!
      // Keep at most one excess point, so commitStroke rejects the whole
      // gesture rather than silently saving a truncated path.
      if (points.length <= stack.remaining && (tail[0] !== p[0] || tail[1] !== p[1])) points.push(p)
    }
    for (const sample of e.nativeEvent.getCoalescedEvents?.() ?? []) append(point(sample, rect))
    append(point(e, rect))
    if (points.length !== before) draw(current.pen)
  }
  function end(e: PointerEvent) {
    if (gesture.current?.pointer !== e.pointerId) return
    advance(e)
    const current = clear()
    if (current?.kind !== 'stroke') { current?.done?.(); return }
    if (current.straight) {
      current.pen = startPen(current.layer)
      draw(current.pen)
    }
    const next = stack.commitStroke(current.layer)
    if (next) last.current = current.layer.points.at(-1)!
    current.pen?.finish(next)
  }
  function interrupt(e: PointerEvent) {
    if (gesture.current?.pointer === e.pointerId) cancel()
  }
  function leave() {
    mouse.current = null
    cursorAt(null)
    if (preview.current) preview.current.parentElement!.style.opacity = ''
  }
  const cursor = panning ? 'grabbing' : space ? 'grab' : taking || lasso || selecting ? 'crosshair' :
    (brush && !canPaint) || (filling && active?.locked) ? 'not-allowed' : filling || brush ? 'crosshair' : movable ? 'move' : 'default'
  return <section className="art-stage">
    <div className="stage-head">
      <div className="art-switch">{planes.map(([key, title]) =>
        <button key={key} aria-pressed={plane === key} onClick={() => setPlane(key)}>{title}</button>)}</div>
      <span className="grow"/>
      <button className="icon" title="Пипетка" disabled={!canSample} aria-pressed={!!taking} onClick={() => setDropper(!dropper)}><Pipette/></button>
      {small && <button className="icon" title="Предпросмотр 1:1" aria-pressed={actual} onClick={() => setActual(!actual)}><PictureInPicture2/></button>}
      <button className="icon" title="Пиксельная сетка от 500%" aria-pressed={grid} onClick={() => setGrid(!grid)}><Grid2X2/></button>
      <button className="icon" title="Сменить фон" onClick={() => setBackground((background + 1) % 3)}><Contrast/></button>
    </div>
    <div className="art-stage-wrap" ref={viewport} style={{ cursor: panning || space ? cursor : 'default' }}
      onPointerDown={e => begin(e)} onPointerMove={advance} onPointerUp={end} onPointerLeave={leave}
      onPointerCancel={interrupt} onLostPointerCapture={interrupt}>
      <div className="art-center" style={{ left: paper.x, top: paper.y, width: paper.width, height: paper.height }}>
        <div className={'art-paper bg-' + background}>
          <canvas ref={ref} key={row.id} width={width} height={height} aria-label="Холст" data-state={status}
            style={{ cursor, imageRendering: scale >= 1 ? 'pixelated' : 'auto' }}/>
          {grid && scale >= 5 && <div className="art-grid" style={{ backgroundSize: scale + 'px ' + scale + 'px' }}/>}
        </div>
        {blocks && showBlocks && <div className="art-blocks" aria-hidden="true"
          style={{ width: blocks.width * 4 / width * 100 + '%', height: blocks.height * 4 / height * 100 + '%' }}>
          <Mask {...blocks}/>
        </div>}
        {box && <div className={'art-selection' + (transformable ? ' editable' : '')} aria-hidden="true"
          onPointerDown={e => begin(e, 'move')}
          style={{ left: box.x / width * 100 + '%', top: box.y / height * 100 + '%',
            width: box.width / width * 100 + '%', height: box.height / height * 100 + '%' }}>
          {draft && !draft.creating && selection && ref.current && <Ghost source={ref.current} rect={selection} mask={mask}/>}
          {mask && selection && !draft?.creating && <Mask mask={mask} width={selection.width} height={selection.height}/>}
          {transformable && handles.map(handle => <i key={handle} data-handle={handle}
            onPointerDown={e => begin(e, handle)} style={{ cursor: handle + '-resize' }}/>)}
        </div>}
        <svg className="art-trace" aria-hidden="true" viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none">
          <polyline ref={trace} vectorEffect="non-scaling-stroke"/>
        </svg>
        {canPaint && !taking && !space && !panning && !selecting && !filling && !lasso &&
          <div className="art-ring" ref={outline} hidden aria-hidden="true"
            style={{ width: diameter / width * 100 + '%', height: diameter / height * 100 + '%' }}/>}
      </div>
      {actual && small && <div className={'art-actual bg-' + background} hidden={status !== 'ready'}>
        1:1<canvas ref={preview} width={width} height={height} aria-label="Предпросмотр 1:1"/>
      </div>}
      {draft && <div className="art-draft">{draft.rect.x}, {draft.rect.y} · {dimensions(draft.rect)}</div>}
      {error && <div className="art-preview-error" role="alert">{error}</div>}
    </div>
    <div className="art-view">
      <small>{dimensions({ width, height })} · {row.format} · MIP {spec.level}</small><span className="grow"/>
      {blocks && <button className="block-toggle" title="Показать изменённые блоки DXT текущего уровня"
        aria-pressed={showBlocks} onClick={() => setShowBlocks(!showBlocks)}>Блоки: {number.format(blocks.count)}</button>}
      <button className="icon" title="Уменьшить холст" onClick={() => magnify(-1)}><Minus/></button>
      <button title="Масштаб 1:1" onClick={() => setView({ ...centered, zoom: 1 })}>{Math.round(scale * 100)}%</button>
      <button className="icon" title="Увеличить холст" onClick={() => magnify(1)}><Plus/></button>
      <button className="icon" title="Вписать в окно" onClick={() => setView(centered)}><Maximize/></button>
    </div>
    <div className="art-path">
      <div><small title={row.file}>{row.file}</small><strong title={row.path}>{row.path}</strong></div>
      {count > 1 && <>
        <button className="icon" title="Предыдущая текстура" disabled={!index} onClick={() => navigate(index - 1)}><ChevronLeft/></button>
        <span>{number.format(index + 1)} / {number.format(count)}</span>
        <button className="icon" title="Следующая текстура" disabled={index === count - 1} onClick={() => navigate(index + 1)}><ChevronRight/></button>
      </>}
    </div>
  </section>
}
