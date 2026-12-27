import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { acceptFingerprint, createWorkspace, migrateRecipe, parseRecipe, RENDERER_VERSION, SDK_CONTRACT_VERSION,
  serializeRecipe, SdkError, summarizeReport, type Recipe, type Operation } from '../src/sdk/index.ts'
import { buildSnapshot } from '../src/sdk/workspace.ts'
import { renderTarget } from '../src/sdk/operations.ts'
import { compose, defaults, parseTemplate, serialize, validate, type Template } from '../src/graphics/index.ts'
import { exportPng } from '../src/transfer/index.ts'
import { openUtx } from '../src/utx/index.ts'
import { fixture } from './fixture.ts'

const file = 'Textures/Sample.utx'
const first: Operation = { id: 'one', asset: 'fill', file, texture: 'Group.Tile', level: 0 }
const fill: Template = { version: 1, layers: [{ ...defaults, kind: 'fill', opacity: 54, color: '#ce547a' }] }
const frame: Template = { version: 2, layers: [{ ...defaults, kind: 'frame', thickness: 15, inset: 0, color: '#2167f8' }] }
const recipe = (...operations: Operation[]): Recipe => ({
  version: 1, assets: [{ id: 'fill', kind: 'template', template: fill }, { id: 'frame', kind: 'template', template: frame }],
  operations,
})
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

test('SDK snapshots originals; ordered layers flatten once, preview and repeated builds agree', async () => {
  const { bytes, filename } = fixture()
  const original = openUtx(filename, bytes)
  const sdk = createWorkspace([{ path: file, bytes }])
  const digest = hash(bytes)
  bytes.fill(0)
  const plan = recipe(first, { ...first, id: 'two', file: 'textures\\sample.utx', asset: 'frame', texture: 'group.tile' })
  const check = await sdk.preflight(plan)
  assert(check.pinned)
  assert.equal(check.pinned.operations[1]!.expected!.packageSha256, digest)
  const saved = parseRecipe(serializeRecipe(check.pinned))
  assert.deepEqual(saved, check.pinned)
  const { report, outputs } = await sdk.build(saved)
  assert.equal(report.ok, true)
  assert.equal(outputs.length, 1)
  assert.equal(outputs[0]!.path, file)
  const path = first.texture
  const image = compose(compose(original.pixels(path), fill), frame)
  const expected = original.build([{ path, image }])
  assert.deepEqual(outputs[0]!.bytes, expected.bytes)
  assert.equal(report.packages[0]!.outputSha256, hash(expected.bytes))
  const preview = await sdk.preview(saved)
  assert.equal(preview.previews.length, 1)
  assert.deepEqual(preview.previews[0]!.after, openUtx(filename, expected.bytes).pixels(path))
  assert.deepEqual(preview.previews[0]!.before, original.pixels(path))
  outputs[0]!.bytes.fill(0)
  assert.deepEqual((await sdk.build(saved)).outputs[0]!.bytes, expected.bytes)
  const disabled = await sdk.build(recipe({ ...first, enabled: false }))
  assert.equal(disabled.report.operations[0]!.status, 'disabled')
  assert.equal(hash(disabled.outputs[0]!.bytes), digest)
})

test('content pins cover generated child levels, not unrelated data; mismatches do not auto-rebind', async () => {
  const { bytes, offsets } = fixture()
  const original = createWorkspace([{ path: file, bytes }])
  const { pinned } = await original.preflight(recipe(first))
  assert(pinned)
  bytes[offsets[2]!]! ^= 1
  const unrelated = await createWorkspace([{ path: file, bytes }]).build(pinned)
  assert(unrelated.report.ok)
  assert.equal(unrelated.report.diagnostics[0]!.code, 'package-changed')
  bytes[offsets[1]!]! ^= 1
  const updated = createWorkspace([{ path: file, bytes }])
  const check = await updated.preflight(pinned)
  assert.equal(check.pinned, null)
  assert.equal(check.report.diagnostics[0]!.code, 'content-changed')
  assert.equal((await updated.build(pinned)).outputs.length, 0)
  const expected = pinned.operations[0]!.expected!
  for (const [patch, code] of [
    [{ format: 'G16' }, 'format-changed'], [{ levels: 3 }, 'mips-changed'], [{ width: 16 }, 'size-changed'],
  ] as const) {
    const { report } = await original.preflight(recipe({ ...first, expected: { ...expected, ...patch } }))
    assert.equal(report.diagnostics[0]!.code, code)
  }
  assert((await original.preflight(recipe({
    ...first, allowResize: true, expected: { ...expected, width: 16 },
  }))).report.ok)
})

