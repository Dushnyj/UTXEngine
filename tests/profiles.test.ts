import assert from 'node:assert/strict'
import test from 'node:test'
import { openUtx, UtxError } from '../src/utx/index.ts'
import { fixture } from './fixture.ts'

test('another basename is fine for plain UE2; an unknown version or envelope is not', () => {
  const { bytes } = fixture()
  const plain = bytes.subarray(28, -20).map(n => n ^ 0x11)
  const custom = 'Independent_Project-01.utx'
  assert.equal(openUtx(custom, plain).textures.length, 2)
  const future = Buffer.from(plain)
  future.writeUInt16LE(900, 4)
  assert.throws(() => openUtx(custom, future), { code: 'profile' })
  const unknown = Buffer.from(plain)
  unknown.write('UNSUPPORTED', 'ascii')
  assert.throws(() => openUtx(custom, unknown), { code: 'container' })
})

test('GamekitData121: final table boundary determines optional footer, never guessed by mip data', () => {
  const { filename, bytes } = fixture()
  const footerless = bytes.subarray(0, -20)
  const pkg = openUtx(filename, footerless)
  assert.equal(pkg.container, 'GamekitData121')
  assert.deepEqual(pkg.textures, openUtx(filename, bytes).textures)
  assert.throws(() => openUtx(filename, bytes.subarray(0, -1)), UtxError)
  assert.throws(() => openUtx(filename, bytes.subarray(0, -21)), UtxError)
})

test('plain Unreal with and without a SafePackage terminator uses physical offsets', () => {
  const { filename, bytes, offsets } = fixture()
  const plain = bytes.subarray(28, -20).map(n => n ^ 0x11)
  const footer = Buffer.from('\x0cSafePackage\0')
  for (const raw of [plain, Buffer.concat([plain, footer])]) {
    const pkg = openUtx(filename, raw)
    assert.equal(pkg.container, 'Unreal')
    assert.equal(pkg.texture('Group.Tile').levels[0]!.offset, offsets[0]! - 28)
    const image = pkg.pixels('Group.Tile')
    image.rgba.set([0, 255, 0, 255])
    const result = pkg.build([{ path: 'Group.Tile', image }])
    assert.equal(openUtx(filename, result.bytes).pixels('Group.Tile').rgba[1], 255)
    assert.deepEqual([...result.bytes.subarray(plain.length)], [...raw.subarray(plain.length)])
  }
  footer[1] = 0
  assert.throws(() => openUtx(filename, Buffer.concat([plain, footer])), UtxError)
})

test('mixed packages preserve unrelated material exports even with the same object name', () => {
  const { filename, bytes } = fixture({ mixed: true })
  const pkg = openUtx(filename, bytes)
  assert.equal(pkg.otherExports, 2)
  assert.equal(pkg.textures.length, 2)
  assert.equal(pkg.texture('Group.Tile').editable, true)
  const image = pkg.pixels('Group.Tile')
  image.rgba.fill(255)
  const out = pkg.build([{ path: 'Group.Tile', image }])
  const reopened = openUtx(filename, out.bytes)
  assert.equal(reopened.otherExports, pkg.otherExports)
  const range = pkg.texture('Group.Tile').levels
  for (let i = 0; i < bytes.length; i++) {
    if (out.bytes[i] !== bytes[i]) assert.ok(range.some(l => i >= l.offset && i < l.offset + l.length))
  }
})
