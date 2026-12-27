import assert from 'node:assert/strict'
import { availableParallelism, freemem } from 'node:os'
import { basename } from 'node:path'
import { copy, differences, hash, options, samples, selection, writeAudit, type Sample } from './local-audit.ts'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import {
  openUtx, UtxError, type TextureFormat, type TextureInfo, type UtxPackage,
} from '../src/utx/index.ts'
import {
  appendStroke, beginRaster, blank, cloneSurface, compose, crop, defaults, liveStroke, parseTemplate,
  projectRaster, serialize, startStroke, transform, type Rect, type Stroke, type Surface, type Template,
} from '../src/graphics/index.ts'

const document: Template = {
  version: 1,
  layers: [
    { kind: 'adjust', visible: true, opacity: 80, blend: 'normal', brightness: 5, contrast: 10, saturation: 22, hue: 14 },
    { kind: 'frame', visible: true, opacity: 100, blend: 'normal', thickness: 4, inset: 0, color: '#bc65ea' },
    { kind: 'stroke', visible: true, opacity: 85, blend: 'screen', size: 6, color: '#9bf3dc', erase: false,
      points: [[60, 75], [70, 85], [84, 64]] },
  ],
}
const template = parseTemplate(serialize(document))
assert.deepEqual(template, document)

const graphicsStats = () => ({
  tested: 0, modified: 0, changedMips: 0, changedBytes: 0, untouchedBlocks: 0, untouchedPixels: 0,
})
interface Result extends Sample {
  status: 'ok' | 'unchanged' | 'unsupported' | 'error'
  stage: 'source' | 'open' | 'compose' | 'build' | 'verify' | 'graphics2' | 'done'
  message?: string
  object?: string
  textures: number
  formats: Partial<Record<TextureFormat, number>>
  paths: string[]
  unchanged: string[]
  changedMips: number
  changedBytes: number
  graphics2: ReturnType<typeof graphicsStats>
}

function baseImage(pkg: UtxPackage, info: TextureInfo) {
  if (info.format !== 'G16') return pkg.pixels(info.path)
  const native = pkg.native(info.path)
  assert(native.format === 'G16')
  return native
}

function render(pkg: UtxPackage, info: TextureInfo) {
  const source = baseImage(pkg, info)
  const live = compose(source, { version: 1, layers: template.layers.slice(0, -1) })
  const pixels = 'rgba' in live ? live : pkg.pixels(info.path)
  const heights = 'values' in live ? live.values : undefined
  const project = () => {
    if (!heights) return
    for (let i = 0; i < heights.length; i++) {
      const shade = Math.round(heights[i]! / 257)
      pixels.rgba[4 * i] = pixels.rgba[4 * i + 1] = pixels.rgba[4 * i + 2] = shade
    }
  }
  project()
  function draw(stroke: Stroke) {
    const layer: Stroke = { ...stroke, points: [] }
    const update = liveStroke(layer, pixels, heights)
    for (const point of stroke.points) {
      layer.points.push(point)
      update()
    }
    if (heights) {
      const displayed = pixels.rgba.slice()
      project()
      assert.equal(Buffer.compare(displayed, pixels.rgba), 0, 'Live G16 projection differs')
    }
  }
  const brush = template.layers.at(-1)!
  assert(brush.kind === 'stroke')
  draw(brush)
  const image = compose(source, template)
  assert.deepEqual(live, image, 'Live brush differs from replay')
  const erase: Stroke = { ...brush, erase: true, opacity: 30, points: [[20,40], [80,40], [20,40]] }
  draw(erase)
  assert.deepEqual(live, compose(image, { version: 1, layers: [erase] }), 'Live eraser differs from replay')
  return image
}

// Use the UI history path to accumulate many strokes in a single paint layer.
// The final eraser exposes the rotated patch at the upper-left texel.
function rasterLayer() {
  let doc: Template = { version: 2, layers: [] }
  const dab: Stroke = { ...defaults, kind: 'stroke', color: '#ef7931', size: 1, erase: false, points: [[0, 0]] }
  for (let i = 0; i < 32; i++) {
    const y = i * 3
    doc = appendStroke(doc, doc.layers.length - 1, {
      ...dab, points: [[10, y], [55, 96 - y]], color: i % 2 ? '#34aaff' : '#f15487', opacity: 72,
    })
  }
  doc = appendStroke(doc, 0, dab)
  doc = appendStroke(doc, 0, { ...dab, erase: true })
  const layer = doc.layers[0]
  assert(doc.layers.length === 1 && layer?.kind === 'raster' && layer.mode === 'paint' && layer.strokes.length === 34)
  return layer
}
const paint = rasterLayer()