test('package transactions isolate failures, distinguish exact paths, and support atomic release', async () => {
  const { bytes } = fixture()
  const other = 'Alt/Sample.utx'
  const sdk = createWorkspace([{ path: file, bytes }, { path: other, bytes }])
  const plan = recipe(first, { ...first, id: 'missing', texture: 'Tile' }, { ...first, id: 'ok', file: other },
    { ...first, id: 'bad-mip', level: 9 }, { ...first, id: 'absent', file: 'Sample.utx' })
  const { report, outputs } = await sdk.build(plan)
  assert(!report.ok)
  assert.deepEqual(outputs.map(x => x.path), [other])
  assert.deepEqual(report.operations.map(x => x.status), ['blocked', 'failed', 'built', 'failed', 'failed'])
  assert.deepEqual(report.diagnostics.map(d => d.code), ['texture-missing', 'mip-missing', 'file-missing'])
  assert.equal(report.diagnostics[0]!.operation, 'missing')
  const atomic = await sdk.build(plan, { mode: 'atomic' })
  assert.equal(atomic.outputs.length, 0)
  assert.equal(atomic.report.operations[2]!.status, 'blocked')
})

test('PNG can start a pipeline, never silently overwrite an earlier operation; explicit child overrides parent', async () => {
  const { filename, bytes } = fixture()
  const original = openUtx(filename, bytes)
  const sdk = createWorkspace([{ path: file, bytes }])
  const png = exportPng(original, first.texture)
  const replace = { ...first, id: 'base', asset: 'icon' }
  const plan: Recipe = { version: 1,
    assets: [...recipe().assets, { id: 'icon', kind: 'png', png, fit: 'exact', smooth: false }],
    operations: [replace, first, { ...first, id: 'child', level: 1, asset: 'frame' }] }
  const restored = parseRecipe(serializeRecipe(plan))
  assert.deepEqual(restored, { ...plan, contractVersion: '1.0', rendererVersion: 1 })
  const result = await sdk.build(restored)
  assert(result.report.ok)
  assert.deepEqual(result.outputs[0]!.bytes, original.build([fill, frame].map((t, level) => ({
    path: first.texture, level, image: compose(original.pixels(first.texture, level), t),
  }))).bytes)
  for (const start of [first, { ...replace, id: 'dup' }]) {
    const conflict = await sdk.build({ ...plan, operations: [start, replace] })
    assert.equal(conflict.outputs.length, 0)
    assert.equal(conflict.report.diagnostics[0]!.code, 'replacement-conflict')
  }
})

test('rejects unsafe paths, ambiguous originals, duplicate IDs, unknown features and invalid persisted assets', () => {
  const { bytes } = fixture()
  assert.throws(() => createWorkspace([{ path: file, bytes }, { path: file.toUpperCase(), bytes }]), SdkError)
  for (const file of ['../Sample.utx', 'C:\\Sample.utx', '/Sample.utx', 'Textures//Sample.utx', 'a/./Sample.utx']) {
    assert.throws(() => serializeRecipe(recipe({ ...first, file })), SdkError)
  }
  assert.throws(() => serializeRecipe(recipe(first, first)), SdkError)
  assert.throws(() => serializeRecipe(recipe({ ...first, asset: 'absent' })), SdkError)
  for (const json of ['{', '{"version":2}', JSON.stringify({ ...recipe(first), extra: true }),
    JSON.stringify({ ...recipe(first), assets: [{ id: 'fill', kind: 'png', png: '!' }] })]) {
    assert.throws(() => parseRecipe(json), SdkError)
  }
})

