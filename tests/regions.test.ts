import assert from 'node:assert/strict'
import test from 'node:test'
import type { G16Image, Pixels } from '../src/utx/index.ts'
import { assertRect, crop, fillRegion, gradient, polygonMask, transform } from '../src/graphics/index.ts'

const rect = { x: 1, y: 1, width: 3, height: 2 }
const heights: G16Image = {
  format: 'G16', width: 3, height: 2, values: Uint16Array.of(1, 2, 3, 4, 5, 6),
}
const image: Pixels = {
  width: 2, height: 2,
  rgba: Uint8Array.of(100, 1, 2, 255, 0, 60, 90, 0, 10, 20, 30, 128, 40, 50, 60, 0),
}

test('a mask gap is a real flood barrier even at the highest tolerance', () => {
  const bounds = { x: 0, y: 0, width: 3, height: 2 }
  const mask = Uint8Array.of(255,0,255,255,0,255)
  assert.deepEqual(fillRegion(heights, bounds, 0, 0, 255, mask), Uint8Array.of(255,0,0,255,0,0))
  assert.throws(() => fillRegion(heights, bounds, 1, 0, 255, mask))
})

test('rectangles require integral nonempty bounds inside a valid surface', () => {
  assertRect(rect, 4, 3)
  assertRect({ x: 0, y: 0, width: 4096, height: 4096 }, 4096, 4096)
  for (const change of [{ x: -1 }, { y: 0.1 }, { width: 0 }, { height: NaN }, { x: 2 }, { height: 3 }]) {
    assert.throws(() => assertRect({ ...rect, ...change }, 4, 3))
  }
  for (const side of [3.1, Infinity, NaN, 4097]) assert.throws(() => assertRect(rect, 4, side))
})

test('crop copies rows and preserves hidden RGB and the low byte of G16', () => {
  const cut = crop(image, { x: 1, y: 0, width: 1, height: 2 })
  assert.ok('rgba' in cut)
  assert.deepEqual([...cut.rgba], [0, 60, 90, 0, 40, 50, 60, 0])
  cut.rgba.fill(0)
  assert.equal(image.rgba[5], 60)
  assert.deepEqual(crop(heights, { x: 1, y: 0, width: 2, height: 2 }), {
    format: 'G16', width: 2, height: 2, values: Uint16Array.of(2, 3, 5, 6),
  })
})

test('quarter turns are exact, clockwise, and follow source-space flips', () => {
  for (const smooth of [true, false]) {
    for (const [angle, flipX, flipY, expected] of [
      [90, false, false, [4, 1, 5, 2, 6, 3]],
      [-90, false, false, [3, 6, 2, 5, 1, 4]],
      [450, true, false, [6, 3, 5, 2, 4, 1]],
      [90, false, true, [1, 4, 2, 5, 3, 6]],
    ] as const) {
      assert.deepEqual(transform(heights, 2, 3, angle, flipX, flipY, smooth), {
        format: 'G16', width: 2, height: 3, values: Uint16Array.from(expected),
      })
    }
    const flipped = transform(image, 2, 2, 180, false, false, smooth)
    assert.ok('rgba' in flipped)
    assert.deepEqual([...flipped.rgba], [40, 50, 60, 0, 10, 20, 30, 128, 0, 60, 90, 0, 100, 1, 2, 255])
  }
})

test('free rotation fits the rotated bounds, leaving the corners empty', () => {
  const rotated = transform({ ...heights, height: 3, values: Uint16Array.of(1,2,3,4,5,6,7,8,9) },
    3, 3, 45, false, false, false)
  assert.ok('values' in rotated)
  assert.deepEqual([...rotated.values], [0, 1, 0, 7, 5, 3, 0, 9, 0])
})

test('nearest keeps texels; bilinear uses premultiplied alpha and full 16-bit samples', () => {
  const pair = { width: 2, height: 1, rgba: image.rgba.subarray(0, 8) }
  const nearest = transform(pair, 4, 1, 0, false, false, false)
  assert.ok('rgba' in nearest)
  assert.deepEqual([...nearest.rgba], [100, 1, 2, 255, 100, 1, 2, 255, 0, 60, 90, 0, 0, 60, 90, 0])
  const smooth = transform(pair, 3, 1, 0, false, false, true)
  assert.ok('rgba' in smooth)
  assert.deepEqual([...smooth.rgba], [100, 1, 2, 255, 100, 1, 2, 128, 0, 60, 90, 0])
  const average = transform(image, 1, 1, 0, false, false, true)
  assert.ok('rgba' in average)
  assert.deepEqual([...average.rgba], [70, 7, 11, 96])
  const g16 = transform({ ...heights, width: 2, values: Uint16Array.of(65530,65532,65533,65535) },
    1, 1, 0, false, false, true)
  assert.ok('values' in g16)
  assert.equal(g16.values[0], 65533)
})