// Derive the permitted MIP0 writes from the independently projected cell, not
// the encoder or its change list. Even unchanged units inside the cell are guarded.
function touchedUnits(info: TextureInfo, rect: Rect, before: Surface, after: Surface) {
  const side = info.format.startsWith('DXT') ? 4 : 1
  const stride = Math.ceil(info.width / side)
  const units = new Set<number>()
  const original = 'rgba' in before ? before.rgba : before.values
  const edited = 'rgba' in after ? after.rgba : after.values
  const channels = 'rgba' in before ? 4 : 1
  for (let y = 0; y < rect.height; y++) for (let x = 0; x < rect.width; x++) {
    const start = (y * rect.width + x) * channels
    for (let i = start; i < start + channels; i++) {
      if (original[i] === edited[i]) continue
      units.add(Math.floor((y + rect.y) / side) * stride + Math.floor((x + rect.x) / side))
      break
    }
  }
  return [...units].sort((a, b) => a - b)
}

function atlas(pkg: UtxPackage, info: TextureInfo) {
  const source = baseImage(pkg, info)
  const side = Math.min(13, Math.ceil(Math.min(info.width, info.height) / 3))
  const rect = { x: Math.floor((info.width - side) / 3), y: Math.floor((info.height - side) / 3),
    width: side, height: side }
  const cell = crop(source, rect)
  const rotated = transform(cell, side, side, 90, false, false, false)
  const patch = { ...blank('retouch'), patch: { x: 0, y: 0, image: rotated } }
  const doc: Template = { version: 2, layers: [
    { ...defaults, kind: 'region', rect, template: { version: 2, layers: [patch, paint] } },
  ] }
  const saved = parseTemplate(serialize(doc))
  assert.deepEqual(saved, doc, 'Atlas template roundtrip differs')
  const image = compose(source, saved)
  const live = cloneSurface(rotated)
  const state = beginRaster(rotated, paint)
  const project = projectRaster(live, state, paint)
  for (const stroke of paint.strokes) {
    const add = startStroke(state.ink, stroke, project)
    stroke.points.forEach(add)
  }
  assert.deepEqual(crop(image, rect), live, 'Atlas replay differs from live painting')
  const corner = { x: 0, y: 0, width: 1, height: 1 }
  assert.deepEqual(crop(live, corner), crop(cell, { ...corner, y: side - 1 }), 'Eraser lost the rotated texel')
  return { path: info.path, image, touched: touchedUnits(info, rect, cell, live) }
}

function verifyUntouched(source: Buffer, output: Uint8Array, info: TextureInfo, touched: number[],
  stats: Result['graphics2']) {
  const { offset, length } = info.levels[0]!
  const bytes = { DXT1: 8, DXT3: 16, DXT5: 16, P8: 1, G16: 2, RGBA8: 4 }[info.format]
  const end = offset + length
  let cursor = offset
  for (const unit of touched) {
    const at = offset + unit * bytes
    assert(cursor <= at && at + bytes <= end, 'Invalid MIP0 unit')
    assert.equal(source.compare(output, cursor, at, cursor, at), 0, 'Unrelated MIP0 bytes changed')
    cursor = at + bytes
  }
  assert.equal(source.compare(output, cursor, end, cursor, end), 0, 'Unrelated trailing MIP0 bytes changed')
  const count = length / bytes - touched.length
  if (info.format.startsWith('DXT')) stats.untouchedBlocks += count
  else stats.untouchedPixels += count
}

