import assert from 'node:assert/strict'
import test from 'node:test'
import { UtxError } from '../src/utx/binary.ts'
import { convertG16, decodeG16, encodeG16, nextG16, type G16Image } from '../src/utx/g16.ts'
import { decode } from '../src/utx/pixels.ts'

function image(width: number, height: number, ...samples: number[]): G16Image {
  return { format: 'G16', width, height, values: Uint16Array.from(samples) }
}

const editError = (error: unknown) => error instanceof UtxError && error.code === 'edit'

test('G16 is unsigned little-endian at an unaligned byte offset; no shared storage', () => {
  const raw = Uint8Array.of(0xee, 0, 0, 0x34, 0x12, 0, 0x80, 0xff, 0xff, 0xee)
  const bytes = raw.subarray(1, 9)
  const decoded = decodeG16(2, 2, bytes)
  assert.deepEqual(decoded, image(2, 2, 0, 0x1234, 0x8000, 65535))
  const values = Uint16Array.of(5, 0, 0x1234, 0x8000, 65535, 7).subarray(1, 5)
  const encoded = encodeG16({ ...decoded, values })
  assert.deepEqual(encoded, bytes)
  decoded.values[1] = 9
  assert.equal(bytes[2], 0x34)
  encoded[3] = 0xff
  assert.equal(values[1], 0x1234)
})

test('G16 preview conversion preserves every unedited 16-bit value, including rounding boundaries', () => {
  const old = image(4, 2, 0, 128, 129, 256, 257, 32767, 32768, 65535)
  const baseline = structuredClone(old)
  const edit = decode('G16', 4, 2, encodeG16(old))
  assert.deepEqual(convertG16(old, edit), old)
  edit.rgba.set([17, 17, 17, 255], 4)
  edit.rgba.set([255, 255, 255, 255], 20)
  const result = convertG16(old, edit)
  assert.deepEqual(result, image(4, 2, 0, 0x1111, 129, 256, 257, 65535, 32768, 65535))
  result.values[0] = 1
  assert.deepEqual(old, baseline)
})

test('G16 refuses chroma and transparency, even when the preview red channel is unchanged', () => {
  const old = image(1, 1, 0x1111)
  for (const sample of [[17, 18, 17, 255], [17, 17, 18, 255], [17, 17, 17, 254], [0, 0, 0, 0]]) {
    assert.throws(() => convertG16(old, { width: 1, height: 1, rgba: Uint8Array.from(sample) }), editError)
  }
})

test('G16 mips keep authored samples outside changed regions and average full-precision values', () => {
  const old = image(4, 2, 11, 12, 13, 14, 15, 16, 17, 18)
  const next = image(4, 2, 13, 12, 13, 14, 15, 16, 17, 18)
  const lower = image(2, 1, 901, 902)
  const result = nextG16(old, next, lower)
  assert.deepEqual(result, image(2, 1, 14, 902))
  result.values[1] = 1
  assert.deepEqual(lower, image(2, 1, 901, 902))
  assert.deepEqual(nextG16(old, old, lower), lower)
})

test('G16 averages two samples when a mip has only one column or one row', () => {
  for (const [w, h] of [[4, 1], [1, 4]] as const) {
    const old = image(w, h, 5, 6, 65535, 65535)
    const next = image(w, h, 5, 6, 65535, 65532)
    const lower = image(Math.max(1, w / 2), Math.max(1, h / 2), 256, 0)
    assert.deepEqual(nextG16(old, next, lower).values, Uint16Array.of(256, 65534))
  }
})

test('G16 rejects invalid sizes, storage types, mismatched previews and unrelated mip levels', () => {
  for (const [w, h] of [[0, 1], [1, -1], [0.5, 2], [4097, 1], [1, NaN]] as const) {
    assert.throws(() => decodeG16(w, h, new Uint8Array(2)), UtxError)
  }
  for (const n of [1, 3]) assert.throws(() => decodeG16(1, 1, new Uint8Array(n)), UtxError)
  assert.throws(() => decodeG16(1, 1, new Uint16Array(2) as unknown as Uint8Array), UtxError)
  const old = image(2, 1, 11, 12)
  assert.throws(() => encodeG16(image(1, 1, 1, 2)), editError)
  assert.throws(() => encodeG16({ ...old, format: 'P8' } as unknown as G16Image), editError)
  assert.throws(() => encodeG16({ ...old, values: new Int16Array(2) } as unknown as G16Image), editError)
  assert.throws(() => convertG16(old, { width: 1, height: 2, rgba: new Uint8Array(8) }), editError)
  assert.throws(() => nextG16(old, old, old), editError)
  assert.throws(() => nextG16(old, image(1, 2, 11, 12), image(1, 1, 1)), editError)
})