test('lazy sources are pinned and never read for unrelated files; cancellation releases no atomic outputs', async () => {
  const { bytes } = fixture()
  let reads = 0
  const sdk = createWorkspace([{ path: file, read: () => { reads++; return bytes }, sha256: hash(bytes) },
    { path: 'Other.utx', read: () => assert.fail(), sha256: hash(bytes) }])
  const signal = { aborted: true }
  assert.equal((await sdk.build(recipe(first), { signal })).report.diagnostics[0]!.code, 'cancelled')
  assert.equal(reads, 0)
  const results = []
  for await (const batch of sdk.buildEach(recipe(first))) results.push(batch)
  assert.equal(results.length, 1)
  assert.equal(reads, 1)
  bytes[0]! ^= 1
  assert.equal((await sdk.build(recipe(first))).report.diagnostics[0]!.code, 'source-changed')
})

test('a late rendering error discards earlier jobs; visible text requires an explicit adapter', async () => {
  const { bytes } = fixture()
  const sdk = createWorkspace([{ path: file, bytes }])
  const text: Template = { version: 1, layers: [{ ...defaults, kind: 'text', text: 'X', x: 0, y: 0,
    color: '#ffffff', size: 12, outline: 0, outlineColor: '#ffffff', bold: true, align: 'center' }] }
  const draft: Recipe = { ...recipe(first, { ...first, id: 'later', texture: 'Group.Alt', asset: 'text' }),
    assets: [...recipe().assets, { kind: 'template', id: 'text', template: text }] }
  const result = await sdk.build(draft)
  assert.equal(result.outputs.length, 0)
  assert.deepEqual(result.report.operations.map(o => o.status), ['blocked', 'failed'])
  const [issue] = result.report.diagnostics
  assert.equal(issue!.code, 'rasterizer-required')
  assert.equal(issue!.operation, 'later')
  assert.equal(issue!.texture, 'Group.Alt')
  assert.equal(issue!.stage, 'render')
  assert.equal((await sdk.build(draft, { rasterize() { throw new Error('test') } })).report.diagnostics[0]!.code,
    'render-failed')
  text.layers[0]!.visible = false
  assert((await sdk.build(draft)).report.ok)
})

test('stream reads are demand-driven, stage progress is ordered and atomic mode cannot silently stream', async () => {
  const { bytes } = fixture()
  const other = 'Other/Sample.utx'
  const reads: string[] = []
  const sdk = createWorkspace([file, other].map(path => ({
    path, sha256: hash(bytes), read() { reads.push(path); return bytes },
  })))
  const input = recipe(first, { ...first, id: 'two', file: other })
  const progress: number[] = []
  for await (const part of sdk.buildEach(input, { onProgress: p => progress.push(p.completed) })) {
    assert(part.report.ok)
    break
  }
  assert.deepEqual(reads, [file])
  assert.deepEqual(progress, [1])
  const options = { mode: 'atomic' as const, signal: { aborted: false } }
  await assert.rejects(async () => sdk.buildEach(input, options).next(), SdkError)
  assert.deepEqual(reads, [file])
})

test('grouped writes keep all manual MIPs together; split chains cannot bypass duplicate checks', () => {
  const { filename, bytes } = fixture()
  const pkg = openUtx(filename, bytes)
  const path = first.texture
  const a = { path, image: pkg.pixels(path) }
  const b = { path: path.toLowerCase(), level: 1, image: pkg.pixels(path, 1) }
  assert.deepEqual(pkg.buildGroups([[a, b]]), pkg.build([a, b]))
  assert.throws(() => pkg.buildGroups([[a], [b]]), /Split mip chain/)
})

