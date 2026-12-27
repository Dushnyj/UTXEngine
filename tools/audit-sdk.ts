import assert from 'node:assert/strict'
import { availableParallelism, freemem } from 'node:os'
import { basename } from 'node:path'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { createWorkspace, parseRecipe, serializeRecipe, SdkError, type Asset, type Operation, type Recipe } from '../src/sdk/index.ts'
import { defaults } from '../src/graphics/index.ts'
import { exportPng } from '../src/transfer/index.ts'
import { openUtx, type TextureInfo, type UtxPackage } from '../src/utx/index.ts'
import { copy, differences, hash, options, samples, selection, writeAudit, type Sample } from './local-audit.ts'

type Result = Sample & {
  status: 'ok' | 'unsupported' | 'error'
  textures: number; addresses: number; targets: number; operations: number; previews: number; external: number
  changedBytes: number; changedMips: number; formats: string[]
  outputSha256?: string; message?: string
}
const readers = samples.map(s => ({ path: s.path, sha256: s.sha256, read: () => copy(s) }))

function document(file: string, pkg: UtxPackage, selected: readonly TextureInfo[]): Recipe {
  const assets: Asset[] = [
    { id: 'frame', kind: 'template', template: { version: 1, layers: [
      { ...defaults, kind: 'frame', thickness: 5, inset: 0, color: '#b572cc' },
    ] } },
    { id: 'cell', kind: 'template', template: { version: 2, layers: [
      { ...defaults, kind: 'region', rect: { x: 0, y: 0, width: 1, height: 1, mask: Uint8Array.of(255) },
        template: { version: 2, layers: [{ ...defaults, kind: 'fill', color: '#46bcf0' }] } },
    ] } },
  ]
  const png = new Set<string>()
  const operations: Operation[] = []
  for (const [i, info] of selected.entries()) {
    const target = { file, texture: info.path, level: 0 }
    if (!png.has(info.format)) {
      png.add(info.format)
      assets.push({ kind: 'png', id: info.format, png: exportPng(pkg, info.path), smooth: false, fit: 'exact' })
      operations.push({ ...target, id: 'replace:' + i, asset: info.format })
    }
    operations.push({ ...target, id: 'frame:' + i, asset: 'frame' }, { ...target, id: 'cell:' + i, asset: 'cell' })
    if (info.levels.length > 1) operations.push({ ...target, id: 'mip:' + i, level: 1, asset: 'cell' })
  }
  return { version: 1, operations, assets }
}

