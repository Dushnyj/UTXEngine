import type { BlockMap } from '../../src/utx/index.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { describe, type Texture } from '../workspace.ts'
import type { Edits } from '../transfer/edits.ts'
import type { Drawing, Plane, Result } from '../transfer/protocol.ts'
import {
  beginRaster, cloneSurface, liveStroke, paintTarget, type Layer, type Raster, type Stroke, type Surface,
  type Template,
} from '../../src/graphics/index.ts'

type Preview = { row: Texture; template: Template; plane: Plane; end: number; error?: string; blocks?: BlockMap }
export interface Pen {
  draw(): void
  finish(next?: Template): void
}

function surface(canvas: HTMLCanvasElement, { pixels, heights, raster }: Extract<Result, { kind: 'canvas' }>) {
  // The pen writes small regions; only the eyedropper reads the canvas.
  const ctx = canvas.getContext('2d', { willReadFrequently: false })
  if (!ctx) throw new Error('Не удалось создать холст.')
  const { width, height, rgba } = pixels
  const data = new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.length)
  const image = new ImageData(data, width, height)
  const native: Surface = heights ? { format: 'G16', width, height, values: heights } : pixels
  return {
    native,
    show() { ctx.putImageData(image, 0, 0) },
    pen(layer: Stroke, target: Raster, existing: boolean) {
      if (!existing) raster = beginRaster(cloneSurface(native), target)
      if (!raster) throw new Error('Нет поверхности активного слоя.')
      const advance = liveStroke(layer, pixels, heights, { state: raster, layer: target })
      return () => {
        const dirty = advance()
        if (!dirty) return
        const { left, top, right, bottom } = dirty
        ctx.putImageData(image, 0, 0, left, top, right - left, bottom - top)
      }
    },
  }
}

type Frame = { row: Texture; template: Template; end: number; view: ReturnType<typeof surface> }

// Keep one editable surface in straight alpha. Never sample the premultiplied
// canvas to reconstruct it, and never paint into a base or encoded preview.
export function useCanvas(edits: Edits, row: Texture, spec: Drawing, plane: Plane, focus: number | null = null) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [last, setLast] = useState<Preview>()
  const [revision, refresh] = useState(0)
  const cache = useRef<Frame | null>(null)
  const visible = useRef<Frame | null>(null)
  const running = useRef(false)
  const pending = useRef<(() => void) | null>(null)
  const { template } = spec
  const end = plane === 'layers' && focus !== null && focus < template.layers.length - 1 ? focus : -1

  useLayoutEffect(() => {
    const saved = cache.current
    if (saved && saved.row === row && saved.template === template && saved.end === end) {
      if (plane === 'layers') {
        if (visible.current !== saved) {
          saved.view.show()
          visible.current = saved
          setLast({ row, template, plane, end })
        }
        return
      }
    } else cache.current = null
    visible.current = null
    let stale = false
    const render = async () => {
      running.current = true
      try {
        const request = end < 0 ? spec : { ...spec, template: { ...template, layers: template.layers.slice(0, end + 1) } }
        const result = await edits.canvas(row, request, plane)
        if (stale || !ref.current) return
        const view = surface(ref.current, result)
        view.show()
        if (plane === 'layers') cache.current = visible.current = { row, template, view, end }
        setLast({ row, template, plane, end, ...(result.blocks && { blocks: result.blocks }) })
      } catch (e) {
        if (!stale) setLast({ row, template, plane, end, error: describe(e) })
      } finally {
        running.current = false
        const next = pending.current
        pending.current = null
        next?.()
      }
    }
    // Property changes can still need a full worker render. Queue only the latest.
    const frame = requestAnimationFrame(() => { if (running.current) pending.current = render; else void render() })
    return () => { stale = true; pending.current = null; cancelAnimationFrame(frame) }
  }, [edits, row, spec, plane, revision, end])

  function getSurface() {
    const frame = cache.current
    return frame?.row === row && frame.template === template && frame.end === -1 ? frame.view.native : undefined
  }

  function pen(layer: Stroke, active: Layer | undefined, top: boolean): Pen | undefined {
    const frame = visible.current
    if (!frame || frame.row !== row || frame.template !== template) return
    if (active?.locked || (active?.kind === 'raster' && (!active.visible || !active.opacity || (!top && end < 0)))) return
    const target = paintTarget(active, layer)
    const draw = frame.view.pen(layer, target, target === active)
    return {
      draw,
      finish(next?: Template) {
        if (cache.current !== frame) return
        if (next) {
          // The surface already contains the committed layer. No round trip
          // on pointerup, even when the previous layers are expensive to replay.
          frame.template = next
          setLast({ row, template: next, plane: 'layers', end })
        } else {
          // Cancellation discards the speculative surface, never the history.
          cache.current = visible.current = null
          setLast(undefined)
          refresh(n => n + 1)
        }
      },
    }
  }

  const latest = last?.row === row && last.template === template && last.plane === plane && last.end === end ? last : null
  return { ref, pen, getSurface, blocks: latest?.blocks,
    status: !latest ? 'busy' : latest.error ? 'error' : 'ready', error: latest?.error }
}
