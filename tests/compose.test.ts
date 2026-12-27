import assert from 'node:assert/strict'
import test from 'node:test'
import { openUtx, type G16Image, type Pixels } from '../src/utx/index.ts'
import { compose, type Layer, type Rasterize, type Template } from '../src/graphics/index.ts'
import { fixture } from './fixture.ts'

const base = { visible: true, opacity: 100, blend: 'normal' } as const
const fill = { ...base, kind: 'fill', color: '#ff0000' } as const
const frame = { ...base, kind: 'frame', thickness: 1, inset: 0, color: '#ffffff' } as const
const adjust = { ...base, kind: 'adjust', brightness: 0, contrast: 0, saturation: 0, hue: 0 } as const
const stroke: Extract<Layer, {kind: 'stroke'}> = {
  ...base, kind: 'stroke', erase: false, size: 1, points: [[50,50]], color: '#00ff00',
}
const image = { ...base, kind: 'image', src: 'data:image/png;base64,iVBORw0KGgoA', width: 100, smooth: false, x: 0, y: 0 } as const
const layers = (...layers: Layer[]): Template => ({ version: 1, layers })
function rgba(width: number, height: number, ...data: number[]): Pixels {
  return { width, height, rgba: data.length ? Uint8Array.from(data) : new Uint8Array(width * height * 4) }
}
function gray(...values: number[]): G16Image {
  return { format: 'G16', width: values.length, height: 1, values: Uint16Array.from(values) }
}

test('straight alpha uses both coverages for RGB; hidden and zero-alpha layers never touch their inputs', () => {
  const bg = rgba(2, 1, 0,0,255,128, 12,34,56,0)
  const expected = structuredClone(bg)
  const inactive = layers({ ...image, visible: false }, { ...image, opacity: 0 }, adjust)
  const copy = compose(bg, inactive)
  assert.deepEqual(copy, expected)
  copy.rgba.fill(0)
  const result = compose(bg, layers({ ...fill, opacity: 50 }))
  assert.deepEqual(result, rgba(2, 1, 170,0,85,192, 255,0,0,128))
  assert.deepEqual(bg, expected)
})

test('blends affect only overlapping alpha; template layers are composited bottom first', () => {
  const bg = rgba(3, 1, 80,100,200,255, 0,0,255,128, 0,0,0,0)
  assert.deepEqual(compose(bg, layers({ ...fill, blend: 'multiply' })),
    rgba(3, 1, 80,0,0,255, 127,0,0,255, 255,0,0,255))
  assert.deepEqual(compose(bg, layers({ ...fill, blend: 'screen' })),
    rgba(3, 1, 255,100,200,255, 255,0,128,255, 255,0,0,255))
  assert.deepEqual(compose(bg, layers(fill, { ...fill, color: '#0000ff', opacity: 50 })),
    rgba(3, 1, 128,0,128,255, 128,0,128,255, 128,0,128,255))
})

test('inset frame samples short side, does not double-paint corners or write through its hole', () => {
  const result = compose(rgba(10, 5), layers({ ...frame, inset: 20, thickness: 20, opacity: 50 }))
  for (let y = 0; y < 5; y++) for (let x = 0; x < 10; x++) {
    const edge = Math.min(x, 9 - x, y, 4 - y)
    assert.equal(result.rgba[(y * 10 + x) * 4 + 3], edge === 1 ? 128 : 0)
  }
  assert.deepEqual(compose(rgba(1,1), layers(frame)), rgba(1,1, 255,255,255,255))
})

test('one dot, continuous strokes in either direction, overlap once per stroke, erase preserves RGB', () => {
  const bg = rgba(9, 3)
  const dot = compose(bg, layers(stroke))
  assert.equal(dot.rgba[4 * 13 + 1], 255)
  assert.equal(dot.rgba.filter(Boolean).length, 2)
  const line = compose(bg, layers({ ...stroke, opacity: 50, points: [[100,50], [0,50], [100,50]] }))
  for (let i = 0; i < 27; i++) assert.equal(line.rgba[i * 4 + 3], i >= 9 && i < 18 ? 128 : 0)
  assert.deepEqual(compose(line, layers({ ...stroke, erase: true, opacity: 50 })).rgba.slice(52, 56), Uint8Array.of(0,255,0,64))
  const round = compose(rgba(5,5), layers({ ...stroke, size: 100 }))
  assert.equal(round.rgba[3], 0)
  assert.equal(round.rgba[11], 255)
})

