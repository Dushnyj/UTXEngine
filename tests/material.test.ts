import assert from 'node:assert/strict'
import test from 'node:test'
import { readTexture } from '../src/utx/texture.ts'
import { UtxError } from '../src/utx/index.ts'

const names = ['None', 'Format', 'UBits', 'VBits', 'USize', 'VSize']
const le = (n: number) => [n & 255, (n >> 8) & 255, 0, 0]

// A single 4x4 BC1 texture; never search for an apparent mip header in material data.
function readRecord(licensee: number, material: number[], valid = true) {
  const start = [1, 1, 3, 2, 1, 2, 3, 1, 2, 4, 34, ...le(4), 5, 34, ...le(4), 0, ...material, 1]
  const end = start.length + 5 + 8
  const bytes = Uint8Array.of(...start, ...le(valid ? end : end - 1), 8, ...new Uint8Array(8),
    ...le(4), ...le(4), 2, 2)
  const record = { path: 'Test', start: 0, end: bytes.length }
  return readTexture({ length: bytes.length, byte: i => bytes[i]! }, record, names, 0, {
    licensee, palettes: new Map(), externalPalettes: new Map(),
  })
}

test('UE2 material families preserve validated mip boundaries after variable-length strings', () => {
  const z = (n: number) => Array<number>(n).fill(0)
  const label = [4, 65, 66, 67, 0]
  const layouts: [number, number[]][] = [
    [0, []], [18, z(4)], [25, z(4)],
    [30, [...z(1066), ...z(16), ...label]],
    [33, [...z(1067), ...z(16), ...label, ...z(4)]],
    [35, [...z(1067), ...z(16), ...label, ...z(4)]],
    [36, [...z(1058), ...z(16), ...label, ...z(4)]],
    [38, [...z(36), 1, ...label, 1, ...label, ...label, ...z(4)]],
  ]
  for (const [licensee, material] of layouts) {
    const entry = readRecord(licensee, material)
    assert.equal(entry.levels[0]!.length, 8)
    assert.throws(() => readRecord(licensee, material, false), UtxError)
  }
})
