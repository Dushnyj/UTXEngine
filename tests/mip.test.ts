import assert from 'node:assert/strict'
import test from 'node:test'
import { openUtx } from '../src/utx/index.ts'
import { fixture } from './fixture.ts'

const path = 'Group.Tile'
const blocks = {
  DXT1: [1, 0, 0, 0, 85, 85, 85, 85], // opaque black
  DXT3: [255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0],
  DXT5: [255, 0, 138, 198, 250, 136, 198, 250, 0, 0, 0, 0, 0, 0, 0, 0],
}

for (const format of ['DXT1', 'DXT3', 'DXT5'] as const) {
  test(format + ' changes below the encoding threshold preserve even hand-painted MIPs', () => {
    const { filename, bytes, offsets } = fixture({ format, levels: 3 })
    bytes.set(blocks[format].map(v => v ^ 0x11), offsets[0]!)
    if (format === 'DXT1') bytes.fill(255 ^ 0x11, offsets[1]!, offsets[1]! + 8)
    const pkg = openUtx(filename, bytes)
    const image = pkg.pixels(path)
    const at = format === 'DXT1' ? 0 : 3
    image.rgba[at] = image.rgba[at] === 255 ? 254 : image.rgba[at]! + 1
    const edit = { path, image }
    assert.equal(pkg.previewBlocks(edit).blocks?.count, 0)
    const built = pkg.build([edit])
    assert.equal(built.changedBytes, 0)
    assert.deepEqual(built.bytes, new Uint8Array(bytes))

    // Skipping unchanged generated MIP 1 must not swallow a later explicit edit.
    const tail = pkg.pixels(path, 2)
    tail.rgba[3] = tail.rgba[3] ? 0 : 255
    const explicit = pkg.build([edit, { path, level: 2, image: tail }])
    assert.deepEqual(explicit.changes.map(c => c.level), [2])
    assert.equal(openUtx(filename, explicit.bytes).pixels(path, 2).rgba[3], tail.rgba[3])
  })
}

test('a changed DXT block does not dirty quantized-away edits in the same or another block', () => {
  const { filename, bytes, offsets } = fixture({ format: 'DXT3' })
  bytes.set([...blocks.DXT3, ...blocks.DXT3].map(v => v ^ 0x11), offsets[0]!)
  const pkg = openUtx(filename, bytes)
  const image = pkg.pixels(path)
  image.rgba[3] = 0
  image.rgba[11] = image.rgba[19] = 254
  assert.equal(pkg.previewBlocks({ path, image }).blocks?.count, 1)
  const result = openUtx(filename, pkg.build([{ path, image }]).bytes)
  const alpha = result.pixels(path, 1).rgba.filter((_, i) => i % 4 === 3)
  assert.deepEqual(alpha, Uint8Array.of(187, ...new Uint8Array(15)))
})

test('DXT5 endpoint drift on an untouched neighbour does not dirty another MIP footprint', () => {
  const { filename, bytes, offsets } = fixture({ format: 'DXT5' })
  bytes.set(blocks.DXT5.map(v => v ^ 0x11), offsets[0]!)
  const pkg = openUtx(filename, bytes)
  const image = pkg.pixels(path)
  image.rgba[3] = 8
  const after = openUtx(filename, pkg.build([{ path, image }]).bytes)
  const stored = after.pixels(path)
  assert.notEqual(stored.rgba[11], image.rgba[11])
  const alpha = after.pixels(path, 1).rgba.filter((_, i) => i % 4 === 3)
  // Only the edited sample is taken from the refitted block. (1 + 0 + 146 + 109) / 4.
  assert.deepEqual(alpha, Uint8Array.of(64, ...new Uint8Array(15)))
})

test('DXT filtering uses decoded samples and stops at the first unchanged generated MIP', () => {
  const { filename, bytes, offsets } = fixture({ format: 'DXT3', levels: 3 })
  bytes.set(blocks.DXT3.map(v => v ^ 0x11), offsets[2]!)
  const pkg = openUtx(filename, bytes)
  const image = pkg.pixels(path)
  image.rgba[3] = 30 // stored as 34; mean rounds to 9, encoded as 17 (not 0)
  const built = pkg.build([{ path, image }])
  assert.equal(openUtx(filename, built.bytes).pixels(path, 1).rgba[3], 17)
  image.rgba[3] = 17 // mean rounds to 4, encoded as 0: hand-painted MIP 2 stays opaque
  assert.deepEqual(pkg.build([{ path, image }]).changes.map(c => c.level), [0])
})
