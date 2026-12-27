import assert from 'node:assert/strict'
import test from 'node:test'
import { encode } from 'fast-png'
import { createUtx, inspectAuthoredUtx, rebuildUtx, textureFromPng, type TextureSource } from '../src/sdk/index.ts'
import { openUtx, UtxError, type TextureFormat } from '../src/utx/index.ts'
import { exportPng } from '../src/transfer/index.ts'
import { fixture } from './fixture.ts'

const filename = 'ProAtHome_Icons.utx'
const guid = Uint8Array.from({ length: 16 }, (_, i) => i + 1)
const tile = (path: string, format: TextureFormat = 'DXT1', size = 8): TextureSource => ({
  path, format, image: { width: size, height: size, rgba: Uint8Array.from({ length: size * size * 4 },
    (_, i) => [255, 0, 0, 255][i % 4]!) },
})

test('standalone UE2 package: two root objects, no source package, no empty exports', () => {
  const sources = [tile('pah_0001', 'DXT1', 32), tile('pah_0002', 'DXT1', 32)]
  const result = createUtx(filename, sources, { guid })
  assert.equal(result.filename, filename)
  const { bytes } = result
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  assert.equal(view.getUint32(0, true), 0x9e2a83c1)
  assert.equal(view.getUint16(4, true), 123)
  assert.equal(view.getUint16(6, true), 37)
  assert.equal(view.getUint32(8, true), 1)
  assert.equal(view.getUint32(16, true), 64)
  assert.equal(view.getUint32(20, true), 2)
  assert.deepEqual(bytes.slice(36, 52), guid)
  assert.equal(view.getUint32(52, true), 1)
  assert.equal(view.getUint32(56, true), 2)
  assert.equal(view.getUint32(60, true), view.getUint32(12, true))
  const pkg = openUtx(filename, bytes)
  assert.equal(pkg.container, 'Unreal')
  assert.equal(pkg.otherExports, 0)
  assert.deepEqual(pkg.textures.map(t => [t.path, t.levels.length, t.levels[0]!.length]),
    [['pah_0001', 1, 512], ['pah_0002', 1, 512]])
  assert.deepEqual([...pkg.pixels('PAH_0001').rgba.slice(0, 4)], [255, 0, 0, 255])
  assert.deepEqual(createUtx(filename, sources, { guid }).bytes, bytes)
  assert.notDeepEqual(createUtx(filename, sources).bytes.slice(36, 52), guid)
  assert.deepEqual(inspectAuthoredUtx(filename, bytes), pkg.textures)
})

test('nested groups, cross-group aliases, swaps and removals preserve untouched encoded levels', () => {
  const { bytes } = createUtx(filename, [
    { ...tile('Skills.Buffs.Haste', 'DXT5', 32), mips: 'full' },
    tile('Skills.Spells.Haste', 'RGBA8'), tile('Remove.Me'),
  ])
  const copy = bytes.slice()
  const src = openUtx(filename, bytes)
  const { bytes: out } = rebuildUtx(filename, bytes, {
    rename: [{ from: 'skills.buffs.haste', to: 'Skills.Spells.Haste' },
      { from: 'Skills.Spells.Haste', to: 'Skills.Buffs.Haste' }],
    remove: ['Remove.Me'], add: [tile('Root', 'DXT3')],
  })
  const pkg = openUtx(filename, out)
  assert.equal(pkg.otherExports, 3)
  assert.equal(pkg.texture('Root').format, 'DXT3')
  assert.equal(pkg.texture('Skills.Buffs.Haste').format, 'RGBA8')
  const after = pkg.texture('Skills.Spells.Haste')
  assert.equal(after.levels.length, 6)
  for (const [i, level] of src.texture('Skills.Buffs.Haste').levels.entries()) {
    const next = after.levels[i]!
    assert.deepEqual(bytes.slice(level.offset, level.offset + level.length), out.slice(next.offset, next.offset + next.length))
  }
  assert.deepEqual(bytes, copy)
  assert.deepEqual(rebuildUtx(filename, out, {}).bytes, out)
  const replaced = rebuildUtx(filename, out, { replace: [tile('Root', 'RGBA8', 16)] })
  assert.equal(openUtx(filename, replaced.bytes).texture('Root').width, 16)
})

