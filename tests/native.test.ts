import assert from 'node:assert/strict'
import test from 'node:test'
import { encode } from 'fast-png'
import { openUtx, readPalette, UtxError } from '../src/utx/index.ts'
import { createWorkspace, type Recipe } from '../src/sdk/index.ts'
import { defaults } from '../src/graphics/index.ts'
import { exportPng, importPng, prepareReplacement, readFragment } from '../src/transfer/index.ts'

const le = (n: number) => [n & 255, (n >> 8) & 255, 0, 0]
const index = (n: number) => n < 64 ? [n] : [(n & 63) | 64, n >> 6]

// Two P8s with a shared palette (including duplicate colours), and one G16.
// Three real mip records each. No game data and no engine serializers.
function sample() {
  const names = ['None', 'Core', 'Engine', 'Class', 'Package', 'Texture', 'Palette', 'Format',
    'USize', 'VSize', 'UBits', 'VBits', 'bMasked', 'Colors', 'A', 'B', 'Terrain']
  const table = names.flatMap(s => [s.length + 1, ...Buffer.from(s), 0, ...le(0)])
  const first = 64 + table.length
  const colors = new Uint8Array(1024)
  for (let i = 0; i < 256; i++) colors.set([i, i, i, 255], i * 4)
  colors.set([5, 5, 5, 255], 6 * 4)
  const data = [0, ...index(256), ...colors]
  const imports = [1, 4, ...le(0), 2, 1, 3, 255, 255, 255, 255, 5, 1, 3, 255, 255, 255, 255, 6]
  const exports = [0x83, 0, ...le(0), 13, ...le(0), ...index(data.length), ...index(first)]
  for (const id of [14, 15, 16]) {
    const start = first + data.length
    if (id === 16) data.push(7, 1, 10)
    else data.push(6, 5, 1)
    if (id === 15) data.push(12, 0x83)
    data.push(8, 34, ...le(4), 9, 34, ...le(4), 10, 1, 2, 11, 1, 2, 0, 3)
    for (const bits of [2, 1, 0]) {
      const w = 1 << bits
      const bytes = id === 16 ? [0x34, 0x12] : [6]
      const payload = Array<number[]>(w * w).fill(bytes).flat()
      data.push(...le(first + data.length + 5 + payload.length), ...index(payload.length),
        ...payload, ...le(w), ...le(w), bits, bits)
    }
    exports.push(0x82, 0, ...le(0), id, ...le(0), ...index(first + data.length - start), ...index(start))
  }

  const im = first + data.length
  const bytes = Uint8Array.of(0xc1, 0x83, 0x2a, 0x9e, 123, 0, 0, 0, ...le(1),
    ...le(names.length), ...le(64), ...le(4), ...le(im + imports.length), ...le(3), ...le(im),
    ...new Uint8Array(16), ...le(1), ...le(4), ...le(names.length), ...table, ...data, ...imports, ...exports)
  return { bytes, pkg: openUtx('Native.utx', bytes) }
}

test('opaque 16-bit Gray+Alpha and truecolour grayscale PNGs retain low bits in G16', () => {
  const { pkg } = sample()
  const path = 'Terrain'
  for (const channels of [2, 3, 4] as const) {
    const data = Uint16Array.from(Array.from({ length: 16 }, (_, i) => {
      const shade = 0x1235 + i
      return channels === 2 ? [shade, 65535] : channels === 3 ? [shade, shade, shade] : [shade, shade, shade, 65535]
    }).flat())
    const png = encode({ width: 4, height: 4, depth: 16, channels, data })
    const image = importPng(png, pkg, path)
    const built = pkg.build([{ path, image }])
    const after = openUtx(pkg.filename, built.bytes).native(path)
    assert.ok(after.format === 'G16')
    assert.equal(after.values[0], 0x1235)
    assert.equal(after.values[15], 0x1244)
    assert.deepEqual(readFragment(png), after)
  }
})

test('G16 rejects non-opaque or tinted 16-bit samples before rounding to 8 bits', () => {
  const { pkg } = sample()
  for (const data of [Uint16Array.of(4661, 65534), Uint16Array.of(4661, 4662, 4661, 65535)]) {
    const png = encode({ width: 1, height: 1, channels: data.length === 2 ? 2 : 4, depth: 16, data })
    assert.throws(() => importPng(png, pkg, 'Terrain'), /G16/)
    assert.ok('rgba' in readFragment(png))
  }
})

