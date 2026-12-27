import assert from 'node:assert/strict'
import test from 'node:test'
import { frame } from '../src/editor/frame.ts'
import { openUtx, UtxError } from '../src/utx/index.ts'
import { fixture } from './fixture.ts'
import { FILE_PREFIX_BYTES, readEnvelope } from '../src/utx/envelope.ts'
import { readDirectory } from '../src/utx/directory.ts'
import { readTexture } from '../src/utx/texture.ts'

test('indexing can skip all pixel ranges without reading a single byte from them', () => {
  const { filename, bytes, offsets } = fixture()
  const source = readEnvelope(filename, bytes)
  const guarded = {
    length: source.length,
    byte(at: number) {
      const pos = at + FILE_PREFIX_BYTES
      for (const [i, offset] of offsets.entries()) {
        assert.ok(pos < offset || pos >= offset + (i % 2 ? 8 : 32), 'pixel read during indexing')
      }
      return source.byte(at)
    },
  }
  const dir = readDirectory(guarded)
  for (const entry of dir.textures) {
    const info = readTexture(guarded, entry, dir.names, FILE_PREFIX_BYTES)
    assert.equal(info.levels.length, 2)
  }
})

test('indexes a two-texture package, owns its bytes and reads levels on demand', () => {
  const { filename, bytes, offsets } = fixture()
  const pkg = openUtx(filename, bytes)
  assert.deepEqual(pkg.textures.map(t => t.path), ['Group.Tile', 'Group.Alt'])
  assert.deepEqual(pkg.textures.flatMap(t => t.levels.map(l => l.offset)), offsets)
  bytes.fill(0)
  const pixel = pkg.pixels('group.tile', 1)
  assert.equal(pixel.width, 4)
  assert.deepEqual([...pixel.rgba.slice(0, 4)], [0, 0, 0, 255])
  pixel.rgba.fill(255)
  assert.equal(pkg.pixels('Group.Tile', 1).rgba[0], 0)
  assert.throws(() => pkg.pixels('Group.Tile', 2), UtxError)
  assert.throws(() => pkg.pixels('Tile'), UtxError)
})

test('applies one edit to all existing mips without touching the rest of the file', () => {
  const { filename, bytes, offsets } = fixture()
  const baseline = Buffer.from(bytes)
  const pkg = openUtx(filename, bytes)
  const path = 'Group.Tile'
  const image = pkg.pixels(path)
  assert.deepEqual(Buffer.from(pkg.build([{ path, image }]).bytes), baseline)
  const edited = frame(image, [0, 255, 0], 2)
  const result = pkg.build([{ path, image: edited }])
  assert.deepEqual(result.changes.map(c => c.offset), offsets.slice(0, 2))
  assert.equal(result.bytes.length, bytes.length)
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== result.bytes[i]) {
      assert.ok((i >= offsets[0]! && i < offsets[0]! + 32) || (i >= offsets[1]! && i < offsets[1]! + 8))
    }
  }
  const after = openUtx(filename, result.bytes)
  assert.deepEqual(after.pixels(path).rgba, edited.rgba)
  assert.equal(after.pixels(path, 1).rgba[1], 255)
  assert.deepEqual(bytes, baseline)
  assert.deepEqual(pkg.pixels(path), image)
  const again = after.build([{ path, image: after.pixels(path) }])
  assert.equal(again.changes.length, 0)
  assert.deepEqual(again.bytes, result.bytes)
})

test('batch edits resolve against a single immutable source, with no silent collisions', () => {
  const { filename, bytes } = fixture()
  const pkg = openUtx(filename, bytes)
  const edits = pkg.textures.map(({ path }) => ({ path, image: frame(pkg.pixels(path), [255, 0, 0], 2) }))
  const one = pkg.build(edits)
  const two = pkg.build(edits.toReversed())
  assert.equal(one.changes.length, 4)
  assert.deepEqual(one, two)
  assert.throws(() => pkg.build([...edits, { ...edits[0]!, path: 'GROUP.TILE' }]), /Duplicate/)
  assert.throws(() => pkg.build([{ ...edits[0]!, image: pkg.pixels('group.tile', 1) }]), UtxError)
  assert.deepEqual(Buffer.from(pkg.build([]).bytes), bytes)
})

test('rejects invalid envelopes, wrong basenames, truncated data and bad metadata', () => {
  const { filename, bytes, ex, starts, offsets } = fixture()
  assert.throws(() => openUtx('Other.utx', bytes), UtxError)
  assert.throws(() => openUtx('../Sample.utx', bytes), UtxError)
  for (const n of [0, 27, 128, bytes.length - 1]) {
    assert.throws(() => openUtx(filename, bytes.subarray(0, n)), UtxError)
  }
  for (const index of [
    0, 28, 28 + 4, 28 + 12, 28 + 24, 28 + 32, 28 + ex + 2, 28 + starts[0]! + 2,
    offsets[0]! - 5, offsets[0]! - 1, offsets[0]! + 32, offsets[1]! + 17,
  ]) {
    const copy = Buffer.from(bytes)
    copy[index] = copy[index]! ^ 0xff
    assert.throws(() => openUtx(filename, copy), UtxError, `byte ${index}`)
  }
})

test('rejects overlapping exports, cyclic outer references and duplicate paths', () => {
  const { filename, bytes, ex, entries } = fixture()
  const group = FILE_PREFIX_BYTES + ex
  const first = group + entries[0]!
  const last = group + entries[1]!
  const overlap = Buffer.from(bytes)
  overlap.set(bytes.subarray(first + 13, first + 15), last + 13)
  assert.throws(() => openUtx(filename, overlap), /Overlapping objects/)
  const cyclic = Buffer.from(bytes)
  cyclic[group + 2] = cyclic[group + 2]! ^ 1
  assert.throws(() => openUtx(filename, cyclic), /cyclic/)
  const duplicate = Buffer.from(bytes)
  duplicate[last + 6] = duplicate[first + 6]!
  assert.throws(() => openUtx(filename, duplicate), /Ambiguous/)
})
