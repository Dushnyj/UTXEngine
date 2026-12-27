import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openUtx, UtxError, type TextureInfo, type UtxPackage } from '../src/utx/index.ts'

type Sample = { path: string; bytes: number; sha256: string }
interface Result extends Sample {
  status: 'ok' | 'noDxt1' | 'transparent' | 'unsupported' | 'error'
  stage: 'source' | 'open' | 'select' | 'erase' | 'threshold' | 'done'
  dxt1?: number
  withMips?: number
  object?: string
  levels?: number
  erasedPixels?: number
  eraseBytes?: number
  thresholdBytes?: number
  thresholdLevels?: number
  message?: string
}

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const folder = join(root, 'fixtures/local/Scryde')
const manifest = join(root, 'fixtures/local/snapshot.json')
for (const path of [folder, manifest]) assert.equal(realpathSync(path), path, 'Expected a local snapshot')
const samples: Sample[] = JSON.parse(readFileSync(manifest, 'utf8'))
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function copy(sample: Sample) {
  assert(/^[^/\\:]+\/[^/\\:]+\.utx$/i.test(sample.path) && !sample.path.startsWith('../'), 'Invalid fixture name')
  const path = join(folder, sample.path)
  assert.equal(realpathSync(path), path, 'Unexpected fixture path')
  const bytes = readFileSync(path)
  assert.equal(bytes.length, sample.bytes, 'Snapshot size mismatch')
  assert.equal(hash(bytes), sample.sha256, 'Snapshot SHA-256 mismatch')
  return bytes
}

// Take one small, nonempty example per package, preferring multiple levels.
function representative(pkg: UtxPackage, candidates: TextureInfo[]) {
  candidates.sort((a, b) => Number(a.levels.length === 1) - Number(b.levels.length === 1)
    || a.width * a.height - b.width * b.height)
  for (const info of candidates) {
    const image = pkg.pixels(info.path)
    for (let i = 3; i < image.rgba.length; i += 4) {
      if (image.rgba[i] === 255) return { info, image, first: i }
    }
  }
  return undefined
}

function audit(sample: Sample): Result {
  const result: Result = { ...sample, status: 'error', stage: 'source' }
  try {
    const source = copy(sample)
    result.stage = 'open'
    const pkg = openUtx(basename(sample.path), source)
    result.stage = 'select'
    const candidates = pkg.textures.filter(t => t.format === 'DXT1')
    result.dxt1 = candidates.length
    result.withMips = candidates.filter(t => t.levels.length > 1).length
    const selected = representative(pkg, candidates)
    if (!selected) return { ...result, status: candidates.length ? 'transparent' : 'noDxt1', stage: 'done' }
    const { info, image, first } = selected
    const { path, levels } = info
    result.object = path
    result.levels = levels.length

    // A 30% eraser changes the RGBA input, but not BC1's one-bit coverage.
    // Compare the entire original package, not just the encoder's change list.
    result.stage = 'erase'
    const rgba = image.rgba.slice()
    let erased = 0
    for (let i = first; i < Math.min(rgba.length, first + 64 * 4); i += 4) {
      if (rgba[i] !== 255) continue
      rgba[i] = Math.round(rgba[i]! * .7)
      erased++
    }
    result.erasedPixels = erased
    assert(erased > 0)
    const edit = { path, image: { ...image, rgba } }
    const unchanged = pkg.build([edit])
    result.eraseBytes = unchanged.changedBytes
    assert(source.equals(unchanged.bytes), 'Mask-preserving erase changed package bytes')
    assert.equal(unchanged.changedBytes, 0)
    assert.equal(unchanged.changes.length, 0)
    assert.equal(unchanged.paletteChanges.length, 0)
    assert.equal(Buffer.compare(pkg.preview(edit).rgba, image.rgba), 0, 'Erase changed preview')

    // Positive control: cross the cutoff at exactly one texel. The reopened
    // base mask must change there and nowhere else, even in the same BC1 block.
    result.stage = 'threshold'
    rgba[first] = 127
    const changed = pkg.build([edit])
    result.thresholdBytes = changed.changedBytes
    result.thresholdLevels = changed.changes.length
    assert(changed.changedBytes > 0 && !source.equals(changed.bytes), 'Threshold edit had no effect')
    assert.equal(changed.bytes.length, source.length)
    assert.equal(changed.paletteChanges.length, 0)
    assert(changed.changes.some(c => c.level === 0 && c.path === path))
    let end = 0
    for (const { offset, length } of levels) {
      assert(offset >= end && offset + length <= source.length)
      assert.equal(source.compare(changed.bytes, end, offset, end, offset), 0, 'Unexpected change outside mip data')
      end = offset + length
    }
    assert.equal(source.compare(changed.bytes, end, source.length, end, source.length), 0, 'Unexpected trailing change')
    const actual = openUtx(pkg.filename, changed.bytes).pixels(path)
    assert.equal(Buffer.compare(pkg.preview(edit).rgba, actual.rgba), 0, 'Threshold preview disagrees with export')
    for (let i = 3; i < actual.rgba.length; i += 4) {
      assert.equal(actual.rgba[i], i === first ? 0 : image.rgba[i], 'Unexpected reopened mask')
    }
    assert.equal(hash(source), sample.sha256, 'Input buffer changed')
    result.status = 'ok'
    result.stage = 'done'
  } catch (error) {
    if (result.stage === 'open' && error instanceof UtxError && error.code === 'container') result.status = 'unsupported'
    result.message = error instanceof Error ? error.message : String(error)
  }
  return result
}

const requested = new Set(process.argv.slice(2).map(p => p.replaceAll('\\', '/')))
const jobs = samples.filter(s => !requested.size || requested.has(s.path))
assert(jobs.length && (!requested.size || jobs.length === requested.size), 'Use exact paths from snapshot')
assert.equal(new Set(jobs.map(s => s.path.toLowerCase())).size, jobs.length, 'Duplicate fixtures')
const counts = { ok: 0, noDxt1: 0, transparent: 0, unsupported: 0, error: 0, withMips: 0, levels: 0, erasedPixels: 0 }
const results = jobs.map((sample, index) => {
  const r = audit(sample)
  counts[r.status]++
  if (r.status === 'ok') {
    counts.withMips += Number(r.levels! > 1)
    counts.levels += r.levels!
    counts.erasedPixels += r.erasedPixels!
  }
  if (r.status === 'error') console.error(r.path, r.stage, r.object, r.message)
  if ((index + 1) % 100 === 0 || index + 1 === jobs.length) console.log((index + 1) + '/' + jobs.length, counts)
  return r
})
if (!requested.size) {
  const reports = join(root, 'reports')
  mkdirSync(reports, { recursive: true })
  assert.equal(realpathSync(reports), reports)
  const report = join(reports, 'dxt1.jsonl')
  if (existsSync(report)) {
    const current = lstatSync(report)
    assert.equal(realpathSync(report), report)
    assert(current.isFile() && current.nlink === 1, 'Expected a regular local report')
  }
  writeFileSync(report, results.map(r => JSON.stringify(r)).join('\n') + '\n')
  console.log(report)
}
if (counts.error || (!requested.size && !counts.withMips)) process.exitCode = 1
