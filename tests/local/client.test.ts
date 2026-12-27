import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { openUtx, readPalette, UtxError } from '../../src/utx/index.ts'

const copy = (name: string) => readFileSync(new URL('../../fixtures/local/Scryde/' + name, import.meta.url))

test('mixed exports and mutable shader strings in profile 123/30', () => {
  const pkg = openUtx('GamekitEffectsScryde.utx', copy('SysTextures/GamekitEffectsScryde.utx'))
  assert.equal(pkg.licensee, 30)
  const item = pkg.texture('etc.edge05fx')
  assert.equal(item.format, 'DXT5')
  assert.equal(pkg.pixels(item.path).rgba.length, 256 * 256 * 4)
})

test('rectangular BC textures can end with empty mip descriptors, not invented data', () => {
  const pkg = openUtx('GamekitEffectsScryde2.utx', copy('SysTextures/GamekitEffectsScryde2.utx'))
  const item = pkg.texture('fxwing.fxwing_wh_14')
  assert.equal(item.emptyTailLevels, 1)
  assert.equal(item.levels.length, 8)
  assert.throws(() => pkg.pixels(item.path, 8), UtxError)
  const image = pkg.pixels(item.path)
  image.rgba.set([255, 0, 0, 255])
  const result = pkg.build([{ path: item.path, image }])
  assert.deepEqual(openUtx(pkg.filename, result.bytes).texture(item.path), item)
})

test('external P8 colours are explicit; mixed writes preserve palette references and G16 low bits', () => {
  const input = copy('Textures/T_22_11.utx')
  const first = openUtx('T_22_11.utx', input)
  const path = 'Height.22_11_S'
  assert.throws(() => first.pixels(path), /external palette/i)
  const imported = copy('Textures/T_21_24.utx')
  const colors = readPalette('T_21_24.utx', imported, 'Height.Palette12')
  let count = 0
  const pkg = openUtx(first.filename, input, {
    resolvePalette(link) {
      count++
      assert.deepEqual(link, { packageName: 'T_21_24', path: 'Height.Palette12' })
      return colors
    },
  })
  const image = pkg.pixels(path)
  colors.fill(0)
  assert.deepEqual(pkg.pixels(path), image)
  assert.equal(count, 1)
  const heightMap = pkg.textures.find(t => t.format === 'G16')!
  const p8 = first.native(path)
  const g16 = pkg.native(heightMap.path)
  assert.ok(p8.format === 'P8' && g16.format === 'G16')
  const edits = [{ path, image: p8 }, { path: heightMap.path, image: g16 }]
  assert.equal(Buffer.compare(input, pkg.build(edits).bytes), 0)
  p8.indices[0] = p8.indices[0]! ^ 1
  g16.values[0] = g16.values[0]! ^ 1
  const result = pkg.build(edits)
  assert.equal(result.paletteChanges.length, 0)
  const next = openUtx(pkg.filename, result.bytes, {
    resolvePalette: link => readPalette('T_21_24.utx', imported, link.path),
  })
  assert.deepEqual(next.native(path), p8)
  assert.deepEqual(next.native(heightMap.path), g16)
  assert.deepEqual(next.palette(path), pkg.palette(path))
  assert.deepEqual(next.pixels(path), pkg.preview(edits[0]!))
  assert.equal(count, 1)
})

test('raw P8 mip imports need no colour dependencies unless generating a lower mip', () => {
  const pkg = openUtx('T_22_11.utx', copy('Textures/T_22_11.utx'))
  const path = 'Height.22_11_S'
  const edits = pkg.texture(path).levels.map((_, level) => {
    const image = pkg.native(path, level)
    assert.ok(image.format === 'P8')
    image.indices[0] = image.indices[0]! ^ 1
    return { path, image, level }
  })
  assert.throws(() => pkg.preview(edits[0]!), /external palette/i)
  assert.throws(() => pkg.build([edits[0]!]), /external palette/i)
  const result = pkg.build(edits)
  assert.equal(result.changedBytes, edits.length)
  const next = openUtx(pkg.filename, result.bytes)
  for (const edit of edits) assert.deepEqual(next.native(path, edit.level), edit.image)
})

test('editing the owner of an external palette never rewrites the importing package', () => {
  const owner = openUtx('T_21_24.utx', copy('Textures/T_21_24.utx'))
  const path = 'Height.22_11_S'
  const input = copy('Textures/T_22_11.utx')
  const palette = owner.palettes.find(p => p.path === 'Height.Palette12')!
  const colors = owner.paletteColors(palette)
  const pkg = openUtx('T_22_11.utx', input, { resolvePalette: () => colors })
  const indices = pkg.native(path)
  assert.ok(indices.format === 'P8')
  const before = pkg.pixels(path)
  const offset = indices.indices[0]! * 4
  colors[offset] = colors[offset]! ^ 255
  const edits = [{ palette, colors, confirmShared: true }]
  assert.throws(() => pkg.build([], edits), /snapshot/i)
  const result = owner.build([], edits)
  assert.equal(result.changedBytes, 1)
  const next = openUtx(pkg.filename, input, {
    resolvePalette: link => readPalette(owner.filename, result.bytes, link.path),
  })
  assert.deepEqual(next.native(path), indices)
  assert.equal(next.pixels(path).rgba[0], before.rgba[0]! ^ 255)
  assert.deepEqual(pkg.pixels(path), before)
})
