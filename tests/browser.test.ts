import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createBrowserRasterizer } from '../src/browser/index.ts'
import { defaults, type Layer, type Template } from '../src/graphics/model.ts'

const template = (...layers: Layer[]): Template => ({ version: 2, layers })
const text = { ...defaults, kind: 'text', x: 25, y: 50, color: '#ffffff', bold: true, size: 20,
  text: 'Ю+4', outline: 2, outlineColor: '#110000', align: 'center' } as const

// Only the PNG header is interpreted by the adapter. Decoding belongs to the browser.
function image(width: number, height: number, id = 0) {
  const header = Buffer.alloc(33)
  header.write('89504e470d0a1a0a0000000d49484452', 'hex')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  header[32] = id
  const src = 'data:image/png;base64,' + header.toString('base64')
  return { ...defaults, kind: 'image', src, x: 50, y: 50, width: 50, smooth: false } as const
}

function install(t: TestContext, key: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original)
    else Reflect.deleteProperty(globalThis, key)
  })
}

test('one visible PNG decode across regions and templates; close releases the bitmap once', async t => {
  const picture = image(4, 2)
  const sub = template({ ...defaults, kind: 'region', rect: { x: 0, y: 0, width: 8, height: 8 },
    template: template(picture, { ...image(4097, 1), opacity: 0 }) })
  const other = template({ ...picture }, { ...image(0, 0), visible: false })
  let decoded = 0, closed = 0
  install(t, 'createImageBitmap', async (blob: Blob) => {
    assert.equal(blob.type, 'image/png')
    decoded++
    return { width: 4, height: 2, close() { closed++ } }
  })
  const calls: number[][] = []
  install(t, 'OffscreenCanvas', class {
    getContext() {
      return {
        drawImage(_image: unknown, ...args: number[]) { calls.push(args) },
        getImageData() { return { data: new Uint8ClampedArray(8 * 8 * 4) } },
      }
    }
  })
  const { rasterize, close } = await createBrowserRasterizer([sub, other, sub])
  assert.equal(decoded, 1)
  const stamp = rasterize(picture, 8, 8)
  assert.equal(rasterize(picture, 8, 8), stamp)
  assert.deepEqual(calls, [[2, 3, 4, 2]])
  close()
  close()
  assert.equal(closed, 1)
  assert.throws(() => rasterize(picture, 8, 8), /закрыт/)
})

test('failed setup closes earlier bitmaps and checks the aggregate pixel limit before decoding', async t => {
  let decoded = 0, closed = 0
  install(t, 'createImageBitmap', async () => {
    decoded++
    return { width: 4096, height: 4096, close() { closed++ } }
  })
  const large = template(image(4096, 4096, 1), image(4096, 4096, 2))
  await assert.rejects(createBrowserRasterizer([large, template(image(1, 1))]), /32 Мп/)
  assert.equal(decoded, 2)
  assert.equal(closed, 2)
  await assert.rejects(createBrowserRasterizer([template(image(4097, 1))]), /размер PNG/)
  assert.equal(decoded, 2)
})

test('text uses the short side, system font and outline; different sizes are rendered separately', async t => {
  const fonts: string[] = []
  install(t, 'OffscreenCanvas', class {
    getContext() {
      return {
        font: '',
        strokeText() { fonts.push('stroke ' + this.font) },
        fillText() { fonts.push('fill ' + this.font) },
        getImageData(_x: number, _y: number, w: number, h: number) { return { data: new Uint8ClampedArray(w * h * 4) } },
      }
    }
  })
  const { rasterize, close } = await createBrowserRasterizer([template(text)])
  try {
    assert.throws(() => rasterize(text, 0, 40), RangeError)
    assert.throws(() => rasterize(text, 4097, 40), RangeError)
    assert.equal(rasterize(text, 80, 40).rgba.length, 80 * 40 * 4)
    rasterize(text, 80, 60)
    assert.deepEqual(fonts, [
      'stroke bold 8px Arial, sans-serif', 'fill bold 8px Arial, sans-serif',
      'stroke bold 12px Arial, sans-serif', 'fill bold 12px Arial, sans-serif',
    ])
  } finally { close() }
})
