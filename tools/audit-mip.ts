import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { openUtx, UtxError, type UtxPackage } from '../src/utx/index.ts'
import { copy, differences, hash, samples, writeAudit, type Sample } from './local-audit.ts'

const formats = ['DXT1', 'DXT3', 'DXT5'] as const
type Format = typeof formats[number]
interface Check {
  format: Format
  object: string
  levels: number
  pixel: number
  from: number
  to: number
  blocks: number
  changedBytes: number
}
interface Result extends Sample {
  status: 'ok' | 'noSample' | 'unsupported' | 'error'
  checks: Check[]
  transparent: number
  message?: string
}

function probe(source: Buffer, pkg: UtxPackage, format: Format, result: Result) {
  // The reader excludes empty tail records from levels. Keep package order on ties.
  const candidates = pkg.textures.filter(t => t.format === format && t.levels.length > 1)
    .sort((a, b) => a.width * a.height - b.width * b.height)
  for (const info of candidates) {
    const { path, levels } = info
    const image = pkg.pixels(path)
    const { rgba } = image
    let at = 3
    if (format === 'DXT1') {
      while (at < rgba.length && rgba[at] !== 255) at += 4
      if (at >= rgba.length) {
        result.transparent++
        continue
      }
      at -= 3 // red, not alpha: BC1 alpha is a binary mask
    }
    const from = rgba[at]!, to = from === 255 ? 254 : from + 1
    rgba[at] = to
    const edit = { path, image }
    const { blocks } = pkg.previewBlocks(edit)
    assert(blocks && blocks.count <= 1, 'Expected one or zero edited blocks')
    const output = pkg.build([edit])
    result.checks.push({ format, object: path, levels: levels.length, pixel: at >> 2,
      from, to, blocks: blocks.count, changedBytes: output.changedBytes })
    if (!blocks.count) {
      // Check each lower range separately for useful diagnostics, then all bytes,
      // including unrelated objects and container metadata, independent of the log.
      for (const [level, mip] of levels.entries()) {
        const { offset, length } = mip
        assert.equal(source.compare(output.bytes, offset, offset + length, offset, offset + length),
          0, path + ': unexpected changes in MIP ' + level)
      }
      assert(source.equals(output.bytes), path + ': package changed after quantized no-op')
      assert.equal(output.changedBytes, 0)
      assert.equal(output.changes.length, 0)
      assert.equal(output.paletteChanges.length, 0)
    } else {
      const { offset, length } = levels[0]!
      assert.notEqual(source.compare(output.bytes, offset, offset + length, offset, offset + length),
        0, path + ': block preview differs from build')
      assert.equal(differences(source, output.bytes, [info]), output.changedBytes)
    }
    return
  }
}

function audit(sample: Sample): Result {
  const result: Result = { ...sample, status: 'error', checks: [], transparent: 0 }
  let opening = false
  try {
    const source = copy(sample)
    opening = true
    const pkg = openUtx(basename(sample.path), source)
    opening = false
    for (const format of formats) probe(source, pkg, format, result)
    assert.equal(hash(source), sample.sha256, 'Source buffer changed')
    result.status = result.checks.length ? 'ok' : 'noSample'
  } catch (error) {
    if (opening && error instanceof UtxError && error.code === 'container') result.status = 'unsupported'
    result.message = error instanceof Error ? error.message : String(error)
  }
  return result
}

const requested = new Set(process.argv.slice(2).map(p => p.replaceAll('\\', '/')))
const jobs = samples.filter(s => !requested.size || requested.has(s.path))
assert(jobs.length && (!requested.size || jobs.length === requested.size), 'Use exact paths from snapshot')
assert.equal(new Set(jobs.map(s => s.path.toLowerCase())).size, jobs.length, 'Duplicate fixtures')
const totals = { ok: 0, noSample: 0, unsupported: 0, error: 0, transparent: 0, unchangedLowerLevels: 0 }
const tested = { DXT1: 0, DXT3: 0, DXT5: 0 }
const unchanged = { DXT1: 0, DXT3: 0, DXT5: 0 }
const results = jobs.map((sample, index) => {
  const result = audit(sample)
  totals[result.status]++
  totals.transparent += result.transparent
  if (result.status === 'error') console.error(result.path, result.checks.at(-1), result.message)
  if (result.status === 'ok') for (const check of result.checks) {
    tested[check.format]++
    if (!check.blocks) {
      unchanged[check.format]++
      totals.unchangedLowerLevels += check.levels - 1
    }
  }
  if (requested.size) console.log(result)
  else if ((index + 1) % 100 === 0) console.log(index + 1, '/', jobs.length)
  return result
})
console.log({ totals, tested, unchanged })
if (!requested.size) writeAudit('mip', results)
if (totals.error || (!requested.size && formats.some(f => !unchanged[f]))) process.exitCode = 1