test('diagonal strokes match the distance to the finite segment at texel centres, including clipped round ends', () => {
  const src = rgba(9,8)
  for (const size of [1,2,3,4,7,8]) {
    for (const [dx, dy] of [[8,7], [5,2], [-3,6], [0,5]] as const) {
      const x0 = dx < 0 ? 8 : 0
      const offset = size % 2 ? 0 : 0.5
      const doc = layers({ ...stroke, size: size * 100 / 8,
        points: [[(x0 + 0.5) * 100 / 9, 0], [(x0 + dx + 0.5) * 100 / 9, dy * 100 / 8]] })
      const result = compose(src, doc)
      for (let y = 0; y < 8; y++) for (let x = 0; x < 9; x++) {
        const px = x - x0 - offset, py = y - offset
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)))
        const hit = Math.hypot(px - t * dx, py - t * dy) <= size / 2 + 1e-10
        assert.equal(result.rgba[4 * (y * 9 + x) + 3], hit ? 255 : 0)
      }
    }
  }
})

test('corrections mix only covered pixels and preserve original alpha', () => {
  const bg = rgba(2,1, 255,0,0,128, 15,28,31,0)
  assert.deepEqual(compose(bg, layers({ ...adjust, saturation: -100 })), rgba(2,1, 54,54,54,128, 15,28,31,0))
  assert.deepEqual(compose(bg, layers({ ...adjust, brightness: 100, opacity: 50 })), rgba(2,1, 255,128,128,128, 15,28,31,0))
  assert.deepEqual(compose(bg, layers({ ...adjust, contrast: -100 })), rgba(2,1, 128,128,128,128, 15,28,31,0))
  assert.notDeepEqual(compose(bg, layers({ ...adjust, hue: 90 })), bg)
})

test('raster callback: clip negative offsets, multiply pixel alpha by layer opacity, reject absent or malformed data', () => {
  const bg = rgba(2,2)
  const stamp = rgba(2,2, 0,0,0,0, 0,0,0,0, 0,0,0,0, 9,8,7,128)
  const raster: Rasterize = (layer, w, h) => {
    assert.equal(layer.kind, 'image')
    assert.deepEqual([w,h], [2,2])
    return { ...stamp, left: -1, top: -1 }
  }
  const doc = layers({ ...image, opacity: 50 })
  assert.throws(() => compose(bg, doc))
  assert.throws(() => compose(bg, doc, () => ({ ...stamp, left: 0.1, top: 0 })))
  assert.deepEqual(compose(bg, doc, raster), rgba(2,2, 9,8,7,64, 0,0,0,0, 0,0,0,0, 0,0,0,0))
  assert.deepEqual(compose(bg, doc, () => ({ ...stamp, left: 2, top: 1 })), bg)
  const text = layers({ ...base, kind: 'text', x: 50, y: 50, text: '1', color: '#ffffff', size: 20,
    bold: false, outline: 0, outlineColor: '#222222', align: 'center' })
  const blank = rgba(2,1, 45,67,89,0, 0,1,2,255)
  assert.deepEqual(compose(blank, text, () => ({ ...rgba(2,1, 1,2,3,0, 255,0,0,0), left: 0, top: 0 })), blank)
})

test('G16 does not quantize unpainted or partially composited heights', () => {
  const src = gray(0x1234,0x1235,0xfefe)
  assert.deepEqual(compose(src, layers({ ...adjust, hue: 90, saturation: -100 })), src)
  assert.deepEqual(compose(src, layers({ ...stroke, erase: true })), gray(0x1234,0,0xfefe))
  assert.deepEqual(compose(src, layers({ ...stroke, color: '#ffffff', opacity: 50 })), gray(0x1234,0x891a,0xfefe))
  assert.deepEqual(compose(src, layers({ ...adjust, brightness: -100 })), gray(0,0,0))
  assert.deepEqual(compose(src, layers({ ...fill, color: '#ffffff', blend: 'multiply' })), src)
  assert.deepEqual(compose(src, layers(fill)), gray(13933,13933,13933))
  assert.deepEqual(compose(src, layers(image), () => ({ ...rgba(1,1, 255,255,255,128), left: 1, top: 0 })),
    gray(0x1234, Math.round(0x1235 + (65535 - 0x1235) * 128 / 255), 0xfefe))
  assert.deepEqual(src, gray(0x1234,0x1235,0xfefe))
})

test('tiny overlay alpha must not replace stored colours when the rounded output remains transparent', () => {
  const src = rgba(1,1, 4,5,6,0)
  const doc = layers({ ...image, opacity: 25 })
  assert.deepEqual(compose(src, doc, () => ({ ...rgba(1,1, 255,127,45,1), left: 0, top: 0 })), src)
})

test('composed frame survives the package preview, assembly and reopen boundary', () => {
  const { filename, bytes } = fixture()
  const pkg = openUtx(filename, bytes)
  const path = pkg.textures[0]!.path
  const edit = { path, image: compose(pkg.pixels(path), layers(frame)) }
  const output = pkg.build([edit])
  assert.ok(output.changedBytes > 0)
  assert.deepEqual(openUtx(filename, output.bytes).pixels(path), pkg.preview(edit))
})