test('all formats, CompactIndex boundaries, local palettes and native heights survive reopening', () => {
  const palette = Uint8Array.from({ length: 1024 }, (_, n) => n % 4 === 3 ? 255 : n & 255)
  const indices = Uint8Array.from({ length: 256 }, (_, i) => 255 - i)
  const values = Uint16Array.of(0, 257, 65534, 65535)
  const source: TextureSource[] = [
    ...Array.from({ length: 80 }, (_, i) => tile('Group.Item_' + i, 'RGBA8')),
    { path: 'High.P8', format: 'P8', palette, masked: true, mips: 'full',
      image: { format: 'P8', width: 16, height: 16, indices } },
    { path: 'Height', format: 'G16', image: { format: 'G16', width: 2, height: 2, values } },
  ]
  const { bytes } = createUtx(filename, source)
  const pkg = openUtx(filename, bytes)
  assert.deepEqual(pkg.native('High.P8'), source[80]!.image)
  assert.equal(pkg.texture('High.P8').palette?.masked, true)
  assert.deepEqual(pkg.palette('High.P8'), palette)
  assert.deepEqual(pkg.native('Height'), source[81]!.image)
  const copy = rebuildUtx(filename, bytes, { remove: source.slice(0, 80).map(s => s.path) })
  const smaller = openUtx(filename, copy.bytes)
  assert.equal(smaller.otherExports, 2)
  assert.deepEqual(smaller.native('High.P8'), source[80]!.image)
  assert.deepEqual(smaller.palette('High.P8'), palette)
  const p8 = textureFromPng('P', exportPng(pkg, 'High.P8'), { format: 'P8' })
  const g16 = textureFromPng('H', exportPng(pkg, 'Height'), { format: 'G16' })
  const color = textureFromPng('C', exportPng(pkg, 'Height'), { format: 'RGBA8' })
  assert('rgba' in color.image)
  assert.deepEqual([...color.image.rgba.filter((_, n) => n % 4 === 0)], [0, 1, 255, 255])
  const fromPng = openUtx(filename, createUtx(filename, [p8, g16]).bytes)
  assert.deepEqual(fromPng.native('H'), source[81]!.image)
  assert.deepEqual(fromPng.native('P'), source[80]!.image)
  assert.deepEqual(fromPng.pixels('P'), pkg.pixels('High.P8'))
})

test('PNG authoring does not require an existing target', () => {
  const png = encode({ width: 2, height: 1, channels: 4, depth: 8, data: Uint8Array.of(1,2,3,4, 20,30,40,50) })
  const source = textureFromPng('UI.A', png, { format: 'RGBA8', mips: 'full' })
  const pkg = openUtx(filename, createUtx(filename, [source]).bytes)
  assert.deepEqual([...pkg.pixels('UI.A').rgba], [1,2,3,4, 20,30,40,50])
  assert.equal(pkg.texture('UI.A').levels.length, 2)
  assert.throws(() => textureFromPng('A', png, { format: 'P8' }))
  assert.throws(() => textureFromPng('A', png, { format: 'G16' }))
  assert.throws(() => textureFromPng('A', png.subarray(0, -1), { format: 'RGBA8' }))
})

