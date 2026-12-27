import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableParallelism, freemem } from 'node:os'
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import {
  openUtx, readPalette, UtxError, type OpenOptions, type TextureEdit,
  type TextureFormat, type TextureInfo, type UtxPackage,
} from '../src/utx/index.ts'
import { encode } from 'fast-png'
import { exportPng, importPng } from '../src/transfer/index.ts'

type Sample = { path: string; bytes: number; sha256: string }
type Image = TextureEdit['image']
interface Result extends Sample {
  status: 'ok' | 'unsupported' | 'error'
  stage: 'source' | 'open' | 'png' | 'batch' | 'verify' | 'done'
  object?: string
  message?: string
  textures: number
  pngs: number
  pngBytes: number
  pixels: number
  formats: Partial<Record<TextureFormat, number>>
  replacements: { path: string; format: TextureFormat }[]
  changedBytes: number
  changedMips: number
}

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const local = join(root, 'fixtures/local')
const folder = join(local, 'Scryde')
const manifest = join(local, 'snapshot.json')
for (const path of [local, folder, manifest]) assert.equal(realpathSync(path), path, 'Expected a local snapshot')
const snapshot: Sample[] = JSON.parse(readFileSync(manifest, 'utf8'))
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

function readCopy(sample: Sample) {
  assert(/^[^/\\:]+\/[^/\\:]+\.utx$/i.test(sample.path) && !sample.path.startsWith('../'), 'Invalid snapshot path')
  const path = join(folder, sample.path)
  assert.equal(realpathSync(path), path, 'Fixture links not allowed')
  const bytes = readFileSync(path)
  assert.equal(bytes.length, sample.bytes, 'Snapshot size mismatch')
  assert.equal(hash(bytes), sample.sha256, 'Snapshot hash mismatch')
  return bytes
}

function samples(image: Image) {
  if ('rgba' in image) return image.rgba
  return image.format === 'G16' ? image.values : image.indices
}

function compare(a: Image, b: Image, reason: string) {
  assert.equal(a.width, b.width, reason + ': width')
  assert.equal(a.height, b.height, reason + ': height')
  assert.equal('format' in a ? a.format : 'RGBA8', 'format' in b ? b.format : 'RGBA8', reason + ': representation')
  const x = samples(a), y = samples(b)
  assert.equal(x.byteLength, y.byteLength, reason + ': byte count')
  assert.equal(Buffer.compare(Buffer.from(x.buffer, x.byteOffset, x.byteLength),
    Buffer.from(y.buffer, y.byteOffset, y.byteLength)), 0, reason + ': samples')
}

function read(pkg: UtxPackage, info: TextureInfo): Image {
  return info.format === 'G16' || info.format === 'P8' ? pkg.native(info.path) : pkg.pixels(info.path)
}

function roundTrip(pkg: UtxPackage, info: TextureInfo, result: Result) {
  const { path, format, width, height } = info
  const png = exportPng(pkg, path)
  assert.equal(Buffer.compare(png.subarray(0, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)), 0, 'PNG signature')
  assert.equal(png[24], format === 'G16' ? 16 : 8, 'Wrong bit depth')
  assert.equal(png[25], format === 'G16' ? 0 : format === 'P8' ? 3 : 6, 'Wrong colour type')
  const imported = importPng(png, pkg, path)
  compare(read(pkg, info), imported, 'PNG round trip')
  result.pngs++
  result.pngBytes += png.length
  result.pixels += width * height
  result.formats[format] = (result.formats[format] ?? 0) + 1
}

function replace(pkg: UtxPackage, { path }: TextureInfo): TextureEdit {
  const image = importPng(exportPng(pkg, path), pkg, path)
  if ('format' in image) {
    // Both changes can be invisible in RGBA: do not convert the native representation.
    const data = samples(image)
    data[0] = data[0]! ^ 1
    return { path, image }
  }
  const { width, height, rgba } = image
  const value = rgba[0]! >= 128 ? 0 : 255
  for (let y = 0; y < Math.min(4, height); y++) {
    for (let x = 0; x < Math.min(4, width); x++) rgba.set([value, value, value, 255], 4 * (y * width + x))
  }
  // Simulate an external editor: the modified pixels must actually pass through PNG.
  const edited = importPng(encode({ width, height, data: rgba, channels: 4, depth: 8 }), pkg, path)
  compare(image, edited, 'Edited PNG input')
  return { path, image: edited }
}

function batch(pkg: UtxPackage, options: OpenOptions, original: Buffer, targets: TextureInfo[], result: Result) {
  result.stage = 'batch'
  const edits = targets.map(t => replace(pkg, t))
  const output = pkg.build(edits)
  result.stage = 'verify'
  assert.equal(hash(original), result.sha256, 'Input changed')
  assert.equal(output.bytes.length, original.length, 'Resized package')
  assert.equal(output.paletteChanges.length, 0)
  const reopened = openUtx(pkg.filename, output.bytes, options)
  assert.deepEqual(reopened.textures, pkg.textures)
  assert.deepEqual(reopened.palettes, pkg.palettes)

  // Compute the allowed write set from the source directory, not the output's own claims.
  const spans = targets.flatMap(t => t.levels).sort((a, b) => a.offset - b.offset)
  let end = 0
  for (const { offset, length } of spans) {
    assert(offset >= end && length > 0 && offset + length <= original.length)
    assert.equal(original.compare(output.bytes, end, offset, end, offset), 0, 'Changed data outside replacement')
    end = offset + length
    for (let i = offset; i < end; i++) if (original[i] !== output.bytes[i]) result.changedBytes++
  }
  assert.equal(original.compare(output.bytes, end, original.length, end, original.length), 0, 'Changed trailing data')
  assert.equal(result.changedBytes, output.changedBytes)
  result.changedMips = output.changes.length
  for (const [i, info] of targets.entries()) {
    result.object = info.path
    const edit = edits[i]!
    const top = info.levels[0]!
    assert.notEqual(original.compare(output.bytes, top.offset, top.offset + top.length,
      top.offset, top.offset + top.length), 0, 'Missing top-level change')
    const expected = 'rgba' in edit.image ? pkg.preview(edit) : edit.image
    compare(expected, read(reopened, info), 'Reopened replacement')
    compare(expected, importPng(exportPng(reopened, info.path), reopened, info.path), 'Re-export of batch result')
    result.replacements.push({ path: info.path, format: info.format })
  }
}

