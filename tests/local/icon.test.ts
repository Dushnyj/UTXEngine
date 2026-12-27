import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { openUtx } from '../../src/utx/index.ts'
import { frame } from '../../src/editor/frame.ts'
import { FILE_PREFIX_BYTES, readEnvelope } from '../../src/utx/envelope.ts'
import { readDirectory } from '../../src/utx/directory.ts'
import { readTexture } from '../../src/utx/texture.ts'

const original = await readFile(new URL('../../fixtures/local/Scryde/SysTextures/Icon.utx', import.meta.url))
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

test('Icon.utx: known local snapshot resolves Haste by its full object path', () => {
  assert.equal(sha(original), '66b5dd4ed6c08c8983831239151503fce6268ed9e22f0e9faf2beb92df836dfb')
  const pkg = openUtx('Icon.utx', original)
  assert.equal(pkg.textures.length, 5691)
  const haste = pkg.texture('skill_i.skill1086')
  assert.equal(haste.format, 'DXT1')
  assert.equal(haste.width, 32)
  assert.equal(haste.height, 32)
  assert.equal(haste.levels.length, 1)
  assert.equal(haste.levels[0]!.length, 512)
  assert.throws(() => pkg.texture('skill1086'), /not found/)
})

test('real package: metadata pass never reads the 3,091,472 bytes of mip payloads', () => {
  const source = readEnvelope('Icon.utx', original)
  const touched = new Uint8Array(original.length)
  const trace = {
    length: source.length,
    byte(at: number) {
      touched[FILE_PREFIX_BYTES + at] = 1
      return source.byte(at)
    },
  }
  const dir = readDirectory(trace)
  const textures = dir.textures.map(e => readTexture(trace, e, dir.names, FILE_PREFIX_BYTES))
  let total = 0
  for (const info of textures) {
    for (const { offset, length } of info.levels) {
      total += length
      assert.equal(touched.subarray(offset, offset + length).some(Boolean), false, info.path)
    }
  }
  assert.equal(total, 3_091_472)
})

test('real package: decode every level independently, including 1x1 and non-square', () => {
  const pkg = openUtx('Icon.utx', original)
  const counts: Record<string, number> = {}
  let levels = 0
  for (const info of pkg.textures) {
    counts[info.format] = (counts[info.format] ?? 0) + 1
    for (const [i, level] of info.levels.entries()) {
      const { rgba } = pkg.pixels(info.path, i)
      assert.equal(rgba.length, level.width * level.height * 4)
      levels++
    }
  }
  assert.deepEqual(counts, { DXT1: 5633, DXT3: 53, RGBA8: 5 })
  assert.equal(levels, 6653)
})

test('real Haste: edge blocks only; exported bytes render exactly as previewed', () => {
  const pkg = openUtx('Icon.utx', original)
  const path = 'skill_i.skill1086'
  const image = frame(pkg.pixels(path), [48, 255, 104], 2)
  const expected = pkg.preview({ path, image })
  const result = pkg.build([{ path, image }])
  assert.equal(result.changes.length, 1)
  assert.equal(result.bytes.length, original.length)
  const start = 2_367_343
  let count = 0
  for (let i = 0; i < original.length; i++) {
    if (original[i] === result.bytes[i]) continue
    const block = Math.floor((i - start) / 8)
    assert.ok(block >= 0 && block < 64)
    assert.ok(block < 8 || block >= 56 || block % 8 === 0 || block % 8 === 7)
    count++
  }
  assert.ok(count > 0)
  assert.equal(result.changedBytes, count)
  const current = openUtx('Icon.utx', result.bytes)
  assert.deepEqual(current.textures, pkg.textures)
  assert.deepEqual(current.pixels(path), expected)
  assert.ok(expected.rgba[1]! > 200 && expected.rgba[0]! < 90)
  assert.equal(sha(original), '66b5dd4ed6c08c8983831239151503fce6268ed9e22f0e9faf2beb92df836dfb')
})

test('real package: edit six-level BC1, four-level BC2 and one BGRA object together', () => {
  const pkg = openUtx('Icon.utx', original)
  const edits = ['glove_i.armor_t64_g_i02', 'icon_panel.gludio_panel', 'icon_panel.reward_01']
    .map(path => ({ path, image: frame(pkg.pixels(path), [48, 255, 104], 3) }))
  const result = pkg.build(edits)
  const current = openUtx('Icon.utx', result.bytes)
  assert.deepEqual(current.textures, pkg.textures)
  for (const edit of edits) {
    const { path } = edit
    assert.deepEqual(current.pixels(path), pkg.preview(edit))
    for (const [i, mip] of pkg.texture(path).levels.entries()) {
      assert.notDeepEqual(current.pixels(path, i), pkg.pixels(path, i), `${path} mip ${i}`)
      assert.ok(result.changes.some(c => c.offset === mip.offset))
    }
  }
})
