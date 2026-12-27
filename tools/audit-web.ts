/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, type Page } from 'playwright-core'
import { openUtx } from '../src/utx/index.ts'

type Sample = { path: string; bytes: number; sha256: string }
type Native = Sample & { status: string; textures: number }
type Button = { path: string; count: string | null; error: string | null }

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const local = join(root, 'fixtures/local')
const folder = join(local, 'Scryde')
const report = join(root, 'reports/web-audit.jsonl')

// setInputFiles grants access to the entire directory, not just files in the manifest.
function reference() {
  const samples: Sample[] = JSON.parse(readFileSync(join(local, 'snapshot.json'), 'utf8'))
  const native: Native[] = readFileSync(join(root, 'reports/audit-native.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line))
  const byPath = new Map(native.map(item => [item.path, item]))
  assert(samples.length && samples.length === native.length && byPath.size === samples.length,
    'Expected a full native audit, not a sample')
  assert.equal(realpathSync(folder), folder, 'Unexpected fixture root')
  const paths: string[] = []
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    assert(!entry.isSymbolicLink(), 'Fixture links are not allowed')
    if (entry.isDirectory()) continue
    assert(entry.isFile(), 'Unexpected fixture entry')
    paths.push(join(entry.parentPath, entry.name))
  }
  assert.deepEqual(paths.sort(), samples.map(s => join(folder, s.path)).sort(), 'Unexpected fixture inventory')
  return samples.map(sample => {
    const ref = byPath.get(sample.path)
    assert(ref && ['ok', 'read-only', 'unsupported'].includes(ref.status), 'Missing reference: ' + sample.path)
    assert.equal(ref.sha256, sample.sha256, sample.path)
    assert.equal(ref.bytes, sample.bytes, sample.path)
    const bytes = readFileSync(join(folder, sample.path))
    assert.equal(bytes.length, sample.bytes, sample.path)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sample.sha256, sample.path)
    if (ref.status === 'unsupported') return { ...sample, textures: 0, first: null }
    const pkg = openUtx(basename(sample.path), bytes)
    assert.equal(pkg.textures.length, ref.textures, sample.path)
    const { width, height, path } = pkg.textures[0]!
    return { ...sample, textures: ref.textures, first: { width, height, path } }
  })
}

async function inspect(page: Page, row: Button, expected: ReturnType<typeof reference>[number]) {
  assert.equal(row.count, String(expected.textures), 'Wrong package texture count')
  if (!expected.first) {
    assert(row.error?.trim(), 'Missing explanation for unsupported container')
    return { status: 'unsupported', message: row.error } as const
  }
  assert.equal(row.error, null, row.error ?? 'Unexpected package error')
  const path = row.path
  await page.evaluate(path => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-package]'))
      .find(b => b.dataset.package === path)
    if (!button || button.disabled) throw new Error('Package is not selectable')
    button.click()
  }, path)
  // Both panels must represent the new selection in the SAME frame.
  const ready = await page.waitForFunction(({ path, total, first }) => {
    const gallery = document.querySelector<HTMLElement>('[data-testid="gallery"]')
    if (gallery?.dataset.package !== path || gallery.dataset.total !== total) return false
    const tile = gallery.querySelector('[aria-posinset="1"]')
    if (tile?.getAttribute('aria-label') !== first || !tile.querySelector('.thumb canvas[data-state=ready]')) return false
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="inspector"] canvas[data-state="ready"]')
    if (canvas?.dataset.package !== path || canvas.dataset.path !== first || !canvas.width || !canvas.height) return false
    return { width: canvas.width, height: canvas.height }
  }, { path, total: row.count, first: expected.first.path }, { timeout: 15_000 })
  try {
    const { width, height } = expected.first
    const preview = await ready.jsonValue()
    assert.deepEqual(preview, { width, height }, 'Incorrect inspector dimensions')
    return { status: 'ok', preview, texture: expected.first.path } as const
  } finally {
    await ready.dispose()
  }
}

const samples = reference()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const counts = { ok: 0, unsupported: 0, error: 0 }
  page.on('pageerror', error => {
    process.exitCode = 1
    console.error('Page error:', error.message)
  })
  await page.goto(pathToFileURL(join(root, 'site/index.html')).href)
  await page.locator('input#folder[webkitdirectory]').setInputFiles(folder, { timeout: 60_000 })
  const workspace = page.getByTestId('workspace')
  await page.waitForFunction(total => {
    const root = document.querySelector<HTMLElement>('[data-testid="workspace"]')
    return root?.dataset.packages === total && root.dataset.pending === '0'
  }, String(samples.length), { polling: 250, timeout: 600_000 })
  const rows = await workspace.locator('button[data-package]').evaluateAll(buttons => buttons.map(button => ({
    path: button.getAttribute('data-package')!,
    count: button.getAttribute('data-count'),
    error: button.getAttribute('data-error'),
  })))
  const expectedTotal = samples.reduce((n, p) => n + p.textures, 0)
  assert.equal(await page.getByTestId('gallery').getAttribute('data-total'), String(expectedTotal))
  assert((await page.getByRole('option').count()) < 200, 'The gallery must not mount the entire snapshot')
  console.log(`Indexed ${rows.length} files, ${expectedTotal} textures`)
  const indexed = new Map(rows.map(row => [row.path, row]))
  if (rows.length !== samples.length || indexed.size !== rows.length) {
    console.error('Unexpected or duplicate package entries:', rows.length, indexed.size)
    process.exitCode = 1
  }
  writeFileSync(report, '')
  for (const [i, sample] of samples.entries()) {
    const path = sample.path
    const row = indexed.get('Scryde/' + path)
    let result
    try {
      assert(row, 'Missing package')
      result = await inspect(page, row, sample)
    } catch (error) {
      result = { status: 'error', message: error instanceof Error ? error.message : String(error) } as const
      console.error(path, result.message)
      process.exitCode = 1
    }
    counts[result.status]++
    appendFileSync(report, JSON.stringify({ path, textures: sample.textures, ...result }) + '\n')
    if ((i + 1) % 50 === 0 || i + 1 === samples.length) console.log(`${i + 1}/${samples.length}`, counts)
    if (page.isClosed()) throw new Error('Browser closed during audit')
  }
  console.log(report)
} finally {
  await browser.close()
}
