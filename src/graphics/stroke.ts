import type { Point } from './model.ts'

export type Span = (y: number, left: number, right: number) => void // half-open, in pixels

// Intersect a round-capped segment with each covered scanline. Each boundary
// is an arc, the common tangent, then the opposite arc. No diagonal bounding-box
// walk and no gaps between sparse pen events, even with a 1px brush.
function segment(x0: number, y0: number, x1: number, y1: number, r: number, height: number, span: Span) {
  if (y0 > y1) { [x0, x1] = [x1, x0]; [y0, y1] = [y1, y0] }
  const dx = x1 - x0, dy = y1 - y0
  const length = Math.hypot(dx, dy)
  const tangent = length ? r * dx / length : 0
  const arc = (delta: number) => Math.sqrt(Math.max(0, r * r - delta * delta))
  const bottom = Math.min(height - 1, Math.floor(y1 + r))
  for (let y = Math.max(0, Math.ceil(y0 - r)); y <= bottom; y++) {
    const a = y - y0, b = y - y1
    let left: number, right: number
    if (!dy) {
      const extent = arc(a)
      left = Math.min(x0, x1) - extent
      right = Math.max(x0, x1) + extent
    } else {
      left = a < tangent ? x0 - arc(a) : b > tangent ? x1 - arc(b) : x0 + (a * dx - r * length) / dy
      right = a < -tangent ? x0 + arc(a) : b > -tangent ? x1 + arc(b) : x0 + (a * dx + r * length) / dy
    }
    span(y, Math.ceil(left), Math.floor(right) + 1)
  }
}

// Each row stores a sorted union of disjoint [left, right) runs. Emit only
// the gaps. A translucent stroke must not darken itself when the pen doubles
// back. This also avoids a full-size mask allocation or a canvas scan per dot.
export function strokePath(width: number, height: number, size: number, paint: Span) {
  const rows = new Map<number, number[]>()
  function cover(y: number, left: number, right: number) {
    left = Math.max(0, left)
    right = Math.min(width, right)
    if (left >= right) return
    const runs = rows.get(y)
    if (!runs) {
      rows.set(y, [left, right])
      paint(y, left, right)
      return
    }
    let from = 0
    while (from < runs.length && runs[from + 1]! < left) from += 2
    if (from < runs.length && runs[from]! <= left && right <= runs[from + 1]!) return
    let at = from, cursor = left
    while (at < runs.length && runs[at]! <= right) {
      const start = runs[at]!, end = runs[at + 1]!
      if (cursor < start) paint(y, cursor, start)
      cursor = end
      at += 2
    }
    if (cursor < right) paint(y, cursor, right)
    if (from < at) {
      left = Math.min(left, runs[from]!)
      right = Math.max(right, runs[at - 1]!)
    }
    if (at === from + 2) {
      runs[from] = left
      runs[from + 1] = right
    } else runs.splice(from, at - from, left, right)
  }

  // Snap odd diameters to texel centres and even ones between them.
  const coord = (percent: number, side: number) =>
    Math.min(side - 1, Math.floor(percent * side / 100)) + (size % 2 ? 0 : 0.5)
  let prevX: number | undefined, prevY: number | undefined
  return ([px, py]: Point) => {
    const x = coord(px, width), y = coord(py, height)
    if (x === prevX && y === prevY) return
    segment(prevX ?? x, prevY ?? y, x, y, size / 2, height, cover)
    prevX = x
    prevY = y
  }
}