test('fill uses absolute seeds, clips connectivity to the rect and does not cross diagonals or rows', () => {
  const map = { ...heights, width: 5, height: 3, values: Uint16Array.of(
    1, 1, 1, 1, 1,
    1, 1, 1, 9, 1,
    1, 9, 9, 1, 1,
  ) }
  assert.deepEqual([...fillRegion(map, rect, 2, 1, 0)], [255, 255, 0, 0, 0, 0])
  assert.deepEqual([...fillRegion(map, rect, 3, 2, 0)], [0, 0, 0, 0, 0, 255])
  assert.deepEqual([...fillRegion(map, rect, 3, 1, 0)], [0, 0, 255, 0, 0, 0])
})

test('fill compares each RGBA channel to the seed; G16 tolerance scales without truncating values', () => {
  const area = { x: 0, y: 0, width: 4, height: 1 }
  const line = { width: 4, height: 1, rgba: Uint8Array.of(1,2,3,255, 1,2,4,255, 1,2,5,255, 1,2,5,252) }
  assert.deepEqual([...fillRegion(line, area, 0, 0, 1)], [255, 255, 0, 0])
  assert.deepEqual([...fillRegion(line, area, 0, 0, 2)], [255, 255, 255, 0])
  const column = { ...heights, width: 1, height: 4, values: Uint16Array.of(0, 1, 257, 258) }
  const col = { ...area, width: 1, height: 4 }
  assert.deepEqual([...fillRegion(column, col, 0, 0, 0)], [255, 0, 0, 0])
  assert.deepEqual([...fillRegion(column, col, 0, 0, 1)], [255, 255, 255, 0])
  assert.deepEqual([...fillRegion(column, col, 0, 0, 255)], [255, 255, 255, 255])
})

test('fill does not depend on recursion depth', () => {
  const width = 512, height = 512
  const map = { ...heights, width, height, values: new Uint16Array(width * height) }
  const mask = fillRegion(map, { x: 0, y: 0, width, height }, 145, 148, 0)
  assert.equal(mask.length, width * height)
  assert.ok(mask.every(byte => byte === 255))
})

test('lasso uses absolute edges, implicit closure, pixel centres and rect clipping', () => {
  assert.deepEqual([...polygonMask(rect, [[0, 0], [5, 0], [5, 2], [2, 2], [2, 4], [0, 4]])],
    [255, 255, 255, 255, 0, 0])
  assert.deepEqual([...polygonMask(rect, [[1.6, 1], [4, 1], [4, 3], [1.6, 3]])],
    [0, 255, 255, 0, 255, 255])
})

test('gradients include both opaque endpoints, rounding and single-pixel axes', () => {
  const row = [0, 16, 255, 255, 128, 8, 128, 255, 255, 0, 0, 255]
  assert.deepEqual([...gradient(rect, '#0010ff', '#FF0000', false).rgba], [...row, ...row])
  assert.deepEqual([...gradient({ ...rect, width: 1 }, '#000000', '#ffffff', true).rgba],
    [0, 0, 0, 255, 255, 255, 255, 255])
  assert.deepEqual([...gradient({ ...rect, width: 1 }, '#010203', '#ffffff', false).rgba],
    [1, 2, 3, 255, 1, 2, 3, 255])
})

test('invalid input fails before processing malformed buffers or allocating unbounded outputs', () => {
  const area = { x: 0, y: 0, width: 2, height: 2 }
  assert.throws(() => crop({ ...image, rgba: new Uint8Array(1) }, area))
  assert.throws(() => transform({ ...heights, values: new Uint16Array(1) }, 2, 2, 0, false, false, true))
  assert.throws(() => transform(image, 4097, 1, 0, false, false, false))
  assert.throws(() => transform(image, 1, 1, NaN, false, false, false))
  for (const n of [-1, 256, NaN]) assert.throws(() => fillRegion(image, area, 1, 1, n))
  for (const x of [0, 1.1, 3]) assert.throws(() => fillRegion(heights, { ...area, x: 1 }, x, 0, 0))
  assert.throws(() => polygonMask(rect, [[1, 2], [2, NaN], [4, 3]]))
  assert.throws(() => gradient(rect, '#ff0', '#000000', true))
  assert.throws(() => gradient({ ...rect, width: 1e9 }, '#ffff00', '#000000', false))
})