test('preflight pins disabled targets without rendering; drift survives a disabled recheck', async () => {
  const { bytes, offsets } = fixture()
  const disabled = recipe({ ...first, enabled: false })
  const { pinned } = await createWorkspace([{ path: file, bytes }]).preflight(disabled)
  assert(pinned?.operations[0]?.expected)
  bytes[offsets[1]!]! ^= 1
  const sdk = createWorkspace([{ path: file, bytes }])
  const check = await sdk.preflight(pinned)
  assert(check.pinned)
  assert.deepEqual(check.pinned.operations[0]!.expected, pinned.operations[0]!.expected)
  assert.equal(check.report.operations[0]!.status, 'disabled')
  assert.equal(check.report.diagnostics[0]!.code, 'content-changed')
  assert.equal(check.report.diagnostics[0]!.severity, 'warning')
  const enabled = recipe({ ...check.pinned.operations[0]!, enabled: true })
  assert.equal((await sdk.build(enabled)).outputs.length, 0)
  assert.equal((await sdk.preview(enabled)).previews.length, 0)
  assert.equal((await sdk.preflight(enabled)).pinned, null)
  assert.equal(hash((await sdk.build(pinned, { requirePinned: true })).outputs[0]!.bytes), hash(bytes))
})

test('unavailable disabled files do not veto atomic output or silently bind on first enable', async () => {
  const { bytes } = fixture()
  const other = 'Alt/Sample.utx'
  const sdk = createWorkspace([{ path: file, bytes }])
  const draft = recipe(first, { ...first, id: 'later', enabled: false, file: other },
    { ...first, id: 'unknown', enabled: false, texture: 'Gone' })
  const check = await sdk.preflight(draft)
  assert(check.pinned)
  const saved = parseRecipe(serializeRecipe(check.pinned))
  assert.equal(saved.operations[1]!.pendingPin, true)
  assert.equal(saved.operations[2]!.pendingPin, true)
  const built = await sdk.build(saved, { mode: 'atomic', requirePinned: true })
  assert(built.report.ok)
  assert.deepEqual(built.outputs.map(x => x.path), [file])
  assert.deepEqual(built.report.packages.map(x => x.status), ['built', 'skipped'])
  const updated = createWorkspace([{ path: other, bytes }])
  const later = recipe({ ...saved.operations[1]!, enabled: true })
  assert.equal((await updated.build(later)).report.diagnostics[0]!.code, 'pin-missing')
  const retry = await updated.preflight(later)
  assert.equal(retry.pinned, null)
  const accepted = acceptFingerprint(later, 'later', retry.report.operations[0]!.observed!)
  assert((await updated.build(accepted, { requirePinned: true })).report.ok)
})

test('strict mode denies unbound active steps for preview, build and each stream item', async () => {
  const { bytes } = fixture()
  const sdk = createWorkspace([{ path: file, bytes }])
  const draft = recipe(first)
  const options = { requirePinned: true }
  const preview = await sdk.preview(draft, options)
  assert.equal(preview.previews.length, 0)
  assert.equal(preview.report.diagnostics[0]!.code, 'pin-missing')
  assert.equal((await sdk.build(draft, options)).outputs.length, 0)
  for await (const batch of sdk.buildEach(draft, options)) assert.equal(batch.outputs.length, 0)
  const { pinned } = await sdk.preflight(draft)
  assert(pinned && (await sdk.preview(pinned, options)).report.ok)
  await assert.rejects(() => sdk.build(draft, { requirePinned: 0 as unknown as boolean }), SdkError)
})

test('legacy resize permission never accepts changed content; acceptance is exact and operation-scoped', async () => {
  const { bytes, offsets } = fixture()
  const original = createWorkspace([{ path: file, bytes }])
  const baseline = (await original.preflight(recipe(first))).pinned!.operations[0]!.expected!
  const op = { ...first, allowResize: true, expected: { ...baseline, width: 16 } }
  const old = parseRecipe(JSON.stringify(recipe(op, { ...op, id: 'two' })))
  bytes[offsets[0]!]! ^= 1
  const updated = createWorkspace([{ path: file, bytes }])
  const { report, pinned } = await updated.preflight(old)
  assert.equal(pinned, null)
  assert.deepEqual(report.diagnostics.slice(0, 2).map(d => [d.code, d.severity]), [
    ['size-changed', 'warning'], ['content-changed', 'error'],
  ])
  const current = report.operations[0]!.observed!
  const next = acceptFingerprint(old, first.id, current)
  assert.deepEqual(old.operations[0]!.expected, op.expected)
  assert.deepEqual(next.operations[1]!.expected, op.expected)
  assert.equal((await updated.build(next)).outputs.length, 0)
  const accepted = acceptFingerprint(next, 'two', current)
  assert((await updated.build(accepted, { requirePinned: true })).report.ok)
  assert.throws(() => acceptFingerprint(next, 'other', current), SdkError)
  bytes[offsets[0]!]! ^= 2
  assert.equal((await createWorkspace([{ path: file, bytes }]).build(accepted)).outputs.length, 0)
})