function audit(sample: Sample) {
  const result: Result = {
    ...sample, status: 'error', stage: 'source', textures: 0, pngs: 0, pngBytes: 0, pixels: 0,
    formats: {}, replacements: [], changedBytes: 0, changedMips: 0,
  }
  try {
    const bytes = readCopy(sample)
    result.stage = 'open'
    const palettes = new Map<string, Uint8Array>()
    const options: OpenOptions = {
      resolvePalette(link) {
        const owner = link.packageName.toLowerCase() + '.utx'
        const key = owner + ':' + link.path
        const cached = palettes.get(key)
        if (cached) return cached
        const matches = snapshot.filter(s => basename(s.path).toLowerCase() === owner)
        assert.equal(matches.length, 1, 'Expected exactly one owner for ' + key)
        const dependency = matches[0]!
        const colors = readPalette(basename(dependency.path), readCopy(dependency), link.path)
        palettes.set(key, colors)
        return colors
      },
    }
    const name = basename(sample.path)
    // Unknown containers are rejected by the package header check before texture access.
    const pkg = openUtx(name, bytes, options)
    result.textures = pkg.textures.length
    result.stage = 'png'
    const selected = new Map<TextureFormat, TextureInfo>()
    for (const info of pkg.textures) {
      result.object = info.path
      roundTrip(pkg, info, result)
      const old = selected.get(info.format)
      if (!old || old.width * old.height > info.width * info.height) selected.set(info.format, info)
    }
    batch(pkg, options, bytes, [...selected.values()], result)
    delete result.object
    result.stage = 'done'
    result.status = 'ok'
  } catch (error) {
    if (result.stage === 'open' && error instanceof UtxError && error.code === 'container') result.status = 'unsupported'
    result.message = error instanceof Error ? error.message : String(error)
  }
  return result
}

if (isMainThread) {
  const requested = new Set(process.argv.slice(2).map(p => p.replaceAll('\\', '/')))
  const jobs = snapshot.filter(s => !requested.size || requested.has(s.path))
  assert(jobs.length && (!requested.size || jobs.length === requested.size), 'Use exact fixture paths from snapshot')
  assert.equal(new Set(jobs.map(s => s.path.toLowerCase())).size, jobs.length, 'Duplicate fixtures')
  const reports = join(root, 'reports')
  mkdirSync(reports, { recursive: true })
  assert.equal(realpathSync(reports), reports)
  const report = join(reports, 'transfer.jsonl')
  if (!requested.size) {
    if (existsSync(report)) {
      const current = lstatSync(report)
      assert.equal(realpathSync(report), report)
      assert(current.isFile() && current.nlink === 1, 'Expected a regular local report')
    }
    writeFileSync(report, '')
  }
  const counts = { ok: 0, unsupported: 0, error: 0, textures: 0, pngs: 0, pngBytes: 0, pixels: 0, edits: 0, mips: 0 }
  let completed = 0
  let nextIndex = 0
  // Keep the pool small: each worker temporarily owns source, rebuilt and reopened packages.
  const limit = Math.max(1, Math.min(5, Math.floor(freemem() / (1024 ** 3))))
  const workers = Array.from({ length: Math.min(limit, availableParallelism(), jobs.length) }, () =>
    new Worker(new URL(import.meta.url)))
  console.log(workers.length, 'workers;', jobs.length, 'packages pending')
  try {
    await Promise.all(workers.map(worker => new Promise<void>((resolve, reject) => {
      function dispatch() {
        const next = jobs[nextIndex++]
        if (next) worker.postMessage(next)
        else resolve()
      }
      worker.on('error', reject)
      worker.on('message', (r: Result) => {
        if (!requested.size) appendFileSync(report, JSON.stringify(r) + '\n')
        counts[r.status]++
        counts.pngs += r.pngs
        counts.textures += r.textures
        counts.pngBytes += r.pngBytes
        counts.pixels += r.pixels
        counts.edits += r.replacements.length
        counts.mips += r.changedMips
        if (r.status === 'error') console.error(r.path, r.stage, r.object, r.message)
        completed++
        if (completed % 50 === 0 || completed === jobs.length) console.log(completed + '/' + jobs.length, counts)
        dispatch()
      })
      dispatch()
    })))
  } finally { await Promise.all(workers.map(w => w.terminate())) }
  assert.equal(completed, jobs.length, 'Incomplete run')
  if (counts.error || counts.pngs !== counts.textures) process.exitCode = 1
} else {
  parentPort!.on('message', (sample: Sample) => parentPort!.postMessage(audit(sample)))
}
