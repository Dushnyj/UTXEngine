import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boxFromPixels, brushCentre, moveBox, place, zoomAt } from '../web/editor/viewport.ts'

const view = { width: 400, height: 300 }
const image = { width: 80, height: 64 }
const fit = { zoom: 0, dx: 0, dy: 0 }

test('zoom keeps the texel under the mouse fixed on both sides of fit', () => {
  const normal = place(fit, view, image)
  assert.deepEqual(normal, { scale: 4, x: 40, y: 22, width: 320, height: 256 })
  // Texel (20, 12) was 80 px from the left and 48 px from the top.
  const zoomed = zoomAt(fit, view, image, [120, 70], 1)
  assert.deepEqual(place(zoomed, view, image), { scale: 6, x: 0, y: -2, width: 480, height: 384 })
  const back = zoomAt(zoomed, view, image, [120, 70], -1)
  assert.deepEqual(place(back, view, image), normal)
  assert.deepEqual(place(zoomAt(back, view, image, [120, 70], -1), view, image),
    { scale: 3, x: 60, y: 34, width: 240, height: 192 })
})

test('panning cannot lose a texture and tiny mip levels remain visible', () => {
  const moved = place({ zoom: 2, dx: -900, dy: 500 }, view, image)
  assert.ok(moved.x < 0 && moved.x + moved.width > 0)
  assert.ok(moved.y > 0 && moved.y < view.height)
  const tiny = place({ zoom: .0625, dx: 0, dy: 0 }, view, { width: 1, height: 1 })
  assert.equal(tiny.width, 1)
  assert.equal(tiny.height, 1)
})

test('a marquee includes both endpoints and a simple click selects one pixel', () => {
  assert.deepEqual(boxFromPixels([7, 4], [1, 2]), { x: 1, y: 2, width: 7, height: 3 })
  assert.deepEqual(boxFromPixels([79, 63], [79, 63]), { x: 79, y: 63, width: 1, height: 1 })
})

test('outline follows the brush lattice, including the last texel at 100%', () => {
  assert.deepEqual(brushCentre([26, 24], image, 3), [20.5, 15.5])
  assert.deepEqual(brushCentre([26, 24], image, 4), [21, 16])
  assert.deepEqual(brushCentre([100, 100], image, 1), [79.5, 63.5])
})

test('moving preserves size, handles anchor opposite edges and cannot invert a region', () => {
  const rect = { x: 12, y: 6, width: 20, height: 8 }
  assert.deepEqual(moveBox(rect, 'move', -31, 120, image), { x: 0, y: 56, width: 20, height: 8 })
  assert.deepEqual(moveBox(rect, 'nw', -2, 1, image), { x: 10, y: 7, width: 22, height: 7 })
  assert.deepEqual(moveBox(rect, 'e', 7, -3, image), { ...rect, width: 27 })
  assert.deepEqual(moveBox(rect, 'se', 100, -20, image), { ...rect, width: 68, height: 1 })
  assert.deepEqual(moveBox(rect, 'nw', 50, 50, image), { x: 31, y: 13, width: 1, height: 1 })
})
