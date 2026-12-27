import assert from 'node:assert/strict'
import test from 'node:test'
import { decode, encodeChanges, type Pixels } from '../src/utx/pixels.ts'

// Six little-endian bytes of 3-bit indices: 7..0 followed by 0..7.
// The colour endpoints are deliberately in BC1's three-colour order.
function block(a: number, b: number) {
  return Uint8Array.of(
    a, b, 0x77, 0x39, 0x05, 0x88, 0xc6, 0xfa,
    0, 0, 255, 255, 0xe4, 0xe4, 0xe4, 0xe4,
  )
}

function alpha(image: Pixels) {
  return [...image.rgba.filter((_, i) => i % 4 === 3)]
}

test('BC3 decodes the complete 48-bit alpha field and uses four colours even if c0 < c1', () => {
  const image = decode('DXT5', 4, 4, block(224, 14))
  assert.deepEqual(alpha(image), [
    44, 74, 104, 134, 164, 194, 14, 224,
    224, 14, 194, 164, 134, 104, 74, 44,
  ])
  assert.deepEqual([...image.rgba.subarray(0, 16)], [
    0, 0, 0, 44, 255, 255, 255, 74, 85, 85, 85, 104, 170, 170, 170, 134,
  ])
})

test('BC3 reserves explicit 0 and 255 for ascending or equal alpha endpoints', () => {
  assert.deepEqual(alpha(decode('DXT5', 4, 4, block(10, 210))), [
    255, 0, 170, 130, 90, 50, 210, 10,
    10, 210, 50, 90, 130, 170, 0, 255,
  ])
  assert.deepEqual(alpha(decode('DXT5', 4, 4, block(61, 61))), [
    255, 0, 61, 61, 61, 61, 61, 61,
    61, 61, 61, 61, 61, 61, 0, 255,
  ])
})

test('BC3 small mips use a full block and preserve uniform alpha on re-encode', () => {
  const data = block(10, 210)
  assert.throws(() => decode('DXT5', 1, 1, data.subarray(0, 15)))
  const old = decode('DXT5', 2, 2, data)
  assert.deepEqual(alpha(old), [255, 0, 90, 50])
  for (const value of [0, 91, 255]) {
    const next = structuredClone(old)
    for (let i = 3; i < next.rgba.length; i += 4) next.rgba[i] = value
    const encoded = encodeChanges('DXT5', data, old, next)
    assert.equal(encoded.length, 16)
    assert.deepEqual(alpha(decode('DXT5', 2, 2, encoded)), Array(4).fill(value))
  }
})

test('BC3 writes the edited block only, including when input is a non-zero-offset view', () => {
  const storage = new Uint8Array(43).fill(0xa5)
  const data = storage.subarray(3, 35)
  data.set(block(61, 61))
  data.set(block(224, 14), 16)
  const baseline = storage.slice()
  const old = decode('DXT5', 8, 4, data)
  assert.deepEqual(encodeChanges('DXT5', data, old, old), data)
  const next = structuredClone(old)
  for (let y = 0; y < 4; y++) {
    for (let x = 4; x < 8; x++) {
      const at = (8 * y + x) * 4
      next.rgba.set([0, 255, 0, (x + y) % 2 ? 17 : 224], at)
    }
  }
  const encoded = encodeChanges('DXT5', data, old, next)
  assert.deepEqual(storage, baseline)
  assert.deepEqual(encoded.subarray(0, 16), data.subarray(0, 16))
  assert.deepEqual(decode('DXT5', 8, 4, encoded).rgba, next.rgba)
})

test('BC3 can encode exact ramps in both modes while preserving independent colour bytes', () => {
  const data = block(61, 61)
  const old = decode('DXT5', 4, 4, data)
  for (const ramp of [
    [224, 14, 194, 164, 134, 104, 74, 44],
    [10, 210, 50, 90, 130, 170, 0, 255],
  ]) {
    const next = structuredClone(old)
    for (let i = 0; i < 16; i++) next.rgba[4 * i + 3] = ramp[i % 8]!
    const encoded = encodeChanges('DXT5', data, old, next)
    assert.deepEqual(encoded.subarray(8), data.subarray(8))
    assert.deepEqual(decode('DXT5', 4, 4, encoded).rgba, next.rgba)
  }
})

test('BC3 colour-only edits retain the original compressed alpha stream', () => {
  const data = block(61, 61)
  const old = decode('DXT5', 4, 4, data)
  const next = structuredClone(old)
  next.rgba.fill(255, 0, 3)
  const encoded = encodeChanges('DXT5', data, old, next)
  assert.deepEqual(encoded.subarray(0, 8), data.subarray(0, 8))
  assert.notDeepEqual(encoded.subarray(8), data.subarray(8))
})
