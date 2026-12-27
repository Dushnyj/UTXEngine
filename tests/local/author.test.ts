import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createUtx, inspectAuthoredUtx, openUtx, rebuildUtx } from '../../src/utx/index.ts'
import { Reader } from '../../src/utx/binary.ts'
import { readEnvelope } from '../../src/utx/envelope.ts'

const copy = (name: string) => readFileSync(new URL('../../fixtures/local/Scryde/SysTextures/' + name, import.meta.url))

function nameFlags(name: string, bytes: Uint8Array) {
  const body = readEnvelope(name, bytes)
  const header = new Reader(body, 12)
  const count = header.u32(), table = new Reader(body, header.u32())
  const flags = new Map<string, number>()
  for (let i = 0; i < count; i++) flags.set(table.string(256), table.u32())
  return flags
}

test('public texture, palette and property names use the flags found in the local reference packages', () => {
  const ship = readFileSync(new URL('../../fixtures/local/Scryde/Textures/ship_test.utx', import.meta.url))
  const expected = new Map([...nameFlags('Icon.utx', copy('Icon.utx')), ...nameFlags('ship_test.utx', ship)])
  const result = createUtx('Colors.utx', [{ path: 'Sample', format: 'P8', masked: true,
    palette: new Uint8Array(1024), image: { format: 'P8', width: 1, height: 1, indices: Uint8Array.of(0) } }])
  const flags = nameFlags(result.filename, result.bytes)
  for (const key of ['None','Package','Class','Core','Engine','Texture','Palette','bMasked','UClamp','VClamp']) {
    assert.equal(flags.get(key), expected.get(key), key)
  }
})

test('standalone: native material and footer match the plain UE2 123/37 fixture', () => {
  const bytes = copy('Crest.utx')
  const crest = openUtx('Crest.utx', bytes)
  assert.equal(crest.container, 'Unreal')
  assert.equal(crest.version, 123)
  assert.equal(crest.licensee, 37)
  assert.throws(() => inspectAuthoredUtx('Crest.utx', bytes))
  const { width, height, path } = crest.textures[0]!
  const sample = createUtx('Standalone.utx', [{
    path: 'Sample', format: 'DXT1', image: { width, height, rgba: new Uint8Array(width * height * 4) },
  }])
  const [created] = inspectAuthoredUtx(sample.filename, sample.bytes)
  // 64-byte DXT1 level: 2-byte CompactIndex size + absolute end pointer + one mip count.
  const native = (data: Uint8Array, offset: number) => data.subarray(offset - 7 - 42, offset - 7)
  const ref = crest.texture(path).levels[0]!
  assert.equal(ref.length, 64)
  assert.equal(created!.levels[0]!.length, ref.length)
  assert.deepEqual(native(sample.bytes, created!.levels[0]!.offset), new Uint8Array(native(bytes, ref.offset)))
  assert.deepEqual(sample.bytes.slice(-13), new Uint8Array(bytes.subarray(-13)))
})

test('icon workflow: independent PNG-sized sources, ordinary patch, restructure and exact alias check', () => {
  const bytes = copy('Icon.utx')
  const icon = openUtx('Icon.utx', bytes)
  assert.throws(() => rebuildUtx('Icon.utx', bytes, { remove: ['skill_i.skill1086'] }))
  const file = 'FixtureIcons.utx'
  const { bytes: standalone } = createUtx(file, [1086, 1204].map(id => ({
    path: 'skill_' + id, format: 'DXT1', image: icon.pixels('skill_i.skill' + id),
  })))
  const pkg = openUtx(file, standalone)
  const image = pkg.pixels('skill_1086')
  image.rgba.fill(0, 0, 1024)
  const edited = pkg.build([{ path: 'skill_1086', image }])
  const target = 'Skills.Haste'
  const { bytes: rebuilt } = rebuildUtx(file, edited.bytes, {
    rename: [{ from: 'skill_1086', to: target }], remove: ['skill_1204'],
  })
  const after = openUtx(file, rebuilt)
  assert.equal(after.textures.length, 1)
  assert.deepEqual(after.pixels(target), openUtx(file, edited.bytes).pixels('skill_1086'))
  assert.throws(() => after.texture('Haste'))
  assert.deepEqual(copy('Icon.utx'), bytes)
})