test('versioned wire format migrates old recipes and refuses unsupported rendering contracts', () => {
  const draft = recipe(first)
  const saved = JSON.parse(serializeRecipe(draft))
  assert.equal(saved.contractVersion, '1.0')
  assert.equal(saved.rendererVersion, 1)
  assert.equal(SDK_CONTRACT_VERSION, saved.contractVersion)
  assert.equal(RENDERER_VERSION, saved.rendererVersion)
  assert.deepEqual(parseRecipe(JSON.stringify(draft)), migrateRecipe(draft))
  assert.deepEqual(migrateRecipe(migrateRecipe(draft)), migrateRecipe(draft))
  for (const patch of [{ contractVersion: '2.0' }, { rendererVersion: 2 }, { rendererVersion: null }]) {
    assert.throws(() => parseRecipe(JSON.stringify({ ...saved, ...patch })), SdkError)
  }
})

test('preflight summary groups normalized paths, statuses and diagnostic codes, including skipped packages', async () => {
  const { bytes } = fixture()
  const sdk = createWorkspace([{ path: file, bytes }])
  const input = recipe(first, { ...first, id: 'alt', file: 'textures\\sample.utx', texture: 'Gone' },
    { ...first, id: 'hidden', file: 'Optional.utx', enabled: false })
  const { summary, report } = await sdk.preflight(input)
  assert.deepEqual(summary.packages, { failed: 1, skipped: 1 })
  assert.deepEqual(summary.operations, { blocked: 1, failed: 1, disabled: 1 })
  assert.deepEqual(summary.diagnostics, { 'texture-missing': 1, 'file-missing': 1 })
  assert.equal(summary.errors, 1)
  assert.equal(summary.warnings, 1)
  assert.equal(summary.byPackage.length, 2)
  assert.deepEqual(summary.byPackage[0]!.operations, { blocked: 1, failed: 1 })
  assert.deepEqual(summary.byPackage[1]!.diagnostics, { 'file-missing': 1 })
  assert.deepEqual(summarizeReport(report), summary)
})

test('Node Buffer views in raster patches and shared masks use the binary template codec', async () => {
  const { bytes } = fixture()
  const mask = Buffer.from([255, 0])
  const rgba = Buffer.from([1, 200, 150, 100, 255, 20, 10, 5, 255, 2]).subarray(1, 9)
  // Buffer.toJSON would first expand e.g. a 4096² patch into 67 million JS numbers.
  let expansions = 0
  Object.defineProperty(rgba, 'toJSON', { value() { expansions++; return Buffer.prototype.toJSON.call(rgba) } })
  const template: Template = { version: 2, layers: [
    { ...defaults, kind: 'raster', mode: 'paint', strokes: [], patch: { x: 0, y: 0, mask,
      image: { width: 2, height: 1, rgba } } },
    { ...defaults, kind: 'region', rect: { x: 0, y: 1, width: 2, height: 1, mask }, template: fill },
  ] }
  const input: Recipe = { version: 1, assets: [{ kind: 'template', id: first.asset, template }], operations: [first] }
  const sdk = createWorkspace([{ path: file, bytes }])
  const before = await sdk.build(input)
  assert(before.report.ok)
  const json = serialize(template)
  assert(!json.includes('"type":"Buffer"'))
  const parsed = parseTemplate(json)
  assert.deepEqual(parsed, structuredClone(template))
  const [a, b] = parsed.layers
  assert(a?.kind === 'raster' && b?.kind === 'region')
  assert.equal(a.patch!.mask, b.rect.mask)
  const rebuilt = await sdk.build(parseRecipe(serializeRecipe(input)))
  assert.deepEqual(rebuilt.outputs, before.outputs)
  assert.equal(expansions, 0)
})

