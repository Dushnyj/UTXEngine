import assert from 'node:assert/strict'
import test from 'node:test'
import { decode, encodeChanges, nextMip, type Pixels } from '../src/utx/pixels.ts'
import { frame } from '../src/editor/frame.ts'

test('G16 renders little-endian heights; P8 requires the original RGBA palette', () => {
  const gray = decode('G16', 3, 1, Uint8Array.of(0, 0, 0, 128, 255, 255))
  assert.deepEqual([...gray.rgba], [0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255])
  const indices = Uint8Array.of(2, 0)
  const colors = new Uint8Array(1024)
  colors.set([10, 20, 30, 255])
  colors.set([31, 51, 71, 128], 8)
  const image = decode('P8', 2, 1, indices, { colors, masked: true })
  assert.deepEqual([...image.rgba], [31, 51, 71, 128, 10, 20, 30, 0])
  assert.throws(() => decode('P8', 2, 1, indices), /palette/i)
})

test('BC1 endpoints, little-endian selectors, transparent and opaque palettes', () => {
  const block = Uint8Array.of(0, 248, 31, 0, 0xe4, 0, 0, 0)
  assert.deepEqual([...decode('DXT1', 4, 4, block).rgba.slice(0, 16)], [
    255, 0, 0, 255, 0, 0, 255, 255, 170, 0, 85, 255, 85, 0, 170, 255,
  ])
  block.set([0, 0, 255, 255])
  assert.deepEqual([...decode('DXT1', 4, 4, block).rgba.slice(8, 16)], [127, 127, 127, 255, 0, 0, 0, 0])
  assert.throws(() => decode('DXT1', 4, 4, block.subarray(1)))
})

test('BC2 uses 4-bit explicit alpha and always four colours; UE RGBA8 stores BGRA', () => {
  const data = Uint8Array.of(0x10, 0xf2, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 0xff, 0, 0, 0)
  assert.deepEqual([...decode('DXT3', 4, 4, data).rgba.slice(0, 16)], [
    170, 170, 170, 0, 170, 170, 170, 17, 170, 170, 170, 34, 170, 170, 170, 255,
  ])
  assert.deepEqual([...decode('RGBA8', 1, 1, Uint8Array.of(1, 2, 3, 4)).rgba], [3, 2, 1, 4])
})

test('DXT1, DXT3 and RGBA8 round-trip a cutout and preserve unmodified input exactly', () => {
  for (const [fmt, n] of [['DXT1', 8], ['DXT3', 16], ['RGBA8', 64]] as const) {
    const bytes = new Uint8Array(n).fill(0xdd)
    const input = decode(fmt, 4, 4, bytes)
    assert.deepEqual(encodeChanges(fmt, bytes, input, input), bytes)
    const next: Pixels = { width: 4, height: 4, rgba: new Uint8Array(64) }
    next.rgba.set([0, 255, 0, 255, 255, 0, 0, fmt === 'DXT3' ? 119 : 255])
    const encoded = encodeChanges(fmt, bytes, input, next)
    const roundTrip = decode(fmt, 4, 4, encoded).rgba
    // BC2 shares the palette between transparent and visible pixels: hidden RGB is unspecified.
    assert.deepEqual(roundTrip.slice(0, 8), next.rgba.slice(0, 8))
    for (let i = 11; i < roundTrip.length; i += 4) assert.equal(roundTrip[i], 0)
    if (fmt !== 'DXT3') assert.deepEqual(roundTrip, next.rgba)
    assert.ok(bytes.every(x => x === 0xdd))
  }
})

test('mip generation ignores RGB of invisible pixels and keeps unedited custom mip samples', () => {
  const src = { width: 4, height: 2, rgba: new Uint8Array(32) }
  src.rgba.set([255, 0, 0, 0])
  const dest = structuredClone(src)
  dest.rgba.set([0, 255, 0, 255], 4)
  const before = { width: 2, height: 1, rgba: Uint8Array.of(9, 9, 9, 9, 7, 8, 9, 10) }
  assert.deepEqual([...nextMip(src, dest, before).rgba], [0, 255, 0, 64, 7, 8, 9, 10])
})

test('frame respects thickness and image dimensions, never mutates the argument', () => {
  const image = { width: 5, height: 4, rgba: new Uint8Array(80) }
  const painted = frame(image, [0, 255, 0], 1)
  assert.equal(painted.rgba.filter(c => c === 255).length, 28)
  assert.equal(image.rgba.some(Boolean), false)
  assert.throws(() => frame(image, [0, 255, 0], 3))
  assert.throws(() => frame(image, [0, -1, 0], 1))
})
