import type { Pixels } from '../utx/index.ts'
import { projectRaster, startStroke, type RasterState } from './compose.ts'
import type { Raster, Stroke } from './model.ts'

export interface Region { left: number; top: number; right: number; bottom: number }

/** Project only newly covered runs. RGBA is already displayable; G16 keeps
 * its native samples for blending and updates the display bytes separately. */
export function liveStroke(layer: Stroke, pixels: Pixels, heights?: Uint16Array,
  active?: { state: RasterState; layer: Raster }) {
  const { width, height, rgba } = pixels
  const target = heights ? { format: 'G16' as const, width, height, values: heights } : pixels
  let dirty: Region | undefined
  const project = active && projectRaster(target, active.state, active.layer)
  const add = startStroke(active?.state.ink ?? target, layer, (y, left, right) => {
    project?.(y, left, right)
    if (heights) {
      const end = y * width + right
      for (let i = y * width + left; i < end; i++) {
        const at = i * 4
        rgba[at] = rgba[at + 1] = rgba[at + 2] = Math.round(heights[i]! / 257)
      }
    }
    if (!dirty) dirty = { left, right, top: y, bottom: y + 1 }
    else {
      dirty.left = Math.min(dirty.left, left)
      dirty.right = Math.max(dirty.right, right)
      dirty.top = Math.min(dirty.top, y)
      dirty.bottom = Math.max(dirty.bottom, y + 1)
    }
  })
  let consumed = 0
  return () => {
    while (consumed < layer.points.length) add(layer.points[consumed++]!)
    const region = dirty
    dirty = undefined
    return region
  }
}