async function audit(sample: Sample): Promise<Result> {
  const result: Result = { ...sample, status: 'error', textures: 0, addresses: 0, targets: 0, operations: 0, previews: 0,
    external: 0, changedBytes: 0, changedMips: 0, formats: [] }
  try {
    const source = copy(sample)
    const file = sample.path
    const sdk = createWorkspace([{ path: file, bytes: source }, ...readers.filter(r => r.path !== file)])
    const pkg = await sdk.open(file)
    result.textures = pkg.textures.length
    const selected = [...selection(pkg)]
    for (const t of pkg.textures) if ((/[/\\]| $/.test(t.path)) && !selected.includes(t)) selected.push(t)
    const external = pkg.textures.find(t => t.palette && 'external' in t.palette)
    if (external && !selected.includes(external)) selected.push(external)
    result.external = Number(!!external)
    result.targets = selected.length
    result.formats = [...new Set(selected.map(t => t.format))]
    const draft = document(file, pkg, selected)
    // Validate every real address, including slashes and trailing spaces inside object names.
    // This roundtrip is not a claim that every address was edited.
    const addresses = pkg.textures.flatMap((t, i) => t.levels.map((_, level) => ({
      file, texture: t.path, level, asset: 'frame', id: i + ':' + level,
    })))
    for (let i = 0; i < addresses.length; i += 10000) {
      const operations = addresses.slice(i, i + 10000)
      const text = serializeRecipe({ version: 1, assets: [draft.assets[0]!], operations })
      assert.deepEqual(parseRecipe(text).operations, operations)
    }
    result.addresses = addresses.length
    const check = await sdk.preflight(draft)
    assert(check.pinned, JSON.stringify(check.report.diagnostics.slice(0, 3)))
    const pinned = parseRecipe(serializeRecipe(check.pinned))
    result.operations = pinned.operations.length
    assert(pinned.operations.every(op => op.expected?.packageSha256 === sample.sha256))
    const preview = await sdk.preview(pinned)
    assert(preview.report.ok, JSON.stringify(preview.report.diagnostics.slice(0, 3)))
    result.previews = preview.previews.length
    assert.equal(result.previews, selected.reduce((n, t) => n + Math.min(2, t.levels.length), 0))
    const built = await sdk.build(pinned, { mode: 'atomic' })
    assert(built.report.ok && built.report.operations.every(op => op.status === 'built'))
    assert.equal(built.outputs.length, 1)
    const output = built.outputs[0]!
    assert.equal(output.path, file)
    const record = built.report.packages[0]!
    result.outputSha256 = hash(output.bytes)
    assert.equal(record.outputSha256, result.outputSha256)
    result.changedBytes = differences(source, output.bytes, selected)
    result.changedMips = record.changes!.length
    assert.equal(record.changedBytes, result.changedBytes)
    const reopened = openUtx(basename(file), output.bytes, options)
    assert.deepEqual(reopened.textures, pkg.textures)
    assert.deepEqual(reopened.palettes, pkg.palettes)
    for (const p of preview.previews) {
      assert.deepEqual(p.before, pkg.pixels(p.texture, p.level))
      assert.deepEqual(p.after, reopened.pixels(p.texture, p.level))
    }
    let count = 0
    for await (const repeated of sdk.buildEach(pinned)) {
      assert(repeated.report.ok)
      assert.equal(Buffer.compare(output.bytes, repeated.outputs[0]!.bytes), 0)
      count++
    }
    assert.equal(count, 1)
    assert.equal(hash(source), sample.sha256)
    result.status = 'ok'
  } catch (error) {
    if (error instanceof SdkError && error.diagnostic.code === 'unsupported-container' && !result.textures) {
      result.status = 'unsupported'
    }
    result.message = error instanceof Error ? error.message : String(error)
  }
  return result
}

if (!isMainThread) {
  for (const sample of workerData as Sample[]) parentPort!.postMessage(await audit(sample))
} else {
  const requested = new Set(process.argv.slice(2).map(p => p.replaceAll('\\', '/')))
  const jobs = samples.filter(s => !requested.size || requested.has(s.path))
  assert(jobs.length && (!requested.size || jobs.length === requested.size), 'Use exact paths from snapshot')
  const count = Math.max(1, Math.min(jobs.length, 3, availableParallelism(), Math.floor(freemem() / (2 * 1024 ** 3))))
  const results: Result[] = []
  const totals = { ok: 0, unsupported: 0, error: 0, textures: 0, addresses: 0, targets: 0, previews: 0,
    operations: 0, changedMips: 0, changedBytes: 0, external: 0 }
  console.log(count, 'workers;', jobs.length, 'packages pending')
  await Promise.all(Array.from({ length: count }, (_, n) => new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: jobs.filter((_, i) => i % count === n) })
    worker.on('error', reject)
    worker.on('exit', code => code ? reject(new Error('Worker exited: ' + code)) : resolve())
    worker.on('message', (r: Result) => {
      results.push(r)
      totals[r.status]++
      for (const k of ['textures','addresses','targets','operations','previews','changedMips','changedBytes','external'] as const) {
        totals[k] += r[k]
      }
      if (r.status === 'error') console.error(r.path, r.message)
      if (results.length % 50 === 0) console.log(results.length + '/' + jobs.length, 'errors:', totals.error)
    })
  })))
  assert.equal(results.length, jobs.length)
  assert.equal(new Set(results.map(s => s.path.toLowerCase())).size, jobs.length)
  console.log(totals)
  if (!requested.size) writeAudit('sdk', results)
  if (totals.error) process.exitCode = 1
}
