import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeTexture, type TextureSource } from '../src/utx/author-pixels.ts'
import { UtxError } from '../src/utx/binary.ts'
import { decode } from '../src/utx/pixels.ts'

const image = { width: 2, height: 1, rgba: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 0) }
const source = { path: 'Example', format: 'RGBA8', image } as const

test('new RGBA8 stores BGRA and filters visible colour without transparent fringes', () => {
  const { levels } = encodeTexture({ ...source, mips: 'full' })
  assert.deepEqual(levels, [Uint8Array.of(0, 0, 255, 255, 255, 0, 0, 0), Uint8Array.of(0, 0, 255, 128)])
  assert.deepEqual(decode('RGBA8', 2, 1, levels[0]!), image)
  assert.equal(encodeTexture(source).levels.length, 1)
})

test('new DXT textures encode every block and keep complete rectangular tails', () => {
  for (const format of ['DXT1', 'DXT3', 'DXT5'] as const) {
    const rgba = new Uint8Array(8 * 4)
    rgba.set([0, 255, 0, 255], 28)
    const { levels } = encodeTexture({ ...source, format, image: { width: 1, height: 8, rgba }, mips: 'full' })
    const stride = format === 'DXT1' ? 8 : 16
    assert.deepEqual(levels.map(v => v.length), [stride * 2, stride, stride, stride])
    const restored = decode(format, 1, 8, levels[0]!).rgba
    // BC2/BC3 have no contractual RGB value under fully transparent pixels.
    assert.deepEqual(restored.filter((_, n) => n % 4 === 3), Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 255))
    assert.deepEqual(restored.slice(-4), Uint8Array.of(0, 255, 0, 255))
    assert.deepEqual(decode(format, 1, 4, levels[1]!).rgba.slice(-4),
      Uint8Array.of(0, 255, 0, format === 'DXT1' ? 255 : format === 'DXT3' ? 136 : 128))
    assert.deepEqual(encodeTexture({ ...source, format, mips: 2 }).levels,
      encodeTexture({ ...source, format, mips: 'full' }).levels)
  }
})

test('a partially generated BC1 chain filters the binary mask, not source opacity', () => {
  const rgba = Uint8Array.of(255, 0, 0, 128, 0, 255, 0, 127, 0, 0, 0, 0, 0, 0, 0, 0)
  const { levels } = encodeTexture({ ...source, format: 'DXT1', image: { width: 4, height: 1, rgba }, mips: 2 })
  assert.equal(levels.length, 2)
  assert.deepEqual(decode('DXT1', 2, 1, levels[1]!).rgba, Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 0))
})

test('byte budget includes each padded block, remaining MIPs and the local palette', () => {
  for (const [texture, size] of [
    [{ ...source, mips: 'full' }, 12],
    [{ ...source, format: 'DXT5', mips: 'full' }, 32],
    [{ ...source, format: 'P8', palette: new Uint8Array(1024), mips: 'full' }, 1027],
  ] as const) {
    assert.throws(() => encodeTexture(texture, size - 1), { name: 'UtxError', code: 'bounds' })
    assert.deepEqual(encodeTexture(texture, size), encodeTexture(texture))
  }
  assert.throws(() => encodeTexture(source, NaN), UtxError)
})

test('new G16 filters native little-endian samples without 8-bit conversion', () => {
  const values = Uint16Array.of(257, 258, 515, 516)
  const { levels } = encodeTexture({ ...source, format: 'G16', mips: 'full',
    image: { format: 'G16', width: 4, height: 1, values } })
  assert.deepEqual(levels, [Uint8Array.of(1, 1, 2, 1, 3, 2, 4, 2), Uint8Array.of(2, 1, 4, 2), Uint8Array.of(131, 1)])
})

test('new P8 preserves duplicate indices and downsamples using the masked palette', () => {
  const palette = new Uint8Array(1024)
  palette.set([0, 255, 0, 255, 255, 0, 0, 255, 255, 0, 0, 128, 255, 0, 0, 255])
  const indices = Uint8Array.of(3, 0)
  const settings = { ...source, format: 'P8', palette, masked: true, mips: 'full' } as const
  const texture = encodeTexture({ ...settings, image: { format: 'P8', width: 2, height: 1, indices } })
  assert.deepEqual(texture.levels, [Uint8Array.of(3, 0), Uint8Array.of(2)])
  assert.equal(texture.masked, true)
  assert.deepEqual(encodeTexture(settings).levels, [Uint8Array.of(1, 0), Uint8Array.of(2)])
  indices.fill(0)
  palette.fill(0)
  assert.equal(texture.levels[0]![0], 3)
  assert.equal(texture.palette![1], 255)
})

test('new textures reject incompatible formats, dimensions, data and MIP counts', () => {
  for (const change of [
    { format: 'etc' }, { format: 'G16' }, { format: 'P8' }, { format: 'P8', palette: new Uint8Array(1) },
    { format: 'P8', palette: new Uint8Array(1024), image: { format: 'P8', width: 2, height: 1, indices: Uint8Array.of(1) } },
    { image: undefined }, { image: { ...image, width: 3, rgba: new Uint8Array(12) } },
    { image: { ...image, width: 8192, rgba: new Uint8Array(32768) } }, { image: { ...image, rgba: new Uint8Array(4) } },
    { palette: new Uint8Array(1024) }, { masked: true }, { mips: 0 }, { mips: 3 }, { mips: 1.5 }, { mips: null },
  ]) {
    assert.throws(() => encodeTexture({ ...source, ...change } as TextureSource), UtxError)
  }
})