test('a relocated three-byte palette reference never truncates the table or object offset', () => {
  const small = tile('A', 'RGBA8', 1)
  const many = Array.from({ length: 8191 }, (_, i) => ({ ...small, path: 'Icon' + i }))
  const source: TextureSource = { path: 'Indexed', format: 'P8', palette: new Uint8Array(1024),
    image: { format: 'P8', width: 1, height: 1, indices: Uint8Array.of(199) } }
  const { bytes } = createUtx(filename, [...many, source])
  const pkg = openUtx(filename, bytes)
  assert.deepEqual(pkg.native('Indexed'), source.image)
  assert.equal(pkg.palettes.length, 1)
  const subset = rebuildUtx(filename, bytes, { remove: many.map(t => t.path) })
  assert.deepEqual(openUtx(filename, subset.bytes).native('Indexed'), source.image)
})

test('ordinary pixel edits preserve eligibility, custom material data must never be discarded', () => {
  const { bytes } = createUtx(filename, [tile('A')])
  const pkg = openUtx(filename, bytes)
  const image = pkg.pixels('A')
  image.rgba.fill(0)
  const patched = pkg.build([{ path: 'A', image }]).bytes
  assert.deepEqual(inspectAuthoredUtx(filename, patched), pkg.textures)
  const copy = Buffer.from(patched)
  // 8x8 DXT1 has one 32-byte mip. Immediately before count/end/length is the material tail.
  copy[pkg.texture('A').levels[0]!.offset - 7] = 4
  assert.deepEqual(openUtx(filename, copy).textures, pkg.textures)
  assert.throws(() => rebuildUtx(filename, copy, { rename: [{ from: 'A', to: 'B' }] }), { code: 'profile' })
})

test('indexed PNG with fewer than 256 colours and 8-bit grey preserve native samples', () => {
  const palette = [[16, 32, 48], [95, 190, 255]]
  const png = encode({ width: 2, height: 1, channels: 1, depth: 8, palette, data: Uint8Array.of(1, 0) })
  const gray = encode({ width: 2, height: 1, channels: 1, depth: 8, data: Uint8Array.of(1, 255) })
  const source = textureFromPng('P', png, { format: 'P8' })
  const heights = textureFromPng('G', gray, { format: 'G16' })
  const pkg = openUtx(filename, createUtx(filename, [source, heights]).bytes)
  assert.deepEqual([...pkg.pixels('P').rgba], [95, 190, 255, 255, 16, 32, 48, 255])
  assert.deepEqual(pkg.native('G'), { format: 'G16', width: 2, height: 1, values: Uint16Array.of(257, 65535) })
})

test('structural edits fail closed on unknown layouts, stale paths and collisions', () => {
  const { bytes } = createUtx(filename, [tile('A'), tile('B')])
  const other = fixture({ mixed: true })
  assert.throws(() => rebuildUtx(other.filename, other.bytes, { remove: ['Group.Tile'] }), UtxError)
  const modified = bytes.slice()
  modified[8] = 3 // valid for the reader, unsupported by this writer
  assert.throws(() => rebuildUtx(filename, modified, { add: [tile('C')] }), UtxError)
  assert.throws(() => inspectAuthoredUtx(filename, bytes.subarray(0, -1)), UtxError)
  for (const changes of [
    { remove: ['missing'] }, { remove: ['a','b'] }, { rename: [{ from: 'A', to: 'b' }] },
    { rename: [{ from: 'A', to: 'C' }], remove: ['a'] }, { add: [tile('a')] },
    { replace: [tile('C')] }, { remove: ['B','b'] },
  ]) assert.throws(() => rebuildUtx(filename, bytes, changes), UtxError)
  for (const path of ['None', 'Bad/Path', '.Tile', 'A..B', 'A.', 'A'.repeat(64), '__utx_palette_1']) {
    assert.throws(() => createUtx(filename, [tile(path)]), UtxError)
  }
  assert.throws(() => createUtx(filename, [tile('a.b'), tile('A')]), UtxError)
  assert.throws(() => createUtx('Bad/Name.utx', [tile('A')]), UtxError)
  assert.throws(() => createUtx(filename, []), UtxError)
  assert.throws(() => createUtx(filename, [tile('a')], { guid: new Uint8Array(16) }), UtxError)
})
