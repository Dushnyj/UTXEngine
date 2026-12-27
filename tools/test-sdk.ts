/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.ts'

// Exercise the distributable from a different package scope. No workspace imports in the consumer.
const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const reports = join(root, 'reports')
mkdirSync(reports, { recursive: true })
assert.equal(realpathSync(reports), reports)
const npm = process.env.npm_execpath
assert(npm, 'Run via npm run test:sdk')
const dir = mkdtempSync(join(reports, 'sdk-consumer-'))
const write = (name: string, content: string) => writeFileSync(join(dir, name), content)
const run = (cwd: string, ...args: string[]) => execFileSync(process.execPath, args, { cwd, encoding: 'utf8' })
const bytes = fixture().bytes
try {
  const packed = JSON.parse(run(root, npm, 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', dir))
  const { filename, files, version } = packed[0] as { filename: string; version: string; files: { path: string }[] }
  assert.equal(version, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version)
  assert(files.every(f => /^(dist\/.+\.(?:js|d\.ts)|package\.json|README\.md|CHANGELOG\.md|docs\/sdk\.md)$/.test(f.path)))
  assert(files.some(f => f.path === 'CHANGELOG.md'))
  write('package.json', JSON.stringify({ name: 'sdk-test-client', private: true, type: 'module' }))
  // npm ci can prime tarballs but not registry metadata on a fresh CI runner.
  const cache = process.env.GITHUB_ACTIONS === 'true' ? '--prefer-offline' : '--offline'
  run(dir, npm, 'install', cache, '--no-audit', '--no-fund', '--ignore-scripts', '--omit=dev', './' + filename)
  write('tsconfig.json', JSON.stringify({ compilerOptions: {
    target: 'ES2023', module: 'NodeNext', strict: true, lib: ['ES2023'], types: [], noEmit: true,
  } }))
  write('client.ts', `
import { openUtx } from 'utx-engine'
import { byteLength, readLevel, decode } from 'utx-engine/native'
import { frame } from 'utx-engine/frame'
import { defaults, encodeBase64, type Template } from 'utx-engine/graphics'
import { exportPng } from 'utx-engine/transfer'
import { createWorkspace, parseRecipe, serializeRecipe, SDK_CONTRACT_VERSION, RENDERER_VERSION, type Recipe,
  createUtx, textureFromPng, inspectAuthoredUtx, rebuildUtx } from 'utx-engine/sdk'
import { createBrowserRasterizer } from 'utx-engine/browser'

export async function run(browser: boolean) {
  const path = 'Sample.utx', texture = 'Group.Tile'
  const bytes = Uint8Array.of(${Array.from(bytes).join(',')})
  const original = openUtx(path, bytes)
  const {format, levels:[level]} = original.texture(texture)
  if (format !== 'DXT1' || !level) throw Error('Expected DXT1')
  const encoded = readLevel(path, bytes, level.offset, byteLength(format,level.width,level.height))
  const pixels = decode(format,level.width,level.height,encoded)
  const expected = original.pixels(texture).rgba
  if (!pixels.rgba.every((v,i)=>v===expected[i])) throw Error('Native level mismatch')
  const file = 'UserIcons.utx'
  const source = textureFromPng('Mark', exportPng(original, texture), { format: 'DXT3', mips: 'full' })
  const built = createUtx(file, [source])
  const renamed = rebuildUtx(file, built.bytes, { rename: [{ from: 'Mark', to: 'Skills.Mark' }] })
  if (inspectAuthoredUtx(file, renamed.bytes)[0]?.path !== 'Skills.Mark' ||
      openUtx(file, renamed.bytes).texture('Skills.Mark').levels.length !== 4) throw Error('Package authoring')
  if (frame(original.pixels(texture), [8, 24, 128], 1).rgba[0] !== 8) throw Error('Legacy export')
  const template: Template = { version: 2, layers: [
    { ...defaults, kind: 'fill', color: '#fc3e2e' },
  ] }
  if (browser) template.layers.push(
    { ...defaults, kind: 'image', src: 'data:image/png;base64,' + encodeBase64(exportPng(original, texture)),
      width: 50, smooth: false, x: 50, y: 50 },
    { ...defaults, kind: 'text', x: 50, y: 50, size: 75, bold: true, text: 'X', align: 'center',
      color: '#ffffff', outline: 0, outlineColor: '#ffffff' })
  const draft: Recipe = { version: 1, assets: [{ id: 'mark', kind: 'template', template }],
    operations: [{ id: 'test', asset: 'mark', file: path, texture, level: 0 }] }
  const renderer = browser ? await createBrowserRasterizer([template]) : undefined
  try {
    const sdk = createWorkspace([{ path, bytes }])
    const check = await sdk.preflight(draft, renderer)
    if (!check.pinned) throw Error(JSON.stringify(check.report))
    const saved = parseRecipe(serializeRecipe(check.pinned))
    if (SDK_CONTRACT_VERSION !== '1.0' || RENDERER_VERSION !== 1 ||
        saved.contractVersion !== SDK_CONTRACT_VERSION || saved.rendererVersion !== RENDERER_VERSION)
      throw Error('SDK contract')
    const result = await sdk.build(saved, { ...renderer, requirePinned: true })
    if (!result.report.ok || !result.report.packages[0].changedBytes) throw Error(JSON.stringify(result.report))
    const output = openUtx(path, result.outputs[0].bytes)
    const preview = await sdk.preview(saved, renderer)
    const pixels = output.pixels(texture)
    if (!pixels.rgba.every((c,i) => c === preview.previews[0].after.rgba[i])) throw Error('Preview mismatch')
    return result.report.packages[0].outputSha256
  } finally { renderer?.close() }
}
`)
  const docs = readFileSync(join(dir, 'node_modules/utx-engine/docs/sdk.md'), 'utf8')
  const examples = [...docs.matchAll(/```ts\r?\n([\s\S]*?)```/g)]
  assert(examples.length >= 3)
  examples.forEach((snippet, i) => write('example-' + i + '.ts', snippet[1]!))
  run(dir, join(root, 'node_modules/typescript/bin/tsc'), '-p', '.')
  const digest = run(dir, '--input-type=module', '-e',
    "import { run } from './client.ts'; process.stdout.write(await run(false))")
  assert.match(digest, /^[0-9a-f]{64}$/)
  const bundle = await build({ absWorkingDir: dir, entryPoints: ['client.ts'], platform: 'browser', bundle: true,
    format: 'iife', globalName: 'client', outfile: 'bundle.js', metafile: true })
  for (const file of Object.keys(bundle.metafile.inputs)) {
    assert(!file.startsWith('..') && !/react|web\/editor/.test(file), 'Unexpected dependency: ' + file)
  }
  write('index.html', '<!doctype html><meta charset="utf-8"><script src="bundle.js"></script>')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(join(dir, 'index.html')).href)
    assert.equal(await page.evaluate('client.run(false)'), digest)
    const drawn = await page.evaluate<string>('client.run(true)')
    assert.match(drawn, /^[0-9a-f]{64}$/)
    assert.notEqual(drawn, digest)
  } finally { await browser.close() }
  console.log('Packed ESM: isolated install, ES2023 declarations, Node + offline Chrome, text/PNG, preview OK')
} finally {
  assert.equal(dirname(realpathSync(dir)), reports)
  assert.equal(realpathSync(dir), dir)
  rmSync(dir, { recursive: true })
}