test('P8 fit maps empty areas like transparent RGBA without merging nearest-neighbour indices', () => {
  const { pkg } = sample()
  const palette = pkg.palettes[0]!
  const colors = pkg.paletteColors(palette)
  colors.set([255, 255, 255, 255, 0, 0, 0, 0])
  const original = openUtx(pkg.filename, pkg.build([], [{ palette, colors, confirmShared: true }]).bytes)
  const source = { format: 'P8', width: 2, height: 1, indices: Uint8Array.of(5, 6) } as const
  for (const path of ['A', 'B']) for (const smooth of [false, true]) {
    const edit = prepareReplacement(original, { path, level: 0, fit: 'fit', smooth }, source)
    const after = openUtx(pkg.filename, original.build([edit]).bytes)
    const result = after.native(path)
    assert(result.format === 'P8')
    const padding = new Uint8Array(4).fill(path === 'A' ? 1 : 0)
    assert.deepEqual(result.indices.slice(0, 4), padding)
    assert.deepEqual(result.indices.slice(12), padding)
    if (!smooth) assert.deepEqual([...result.indices.slice(4, 12)], [5, 5, 6, 6, 5, 5, 6, 6])
    assert.deepEqual(after.palette(path), colors)
  }
})

test('SDK preserves duplicate P8 indices and low G16 bits from a PNG under later template layers', async () => {
  const { pkg, bytes } = sample()
  const p = pkg.native('A'), g = pkg.native('Terrain')
  assert(p.format === 'P8' && g.format === 'G16')
  p.indices[0] = 5
  g.values[0] = 0x1235
  const file = pkg.filename
  const edited = openUtx(file, pkg.build([{ path: 'A', image: p }, { path: 'Terrain', image: g }]).bytes)
  const targets = ['A', 'Terrain']
  const draft: Recipe = { version: 1, assets: [
    ...targets.map(id => ({ id, kind: 'png' as const, fit: 'exact' as const, smooth: false, png: exportPng(edited, id) })),
    { id: 'overlay', kind: 'template', template: { version: 2, layers: [
      { ...defaults, kind: 'region', rect: { x: 2, y: 2, width: 1, height: 1 }, template: {
        version: 2, layers: [{ ...defaults, kind: 'fill', color: '#ffffff' }],
      } },
    ] } },
  ], operations: targets.flatMap(texture => [texture, 'overlay'].map(asset => ({
    id: texture + asset, file, texture, asset, level: 0,
  }))) }
  const built = await createWorkspace([{ path: file, bytes }]).build(draft)
  assert(built.report.ok)
  const after = openUtx(file, built.outputs[0]!.bytes)
  p.indices[10] = 255
  g.values[10] = 65535
  assert.deepEqual(after.native('A'), p)
  assert.deepEqual(after.native('Terrain'), g)
  assert.deepEqual(after.native('B'), pkg.native('B'))
})

test('round-trips untouched RGBA, precise heights and duplicate P8 indices without requantizing', () => {
  const { bytes, pkg } = sample()
  for (const t of pkg.textures) {
    assert.equal(t.editable, true)
    for (const image of [pkg.pixels(t.path), pkg.native(t.path)]) {
      const result = pkg.build([{ path: t.path, image }])
      assert.deepEqual(result.bytes, bytes)
      assert.equal(result.changedBytes, 0)
    }
  }
})

test('mixed native writes preserve all unedited samples and shared palette bytes', () => {
  const { bytes, pkg } = sample()
  const a = pkg.native('A')
  const h = pkg.native('Terrain')
  assert.ok(a.format === 'P8' && h.format === 'G16')
  a.indices[0] = 5 // same visible colour, different index
  h.values[0] = 0x1235 // same RGBA preview, different 16-bit value
  const result = pkg.build([{ path: 'a', image: a }, { path: 'Terrain', image: h }])
  assert.equal(result.changedBytes, 2)
  assert.equal(result.paletteChanges.length, 0)
  const next = openUtx(pkg.filename, result.bytes)
  assert.deepEqual(next.native('A'), a)
  assert.deepEqual(next.native('Terrain'), h)
  assert.deepEqual(next.native('B'), pkg.native('B'))
  assert.deepEqual(next.palette('A'), pkg.palette('A'))
  assert.deepEqual(next.pixels('Terrain'), pkg.pixels('Terrain'))
  assert.notDeepEqual(result.bytes, bytes)
  assert.deepEqual(pkg.build([]).bytes, bytes)
})

test('indexed conversion honours masking, preserves untouched aliases and updates dirty mips only', () => {
  const { pkg } = sample()
  const image = pkg.pixels('B')
  image.rgba.set([99, 99, 99, 0, 0, 0, 0, 255])
  const edit = { path: 'B', image }
  const next = openUtx(pkg.filename, pkg.build([edit]).bytes)
  const n = next.native('B')
  assert.ok(n.format === 'P8')
  assert.deepEqual([...n.indices.slice(0, 3)], [0, 1, 6])
  assert.deepEqual(pkg.preview(edit), next.pixels('B'))
  const lower = next.native('B', 1)
  assert.ok(lower.format === 'P8')
  assert.equal(lower.indices[1], 6)
  assert.notEqual(lower.indices[0], 6)
})