// Build the two versions independently from the original snapshot. Keep the
// established v1 counters comparable with older audit reports.
function batch(source: Buffer, pkg: UtxPackage, selected: readonly TextureInfo[], result: Result, version: 1 | 2) {
  result.stage = version === 1 ? 'compose' : 'graphics2'
  const edits = selected.map(info => {
    result.object = info.path
    if (version === 2) return atlas(pkg, info)
    result.formats[info.format] = (result.formats[info.format] ?? 0) + 1
    return { path: info.path, image: render(pkg, info), touched: undefined }
  })
  delete result.object
  if (version === 1) result.stage = 'build'
  const output = pkg.build(edits)
  if (version === 1) result.stage = 'verify'
  assert.equal(hash(source), result.sha256, 'Input buffer changed')
  assert.equal(output.paletteChanges.length, 0)
  const stats = version === 1 ? result : result.graphics2
  stats.changedBytes = differences(source, output.bytes, selected)
  assert.equal(stats.changedBytes, output.changedBytes, 'Changed byte count')
  stats.changedMips = output.changes.length
  const reopened = openUtx(pkg.filename, output.bytes, options)
  assert.deepEqual(reopened.textures, pkg.textures)
  assert.deepEqual(reopened.palettes, pkg.palettes)
  const changed = new Set(output.changes.map(m => m.path))
  for (const edit of edits) {
    const { path, image, touched } = edit
    result.object = path
    const info = pkg.texture(path)
    const preview = pkg.preview(edit)
    const actual = reopened.pixels(path)
    assert.equal(Buffer.compare(preview.rgba, actual.rgba), 0, 'Preview and encoded pixels disagree')
    if (info.format === 'G16') {
      assert('format' in image && image.format === 'G16', 'G16 downgraded to a preview')
      assert.deepEqual(reopened.native(path), image, 'G16 sample precision lost')
    }
    if (info.format === 'P8') assert.deepEqual(reopened.palette(path), pkg.palette(path))
    if (info.format === 'RGBA8') assert.deepEqual(actual, image)
    if (touched) {
      verifyUntouched(source, output.bytes, info, touched, result.graphics2)
      result.graphics2.tested++
      if (changed.has(path)) result.graphics2.modified++
    } else {
      if (!changed.has(path)) result.unchanged.push(path)
      result.paths.push(path)
    }
  }
  if (version === 1) assert.equal(result.paths.length - result.unchanged.length, changed.size)
  else {
    assert.equal(result.graphics2.tested, result.paths.length)
    assert.equal(result.graphics2.modified, changed.size)
  }
  delete result.object
}

function audit(sample: Sample) {
  const result: Result = {
    ...sample, status: 'error', stage: 'source', textures: 0, formats: {}, paths: [], unchanged: [],
    changedBytes: 0, changedMips: 0, graphics2: graphicsStats(),
  }
  try {
    const source = copy(sample)
    result.stage = 'open'
    const pkg = openUtx(basename(sample.path), source, options)
    result.textures = pkg.textures.length
    const selected = selection(pkg)
    batch(source, pkg, selected, result, 1)
    batch(source, pkg, selected, result, 2)
    result.stage = 'done'
    result.status = result.changedBytes ? 'ok' : 'unchanged'
  } catch (error) {
    if (result.stage === 'open' && error instanceof UtxError && error.code === 'container') result.status = 'unsupported'
    result.message = error instanceof Error ? error.message : String(error)
  }
  return result
}

if (!isMainThread) {
  for (const sample of workerData as Sample[]) parentPort!.postMessage(audit(sample))
} else {
  const requested = new Set(process.argv.slice(2).map(p => p.replaceAll('\\', '/')))
  const jobs = samples.filter(s => !requested.size || requested.has(s.path))
  assert(jobs.length && (!requested.size || jobs.length === requested.size), 'Use exact paths from snapshot')
  assert.equal(new Set(jobs.map(s => s.path.toLowerCase())).size, jobs.length, 'Duplicate fixtures')
  const count = Math.max(1, Math.min(jobs.length, 4, availableParallelism(), Math.floor(freemem() / (1024 ** 3))))
  const results: Result[] = []
  const counts = { ok: 0, unchanged: 0, unsupported: 0, error: 0, tested: 0, modified: 0, batches: 0, mips: 0,
    graphics2: graphicsStats() }
  console.log(count, 'workers;', jobs.length, 'packages pending')
  await Promise.all(Array.from({ length: count }, (_, n) => new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: jobs.filter((_, i) => i % count === n) })
    worker.on('error', reject)
    worker.on('exit', code => code ? reject(new Error('Worker exited: ' + code)) : resolve())
    worker.on('message', (r: Result) => {
      results.push(r)
      counts[r.status]++
      counts.tested += r.paths.length
      counts.modified += r.paths.length - r.unchanged.length
      counts.batches += Number(r.paths.length > 1)
      counts.mips += r.changedMips
      for (const key of Object.keys(r.graphics2) as (keyof Result['graphics2'])[]) {
        counts.graphics2[key] += r.graphics2[key]
      }
      if (r.status === 'error') console.error(r.path, r.stage, r.object, r.message)
      if (results.length % 50 === 0 || results.length === jobs.length) console.log(results.length + '/' + jobs.length, counts)
    })
  })))
  assert.equal(results.length, jobs.length)
  if (!requested.size) writeAudit('editor', results)
  if (counts.error || (!counts.ok && counts.unchanged)) process.exitCode = 1
}
