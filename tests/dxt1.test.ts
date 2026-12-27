import assert from 'node:assert/strict'
import test from 'node:test'
import { openUtx } from '../src/utx/index.ts'
import { decode, encodeChanges } from '../src/utx/pixels.ts'
import { fixture } from './fixture.ts'

// These palettes have unused endpoints. Re-encoding from visible samples alone
// cannot be relied on to recover the source bytes.
const opaque = Uint8Array.of(255, 255, 0, 0, 0xaa, 0xaa, 0xaa, 0xaa)
const transparent = Uint8Array.of(0, 0, 255, 255, 255, 255, 255, 255)
const path = 'Group.Tile'

test('DXT1 keeps original blocks for alpha-only changes on the same side of the cutout', () => {
  const data = Uint8Array.of(...opaque, ...transparent)
  const before = decode('DXT1', 8, 4, data)
  const after = structuredClone(before)
  after.rgba[3] = 128
  after.rgba[7] = 179
  after.rgba.set([99, 22, 34, 127], 16)
  after.rgba.set([44, 99, 123, 0], 20)
  assert.deepEqual(encodeChanges('DXT1', data, before, after), data)
  assert.equal(after.rgba[3], 128, 'input must not be modified')
})

test('DXT1 preserves no-op blocks next to a real edit, including on rectangular levels', () => {
  const data = Uint8Array.of(...transparent, ...opaque)
  const before = decode('DXT1', 8, 2, data)
  const next = structuredClone(before)
  next.rgba[0] = 255
  next.rgba[19] = 127
  const encoded = encodeChanges('DXT1', data, before, next)
  assert.deepEqual(encoded.subarray(0, 8), transparent)
  assert.equal(decode('DXT1', 8, 2, encoded).rgba[19], 0)
  next.rgba.set([255, 0, 0, 128], 0)
  const restored = decode('DXT1', 8, 2, encodeChanges('DXT1', data, before, next))
  assert.deepEqual([...restored.rgba.slice(0, 4)], [255, 0, 0, 255])
  assert.equal(restored.rgba[19], 0)
})

test('DXT1 no-op cannot regenerate custom lower levels; explicit MIP edits still win', () => {
  const { filename, bytes, offsets } = fixture()
  // The fixture uses this XOR mask on the entire body. Make the lower level
  // transparent although the upper level is opaque black.
  bytes.set(transparent.map(n => n ^ 0x11), offsets[1]!)
  const pkg = openUtx(filename, bytes)
  const image = pkg.pixels(path)
  image.rgba[3] = 179
  const before = structuredClone(image)
  assert.deepEqual(pkg.preview({ path, image }), pkg.pixels(path))
  const noop = pkg.build([{ path, image }])
  assert.equal(noop.changedBytes, 0)
  assert.deepEqual(noop.bytes, new Uint8Array(bytes))
  assert.deepEqual(image, before)

  const lower = pkg.pixels(path, 1)
  lower.rgba.set([255, 0, 255, 127])
  assert.equal(pkg.build([{ path, level: 1, image: lower }]).changedBytes, 0)
  lower.rgba[3] = 128
  const explicit = { path, level: 1, image: lower }
  const built = pkg.build([{ path, image }, explicit])
  assert.deepEqual(built.changes.map(c => c.level), [1])
  assert.deepEqual(openUtx(filename, built.bytes).pixels(path, 1), pkg.preview(explicit))
})

test('DXT1 real edits filter the binary alpha mask, not unrepresentable source alpha', () => {
  const { filename, bytes } = fixture()
  const pkg = openUtx(filename, bytes)
  const image = pkg.pixels(path)
  image.rgba.set([255, 0, 0, 128, 0, 255, 0, 127, 0, 0, 255, 255])
  const binary = structuredClone(image)
  binary.rgba[3] = 255
  binary.rgba[7] = 0
  const natural = pkg.build([{ path, image }])
  assert.deepEqual(natural.changes.map(c => c.level), [0, 1])
  assert.deepEqual(natural.bytes, pkg.build([{ path, image: binary }]).bytes)
  assert.deepEqual(pkg.preview({ path, image }), openUtx(filename, natural.bytes).pixels(path))
})

test('explicit alpha formats retain partial opacity independent of the DXT1 threshold', () => {
  for (const format of ['DXT3', 'DXT5', 'RGBA8'] as const) {
    const data = new Uint8Array(format === 'RGBA8' ? 64 : 16).fill(255)
    const before = decode(format, 4, 4, data)
    const next = structuredClone(before)
    next.rgba[3] = 170
    const result = decode(format, 4, 4, encodeChanges(format, data, before, next))
    assert.deepEqual(result, next)
  }
})