test('distinct views of one backing buffer count towards the size of the restored template', () => {
  const mask = Buffer.alloc(1024 * 1024)
  const make = (view: () => Uint8Array): Template => ({ version: 2, layers: Array.from({ length: 129 }, () => ({
    ...defaults, kind: 'raster', mode: 'paint', strokes: [],
    clear: { x: 0, y: 0, width: 1024, height: 1024, mask: view() },
  })) })
  assert.equal(validate(make(() => mask)).raw, mask.length)
  assert.throws(() => validate(make(() => mask.subarray())), /128/)
})

test('internal snapshot and target paths share SDK ordering, adapter and error rules without fake pins', async () => {
  const { filename, bytes } = fixture()
  const pkg = openUtx(filename, bytes)
  const base = { ...first, file: filename }
  const input = recipe(base, { ...base, id: 'edge', asset: 'frame' })
  const target = renderTarget(pkg, base.texture, 0, input.assets)
  assert.deepEqual(target, compose(compose(pkg.pixels(base.texture), fill), frame))
  assert.deepEqual(renderTarget(pkg, base.texture, 0, []), pkg.pixels(base.texture))
  const built = await buildSnapshot(pkg, input)
  assert.deepEqual(built, pkg.build([{ path: base.texture, image: target }]))
  const sdk = createWorkspace([{ path: filename, bytes }])
  const { pinned } = await sdk.preflight(input)
  assert(pinned)
  assert.deepEqual(built.bytes, (await sdk.build(pinned)).outputs[0]!.bytes)
  for (const bad of [pinned, recipe({ ...base, pendingPin: true }), recipe(first),
    recipe({ ...base, texture: 'Gone' })]) {
    await assert.rejects(() => buildSnapshot(pkg, bad), (e: unknown) =>
      e instanceof SdkError && e.diagnostic.operation === first.id)
  }
  const image: Template = { version: 2, layers: [{ ...defaults, kind: 'image', src: 'data:image/png;base64,iVBORw0KGgoAAA',
    x: 50, y: 50, width: 100, smooth: true }] }
  const withAdapter: Recipe = { ...recipe(base), assets: [{ kind: 'template', id: base.asset, template: image }] }
  const rasterize = () => ({ ...pkg.pixels(base.texture), left: 0, top: 0 })
  assert.deepEqual(renderTarget(pkg, base.texture, 0, withAdapter.assets, rasterize), pkg.pixels(base.texture))
  assert.equal((await buildSnapshot(pkg, withAdapter, { rasterize })).changedBytes, 0)
})

test('strict recheck of legacy disabled steps does not silently adopt new originals', async () => {
  const { bytes } = fixture()
  const old = parseRecipe(JSON.stringify(recipe({ ...first, enabled: false })))
  const sdk = createWorkspace([{ path: file, bytes }])
  const { report, pinned } = await sdk.preflight(old, { requirePinned: true })
  assert(report.ok && pinned)
  assert(report.operations[0]!.observed)
  assert.equal(pinned.operations[0]!.expected, undefined)
  assert.equal(pinned.operations[0]!.pendingPin, true)
  const next = await sdk.preflight(pinned)
  assert.equal(next.pinned!.operations[0]!.pendingPin, true)
  const unapproved = recipe({ ...next.pinned!.operations[0]!, enabled: true })
  assert.equal((await sdk.build(unapproved)).outputs.length, 0)
})

test('atomic restore still rejects a changed registered source even for disabled steps', async () => {
  const { bytes } = fixture()
  const other = 'Alt/Sample.utx'
  const sdk = createWorkspace([{ path: file, bytes }, { path: other, sha256: '0'.repeat(64), read: () => bytes }])
  const input = recipe(first, { ...first, file: other, id: 'later', enabled: false })
  const { report, outputs } = await sdk.build(input, { mode: 'atomic' })
  assert.equal(outputs.length, 0)
  assert.equal(report.diagnostics[0]!.code, 'source-changed')
  assert.deepEqual(report.operations.map(r => r.status), ['blocked', 'disabled'])
})
