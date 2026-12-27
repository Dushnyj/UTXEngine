import assert from 'node:assert/strict'
import { openUtx, type UtxPackage } from '../src/utx/index.ts'

/** In addition to single-pixel edits, exercise complete native imports and palette writes.
 *  Work only with detached buffers. No external palette is needed to import an entire chain. */
export function checkReplacements(pkg: UtxPackage, source: Buffer) {
  const native = pkg.textures.filter(t => t.format === 'P8' || t.format === 'G16')
  if (native.length) {
    const unchanged = pkg.build(native.map(({ path }) => ({ path, image: pkg.pixels(path) })))
    assert.equal(unchanged.changedBytes, 0)
    assert.equal(source.compare(unchanged.bytes), 0, 'Unchanged RGBA previews lost native information')
  }

  const ranges: { offset: number; length: number }[] = []
  const edits = native.flatMap(({ path, levels }) => levels.map((mip, level) => {
    const image = pkg.native(path, level)
    const samples = image.format === 'P8' ? image.indices : image.values
    for (let i = 0; i < samples.length; i++) samples[i] = ~samples[i]!
    ranges.push(mip)
    return { path, level, image }
  }))
  const palettes = pkg.palettes.map(palette => {
    const colors = pkg.paletteColors(palette)
    for (let i = 0; i < colors.length; i++) colors[i] = ~colors[i]!
    if (palette.consumers.length > 1) {
      assert.throws(() => pkg.build([], [{ palette, colors }]), /shared palette/i)
    }
    ranges.push({ offset: palette.offset, length: colors.length })
    return { palette, colors, confirmShared: true }
  })

  const output = pkg.build(edits, palettes)
  assert.equal(output.changes.length, edits.length)
  assert.equal(output.paletteChanges.length, palettes.length)
  let end = 0, changed = 0
  for (const { offset, length } of ranges.sort((a, b) => a.offset - b.offset)) {
    assert(offset >= end && offset + length <= source.length)
    assert.equal(source.compare(output.bytes, end, offset, end, offset), 0, 'Changed data outside replacement')
    end = offset + length
    for (let i = offset; i < end; i++) {
      if (source[i] === output.bytes[i]) assert.fail('Unreplaced byte at ' + i)
    }
    changed += length
  }
  assert.equal(source.compare(output.bytes, end, output.bytes.length, end, source.length), 0)
  assert.equal(output.changedBytes, changed)

  const reopened = openUtx(pkg.filename, output.bytes)
  assert.deepEqual(reopened.textures, pkg.textures)
  assert.deepEqual(reopened.palettes, pkg.palettes)
  for (const { path, level, image } of edits) {
    assert.deepEqual(reopened.native(path, level), image, 'Native replacement mismatch: ' + path)
  }
  for (const [i, { colors }] of palettes.entries()) {
    assert.deepEqual(reopened.paletteColors(reopened.palettes[i]!), colors)
  }
  return {
    nativeLevels: edits.length, palettes: palettes.length,
    shared: palettes.filter(e => e.palette.consumers.length > 1).length,
    largestGroup: palettes.reduce((n, e) => Math.max(n, e.palette.consumers.length), 0),
    changedBytes: changed,
  }
}
