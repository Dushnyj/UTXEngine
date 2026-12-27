import test from 'node:test'
import assert from 'node:assert/strict'
import { Reader, UtxError } from '../src/utx/binary.ts'
import { Writer, indexSize } from '../src/utx/writer.ts'

test('writer: exact signed compact bytes and transitions up to five bytes', () => {
  const expected = Uint8Array.of(0, 0x3f, 0xbf, 0x40, 1, 0xc1, 1, 0x7f, 0xff, 0xff, 0xff, 0x0f)
  const bytes = new Uint8Array(expected.length)
  const w = new Writer(bytes)
  for (const n of [0, 63, -63, 64, -65, 2147483647]) w.index(n)
  assert.deepEqual(bytes, expected)
  for (const threshold of [64, 8192, 1048576, 134217728]) {
    for (const n of [threshold, threshold - 1, -threshold, 1 - threshold]) {
      const buffer = new Uint8Array(indexSize(n))
      const writer = new Writer(buffer)
      writer.index(n)
      assert.equal(writer.position, buffer.length)
      assert.equal(new Reader(buffer).index(), n)
    }
  }
  assert.throws(() => w.index(2147483648), { code: 'encoding' })
  assert.throws(() => w.index(0.5), { code: 'encoding' })
})

test('UE2 signed compact indices: boundaries, sign and five bytes', () => {
  const reader = new Reader(Uint8Array.of(
    0, 0x3f, 0xbf, 0x40, 1, 0xc1, 1, 0x7f, 0xff, 0xff, 0xff, 0x0f,
  ))
  assert.deepEqual(Array.from({ length: 6 }, () => reader.index()), [0, 63, -63, 64, -65, 2147483647])
  assert.equal(reader.remaining, 0)
})

test('truncated, invalid compact indices and out-of-scope reads fail closed', () => {
  for (const bad of [[64], [0x80], [64, 0], [64, 128, 128, 128, 0x10]]) {
    assert.throws(() => new Reader(Uint8Array.from(bad)).index(), UtxError)
  }
  const bytes = Uint8Array.of(0xff, 1, 0, 0, 0, 0xff)
  const reader = new Reader(bytes.subarray(1), 0, 4)
  assert.equal(reader.i32(), 1)
  assert.throws(() => reader.u8(), UtxError)
  assert.throws(() => reader.skip(-1), UtxError)
})
