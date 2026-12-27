import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { G16Image, Pixels } from '../src/utx/index.ts'
import { compose, defaults, liveStroke, startStroke, type Point, type Stroke } from '../src/graphics/index.ts'

const path: Point[] = [[0, 0], [100, 100], [100, 0], [0, 100], [40, 20], [40, 20], [100, 0], [0, 0]]
const width = 17, height = 11
const pixels = width * height
const brush: Stroke = { ...defaults, kind: 'stroke', color: '#67d8b2', opacity: 37, size: 12, erase: false, points: path }

test('only new regions are flushed; coalesced points form one continuous stroke', () => {
  const layer: Stroke = { ...brush, size: 1, points: [[0, 0]] }
  const target = { width, height, rgba: new Uint8Array(4 * pixels) }
  const advance = liveStroke(layer, target)
  assert.deepEqual(advance(), { left: 0, top: 0, right: 1, bottom: 1 })
  assert.equal(advance(), undefined)
  layer.points.push([100,0], [100,100])
  assert.deepEqual(advance(), { left: 1, top: 0, right: width, bottom: height })
  layer.points.push([100,0], [0,0])
  assert.equal(advance(), undefined, 'Retraced pixels must not trigger a new canvas write')
  layer.points.push([0,100])
  assert.deepEqual(advance(), { left: 0, top: 1, right: 1, bottom: height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const covered = !x || !y || x === width - 1
    assert.equal(target.rgba[4 * (width * y + x) + 3], covered ? 94 : 0)
  }
})

test('incremental spans paint only newly covered pixels, even after crossing and retracing', () => {
  for (const size of [1, 2, 5, 10, 11]) {
    const target = { width, height, rgba: new Uint8Array(4 * pixels).fill(255) }
    const seen = new Set<number>()
    const add = startStroke(target, { ...brush, size: 100 * size / height, erase: true }, (y, left, right) => {
      assert(y >= 0 && y < height && left >= 0 && left < right && right <= width)
      for (let x = left; x < right; x++) {
        const i = y * width + x
        assert(!seen.has(i), 'A semi-transparent stroke cannot blend a texel twice')
        assert.equal(target.rgba[4 * i + 3], 161)
        seen.add(i)
      }
    })
    for (const point of path) {
      add(point)
      const n = seen.size
      assert(n > 0)
      add(point)
      assert.equal(seen.size, n)
    }
    assert.equal(target.rgba.filter(v => v !== 255).length, seen.size)
    assert(seen.size >= width)
  }
})

test('each incremental prefix matches replay and preserves straight alpha and native G16 values', () => {
  const sources: (Pixels | G16Image)[] = [
    { width, height, rgba: Uint8Array.from({ length: 4 * pixels }, (_, i) => (i * 73 + 37) % 256) },
    { width, height, format: 'G16', values: Uint16Array.from({ length: pixels }, (_, i) => (i * 523 + 73) % 65536) },
  ]
  for (const base of sources) for (const erase of [false, true]) for (const blend of ['screen','multiply','normal'] as const) {
    const target = structuredClone(base)
    const layer: Stroke = { ...brush, erase, blend, points: [] }
    const add = startStroke(target, layer)
    for (const point of path) {
      layer.points.push(point)
      add(point)
      assert.deepEqual(target, compose(base, { version: 1, layers: [layer] }))
    }
  }
})
