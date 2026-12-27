import test from 'node:test'
import assert from 'node:assert/strict'
import { resize } from '../src/transfer/index.ts'
const src = { width: 2, height: 1, rgba: Uint8Array.of(255, 0, 0, 0, 0, 10, 255, 255) }

test('no stretch without consent; contain and crop are centered, nearest preserves the stored texels', () => {
  assert.throws(() => resize(src, 1, 1, 'exact', false), /2 × 1/)
  assert.equal(resize(src, 2, 1, 'exact', true), src)
  const fit = resize(src, 4, 4, 'fit', false)
  assert.ok('rgba' in fit)
  assert.deepEqual(fit.rgba.slice(0, 16), new Uint8Array(16))
  assert.deepEqual(fit.rgba.slice(16, 24), Uint8Array.from([255,0,0,0,255,0,0,0]))
  const crop = resize(src, 2, 2, 'crop', false)
  assert.ok('rgba' in crop)
  assert.deepEqual([...crop.rgba], [...src.rgba, ...src.rgba])
})

test('area downsampling ignores invisible colours and averages full 16-bit heights', () => {
  const img = resize(src, 1, 1, 'stretch', true)
  assert.ok('rgba' in img)
  assert.deepEqual([...img.rgba], [0, 10, 255, 128])
  const h = resize({format: 'G16', width: 2, height: 1, values: Uint16Array.of(0x101, 0x103)}, 1, 1, 'stretch', true)
  assert.ok('format' in h && h.format === 'G16')
  assert.equal(h.values[0], 0x102)
})

test('indices are categorical, never averaged', () => {
  const img = {format: 'P8' as const, width: 2, height: 1, indices: Uint8Array.of(6, 8)}
  const out = resize(img, 4, 1, 'stretch', false)
  assert.ok('format' in out && out.format === 'P8')
  assert.deepEqual([...out.indices], [6, 6, 8, 8])
  assert.throws(() => resize(img, 1, 1, 'stretch', true))
  assert.throws(() => resize(img, 2, 3, 'fit', false), /P8/)
  const padded = resize(img, 2, 3, 'fit', false, 17)
  assert.ok('indices' in padded)
  assert.deepEqual([...padded.indices], [17, 17, 6, 8, 17, 17])
  for (const bad of [256, -1, 1.5]) assert.throws(() => resize(img, 2, 3, 'fit', false, bad))
})

test('public resampler checks source, destination and options even on the no-resize path', () => {
  for (const width of [0, -1, 4097, 0.1, NaN]) assert.throws(() => resize(src, width, 1, 'fit', false))
  assert.throws(() => resize({ ...src, rgba: Uint8Array.of(0) }, 2, 1, 'exact', false))
  assert.throws(() => resize({ format: 'P8', width: 1, height: 1, indices: new Uint8Array() }, 1, 1, 'fit', true))
  assert.throws(() => resize(src, 2, 1, 'unknown' as 'exact', false))
})
