import assert from 'node:assert/strict'
import { crc32 } from 'node:zlib'
import { test } from 'node:test'
import { decode, encode } from 'fast-png'
import { openUtx, type NativeImage, type UtxPackage } from '../src/utx/index.ts'
import { exportPng, importPng } from '../src/transfer/index.ts'
import { fixture } from './fixture.ts'

const { filename, bytes } = fixture()
const sample = openUtx(filename, bytes)
const path = sample.textures[0]!.path

function nativeSource(image: NativeImage, masked = false, alpha = 128): UtxPackage {
  const palette = new Uint8Array(1024)
  for (let i = 0; i < 256; i++) palette.set([i, i, 255 - i, 255], i * 4)
  palette.set(palette.subarray(4, 8), 8) // duplicated colours must not merge indices
  palette[15] = alpha // not contiguous with the transparent mask
  return {
    ...sample, native: () => image, palette: () => palette.slice(),
    texture: () => ({
      ...sample.texture(path), format: image.format, width: image.width, height: image.height,
      palette: { offset: 0, masked },
    }),
  }
}

test('P8 writes the entire table with sparse alpha, bMasked and duplicate colours; changed palette becomes RGBA', () => {
  const native = { format: 'P8', width: 5, height: 1, indices: Uint8Array.of(0, 1, 2, 3, 255) } as const
  const pkg = nativeSource(native, true)
  const png = exportPng(pkg, path)
  const read = decode(png, { checkCrc: true })
  assert.equal(read.palette?.length, 256)
  assert.deepEqual(read.palette?.slice(0, 4), [[0, 0, 255, 0], [1, 1, 254, 255], [1, 1, 254, 255], [3, 3, 252, 128]])
  assert.deepEqual(read.data, native.indices)
  assert.deepEqual(importPng(png, pkg, path), native)
  assert.equal(pkg.palette(path)[3], 255)
  const other = nativeSource(native, false)
  const changed = importPng(png, other, path)
  assert.ok('rgba' in changed)
  assert.deepEqual([...changed.rgba], [0, 0, 255, 0, 1, 1, 254, 255, 1, 1, 254, 255, 3, 3, 252, 128, 255, 255, 0, 255])
})

test('G16 round-trips unsigned big-endian PNG shades without a preview conversion', () => {
  const native = { format: 'G16', width: 4, height: 2, values: Uint16Array.of(0, 1, 127, 128, 257, 0x1234, 0x1235, 65535) } as const
  const pkg = nativeSource(native)
  const png = exportPng(pkg, path)
  assert.equal(png[24], 16)
  assert.equal(png[25], 0)
  assert.deepEqual(importPng(png, pkg, path), native)
  assert.deepEqual(importPng(png, sample, path), {
    width: 4, height: 2,
    rgba: Uint8Array.from([...native.values].flatMap(v => { const y = Math.round(v / 257); return [y, y, y, 255] }))
  })
})

test('RGBA export honours the requested level; imported images keep their own dimensions and hidden RGB', () => {
  const original = sample.pixels(path, 1)
  assert.deepEqual(importPng(exportPng(sample, path, 1, true), sample, path), original)
  const rgba = Uint8Array.of(15, 64, 190, 0, 177, 19, 255, 1)
  const png = encode({ width: 2, height: 1, data: rgba })
  assert.deepEqual(importPng(png, sample, path), { width: 2, height: 1, rgba })
  const values = Uint8Array.of(32, 90, 245, 128)
  const gray = encode({ width: 2, height: 1, channels: 2, data: values })
  assert.deepEqual(importPng(gray, sample, path), {
    width: 2, height: 1, rgba: Uint8Array.of(32, 32, 32, 90, 245, 245, 245, 128),
  })
})

test('packed greyscale and indexed PNGs handle row padding separately', () => {
  const base = { width: 3, height: 2, channels: 1, depth: 2, data: Uint8Array.of(0x1b, 0xe7) } as const
  const gray = encode(base)
  const indexed = encode({ ...base, palette: [[0,0,0], [100,100,100], [150,150,150], [200,200,200]] })
  const shades = (colors: number[]) => Uint8Array.from(colors.flatMap(c => [c,c,c,255]))
  assert.deepEqual(importPng(gray, sample, path), { width: 3, height: 2, rgba: shades([0,85,170,255,170,85]) })
  assert.deepEqual(importPng(indexed, sample, path), { width: 3, height: 2, rgba: shades([0,100,150,200,150,100]) })
})

function chunk(type: string, payload: Uint8Array) {
  const result = Buffer.alloc(payload.length + 12)
  result.writeUInt32BE(payload.length)
  result.write(type, 4)
  result.set(payload, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

test('truecolour transparency uses the RGB key, not an alpha channel or palette', () => {
  const raw = Uint8Array.of(12, 4, 33, 12, 4, 34)
  const rgb = encode({ width: 2, height: 1, data: raw, channels: 3 })
  const png = Buffer.concat([rgb.subarray(0, 33), chunk('tRNS', Uint8Array.of(0, 12, 0, 4, 0, 33)), rgb.subarray(33)])
  assert.deepEqual(importPng(png, sample, path), {
    width: 2, height: 1, rgba: Uint8Array.of(12, 4, 33, 0, 12, 4, 34, 255),
  })
})

test('split IDAT chunks are one zlib stream with an exact size and checksum', () => {
  const rgba = Uint8Array.from({ length: 60 }, (_, i) => i * 19)
  const png = encode({ width: 3, height: 5, data: rgba }, { interlace: 'Adam7' })
  const stream = png.slice(41, -16)
  const wrap = (data: Uint8Array) => Buffer.concat([png.subarray(0, 33),
    chunk('IDAT', data.subarray(0, 3)), chunk('IDAT', data.subarray(3, -2)), chunk('IDAT', data.subarray(-2)),
    png.subarray(-12)])
  assert.deepEqual(importPng(wrap(stream), sample, path), { width: 3, height: 5, rgba })
  stream[stream.length - 1] = stream[stream.length - 1]! ^ 1
  assert.throws(() => importPng(wrap(stream), sample, path), /PNG/)
  const wrong = Buffer.from(png)
  wrong.writeUInt32BE(2, 16)
  wrong.writeUInt32BE(crc32(wrong.subarray(12, 29)), 29)
  assert.throws(() => importPng(wrong, sample, path), /PNG/)
})

test('invalid dimensions, truncation, corrupt data and animation are never silently accepted', () => {
  const good = encode({ width: 1, height: 1, data: Uint8Array.of(1,2,3,4) })
  const damaged = good.slice()
  damaged[44] = damaged[44]! ^ 1
  const animated = Buffer.concat([good.subarray(0, 33), chunk('acTL', Uint8Array.of(0,0,0,2,0,0,0,0)), good.subarray(33)])
  assert.throws(() => importPng(animated, sample, path), /анимирован/i)
  assert.throws(() => importPng(damaged, sample, path), /PNG/)
  assert.throws(() => importPng(good.subarray(0, good.length - 1), sample, path), /PNG/)
  assert.throws(() => importPng(Uint8Array.of(0), sample, path), /PNG/)
  for (const width of [0, 4097, 0xffffffff]) {
    const wide = Buffer.from(good)
    wide.writeUInt32BE(width, 16)
    wide.writeUInt32BE(crc32(wide.subarray(12, 29)), 29)
    assert.throws(() => importPng(wide, sample, path), /4096/)
  }
})