test('one build maps RGBA to the new palette and writes grayscale into G16 without touching neighbours', () => {
  const { pkg } = sample()
  const palette = pkg.palettes[0]!
  const colors = pkg.paletteColors(palette)
  colors.set([255, 0, 0, 255], 41 * 4)
  colors.set([0, 255, 0, 128], 42 * 4)
  const palettes = [{ palette, colors, confirmShared: true }]
  const a = pkg.pixels('A')
  a.rgba.set([254, 1, 0, 255, 0, 255, 0, 128])
  const terrain = pkg.pixels('Terrain')
  terrain.rgba.set([200, 200, 200, 255])
  const edits = [{ path: 'A', image: a }, { path: 'Terrain', image: terrain }]
  const result = pkg.build(edits, palettes)
  const next = openUtx(pkg.filename, result.bytes)
  const indices = next.native('A')
  const heights = next.native('Terrain')
  assert.ok(indices.format === 'P8' && heights.format === 'G16')
  assert.deepEqual([...indices.indices.subarray(0, 3)], [41, 42, 6])
  assert.deepEqual([...heights.values.subarray(0, 2)], [200 * 257, 0x1234])
  assert.deepEqual(next.native('B'), pkg.native('B'))
  for (const edit of edits) assert.deepEqual(next.pixels(edit.path), pkg.preview(edit, palettes))
  terrain.rgba[0] = 12
  assert.throws(() => pkg.build(edits, palettes), /opaque grayscale/i)
  assert.notDeepEqual(pkg.palette('A'), colors)
})

test('explicit lower levels override generated mip data, with no silent collisions', () => {
  const { pkg } = sample()
  const image = pkg.native('Terrain')
  const lower = pkg.native('Terrain', 1)
  assert.ok(image.format === 'G16' && lower.format === 'G16')
  image.values.fill(0xffff)
  lower.values.fill(1)
  const edits = [{ path: 'Terrain', image }, { path: 'Terrain', level: 1, image: lower }]
  const result = pkg.build(edits)
  assert.deepEqual(pkg.build(edits.toReversed()).bytes, result.bytes)
  const next = openUtx(pkg.filename, result.bytes)
  assert.deepEqual(next.native('Terrain', 1), lower)
  assert.deepEqual(pkg.preview(edits[1]!), next.pixels('Terrain', 1))
  const tail = next.native('Terrain', 2)
  assert.ok(tail.format === 'G16')
  assert.equal(tail.values[0], 1)
  assert.throws(() => pkg.build([edits[1]!, edits[1]!]), /duplicate/i)
  assert.throws(() => pkg.build([{ path: 'Terrain', level: 4, image }]), UtxError)
  assert.throws(() => pkg.build([{ path: 'A', image }]), UtxError)
  assert.throws(() => pkg.build([{ path: 'Terrain', image: pkg.native('A') }]), UtxError)
  assert.throws(() => pkg.build([{ path: 'A', image: { format: 'P8', width: 4, height: 4, indices: new Uint8Array(3) } }]), UtxError)
  assert.throws(() => pkg.build([{ path: 'Terrain', image: { ...image, values: new Uint16Array(3) } }]), UtxError)
})

test('palette replacement is separate, bound to the snapshot and requires shared-use confirmation', () => {
  const { pkg } = sample()
  const palette = pkg.palettes[0]!
  assert.deepEqual(palette.consumers, ['A', 'B'])
  const colors = pkg.palette('A')
  colors.set([255, 0, 0, 255], 24)
  assert.notDeepEqual(colors, pkg.palette('A'))
  assert.throws(() => pkg.build([], [{ palette, colors }]), /shared/i)
  const replace = { palette, colors, confirmShared: true }
  assert.throws(() => pkg.build([], [replace, replace]), /duplicate/i)
  assert.throws(() => sample().pkg.build([], [replace]), /snapshot/i)
  assert.throws(() => pkg.build([], [{ ...replace, colors: colors.subarray(4) }]), UtxError)
  const output = pkg.build([], [replace])
  const after = openUtx(pkg.filename, output.bytes)
  assert.deepEqual(readPalette(pkg.filename, output.bytes, 'Colors'), colors)
  assert.equal(output.changes.length, 0)
  assert.equal(output.changedBytes, 3)
  assert.equal(output.paletteChanges.length, 1)
  for (const path of ['A', 'B']) {
    assert.deepEqual(after.native(path), pkg.native(path))
    assert.deepEqual([...after.pixels(path).rgba.slice(0, 4)], [255, 0, 0, 255])
  }
  const edit = { path: 'A', image: pkg.native('A') }
  assert.deepEqual(pkg.preview(edit, [replace]), after.pixels('A'))
})
