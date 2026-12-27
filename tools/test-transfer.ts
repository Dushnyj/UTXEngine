/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { decode, encode } from 'fast-png'
import { unzipSync, zipSync } from 'fflate'
import { openUtx } from '../src/utx/index.ts'
import { importPng } from '../src/transfer/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const copy = (name: string) => join(root, 'fixtures/local/Scryde', name)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.setDefaultTimeout(30_000)
  const problems: string[] = []
  page.on('pageerror', e => problems.push(e.message))
  page.on('console', m => { if (['warning', 'error'].includes(m.type())) problems.push(m.text()) })
  page.on('request', r => { if (/^https?:/i.test(r.url())) problems.push(r.url()) })
  const loc = (s: string) => page.locator(s)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const search = page.getByRole('textbox', { name: 'Поиск текстур' })
  const ready = () => loc('[data-testid=inspector] canvas[data-state=ready]').waitFor()
  const idle = async () => { await loc('dialog').waitFor({ state: 'hidden' }); await ready() }
  const download = async (id: string, name: string) => {
    const [item] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }), page.getByTestId(id).click(),
    ])
    assert.equal(item.suggestedFilename(), name)
    const bytes = readFileSync(await item.path())
    await item.delete()
    await idle()
    return bytes
  }
  const paint = (n: number, green: boolean) => {
    const data = new Uint8Array(n * n * 4)
    for (let i = 0; i < data.length; i += 4) data.set(green ? [0,255,0,255] : [255,0,0,255], i)
    return encode({ width: n, height: n, channels: 4, data })
  }
  const file = (name: string, bytes: Uint8Array) =>
    ({ name, buffer: Buffer.from(bytes), mimeType: name.endsWith('.zip') ? 'application/zip' : 'image/png' })
  const start = () => button('Заменить текстуры').click()
  const apply = async () => { await page.getByTestId('apply').click(); await idle() }
  const set = (images: ReturnType<typeof file>[]) => loc('#pictures').setInputFiles(images)
  const icon = 'SysTextures/Icon.utx'
  const a = 'skill_i.skill1086', b = 'skill_i.skill1087'
  const source = openUtx('Icon.utx', readFileSync(copy(icon)))
  await page.goto(pathToFileURL(join(root, 'site/index.html')).href)
  await loc('#files').setInputFiles(copy(icon))
  await ready()
  await button('Экспорт текстур').click()
  await loc('select[aria-label="Область"]').selectOption('view')
  const archive = await download('download-images', 'Textures.zip')
  const pngs = unzipSync(archive)
  assert.equal(Object.keys(pngs).length, source.textures.length)
  assert.deepEqual(importPng(pngs['Icon.utx/skill_i/skill1086.png']!, source, a), source.pixels(a))
  await start()
  await set([file('Textures.zip', archive)])
  await loc('.proof-strip img').first().waitFor()
  assert.match((await loc('.match-summary').innerText()).replace(/\s/g, ''), /5691из5691/)
  await page.getByTestId('apply').click()
  await loc('.transfer-error').filter({ hasText: 'не изменились' }).waitFor()
  await button('Отмена').click()
  assert.equal(await button('Сохранить UTX').count(), 0)
  console.log('5,691 textures: ZIP out, ZIP in, exact no-op')

  await loc('.gallery').focus()
  await page.keyboard.press('Control+a')
  await start()
  await set([file('shared.png', paint(512, true))])
  await loc('select[aria-label="Подгонка"]').selectOption('stretch')
  await loc('.proof-strip img').last().waitFor()
  assert.match((await loc('.match-summary').innerText()).replace(/\s/g, ''), /5691из5691/)
  assert((await loc('.match-row').count()) < 15)
  await apply()
  await button('Сохранить UTX').click()
  const changes = loc('.change-list .window-list')
  await changes.evaluate(el => { el.scrollTop = el.scrollHeight })
  await loc('.change-items').filter({ hasText: source.textures.at(-1)!.path }).waitFor()
  assert((await loc('.change-items').count()) < 20)
  const solid = openUtx('Icon.utx', await download('download-utx', 'Icon.utx'))
  for (const { path } of source.textures) {
    const data = solid.pixels(path).rgba
    assert(data.every((v,i) => v === (i % 2 ? 255 : 0)), path)
  }
  await loc('.gallery').focus()
  await page.keyboard.press('Control+z')
  await button('Сохранить UTX').waitFor({ state: 'hidden' })
  console.log('One 512 × 512 image → all 5,691 selected textures, every pixel verified, batch undone')

  await search.fill(a)
  await ready()
  await button('Экспорт текстур').click()
  const singlePng = await download('download-images', 'Icon.utx.skill_i.skill1086.png')
  assert.deepEqual(importPng(singlePng, source, a), source.pixels(a))
  await start()
  await set([file('test.png', paint(64, false))])
  await loc('.proof .transfer-error').waitFor()
  assert(await page.getByTestId('apply').isDisabled())
  await loc('select[aria-label="Подгонка"]').selectOption('fit')
  await apply()
  await loc('.cell[data-changed=true]').waitFor()
  await button('Сохранить UTX').click()
  const red = await download('download-utx', 'Icon.utx')
  const after = openUtx('Icon.utx', red)
  assert.deepEqual([...after.pixels(a).rgba.subarray(0, 4)], [255,0,0,255])
  assert.deepEqual(after.pixels(b), source.pixels(b))
  await loc('.gallery').focus()
  await page.keyboard.press('Control+z')
  await loc('.cell[data-changed=true]').waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+y')
  await loc('.cell[data-changed=true]').waitFor()
  await search.fill('skill108')
  await start()
  await set([file(b + '.png', paint(32, true)), file(b + '.png', paint(32, false))])
  await loc('.match-row .warning').first().waitFor()
  assert.equal(await loc('.match-row .warning').count(), 2)
  assert(await page.getByTestId('apply').isDisabled())
  await set([file(b + '.png', paint(32, true)), file('not-in-this-file.png', paint(32, false))])
  await loc('.proof-strip img').first().waitFor()
  assert(await page.getByTestId('apply').isDisabled())
  await loc('.match-summary input').check()
  await apply()
  await button('Сохранить UTX').click()
  const both = openUtx('Icon.utx', await download('download-utx', 'Icon.utx'))
  assert.deepEqual(both.pixels(a), after.pixels(a))
  assert.deepEqual([...both.pixels(b).rgba.slice(0,4)], [0,255,0,255])
  await button('Сохранить UTX').click()
  await loc('.change-items').filter({ hasText: b }).locator('button').click()
  await idle()
  await button('Сохранить UTX').click()
  assert.equal(Buffer.compare(red, await download('download-utx', 'Icon.utx')), 0)
  console.log('Strict dimensions, resizing, single edit, conflicts, exclusions, undo/redo and per-object revert: OK')

  const p8 = 'Textures/ship_test.utx', g16 = 'Textures/T_22_11.utx'
  await loc('#files').setInputFiles([copy(p8),copy(g16)])
  await loc('[data-pending="0"]').waitFor()
  await search.fill('')
  const p = 'shipbody.shiptest_Wd_04', g = 'Height.22_11'
  const ship = openUtx('ship_test.utx', readFileSync(copy(p8)))
  const map = openUtx('T_22_11.utx', readFileSync(copy(g16)))
  const change = new Uint16Array(256 * 256).fill(0x1234)
  const height = encode({ width: 256, height: 256, channels: 1, depth: 16, data: change })
  const paths = ['Icon.utx/skill_i/skill1087.png', 'ship_test.utx/shipbody/shiptest_Wd_04.mip2.png',
    'T_22_11.utx/Height/22_11.png'] as const
  const swap = (last: Uint8Array) => zipSync({
    [paths[0]]: paint(32, true), [paths[1]]: paint(32, false), [paths[2]]: last,
  })
  await start()
  await set([file('batch.zip', swap(paint(256, false)))])
  await page.getByTestId('apply').click()
  await loc('.transfer-error').filter({ hasText: 'G16' }).waitFor()
  await button('Отмена').click()
  await button('Сохранить UTX').click()
  assert.equal(Buffer.compare(red, await download('download-utx', 'Icon.utx')), 0)
  await start()
  await set([file('batch.zip', swap(height))])
  await apply()
  await button('Сохранить UTX').click()
  const outputs = unzipSync(await download('download-utx', 'UTXEngine.zip'))
  assert.deepEqual(Object.keys(outputs).sort(), ['Icon.utx', 'T_22_11.utx', 'ship_test.utx'])
  const heightMap = openUtx('T_22_11.utx', outputs['T_22_11.utx']!)
  const heights = heightMap.native(g)
  assert.ok(heights.format === 'G16')
  assert.deepEqual(heights.values, change)
  assert.notDeepEqual(heights, map.native(g))
  const indexed = openUtx('ship_test.utx', outputs['ship_test.utx']!)
  assert.deepEqual(indexed.native(p), ship.native(p))
  assert.notDeepEqual(indexed.native(p, 2), ship.native(p, 2))
  assert.deepEqual(indexed.palette(p), ship.palette(p))
  assert.deepEqual(openUtx('Icon.utx', outputs['Icon.utx']!).pixels(b), both.pixels(b))
  await button('Экспорт текстур').click()
  await loc('select[aria-label="Область"]').selectOption('modified')
  await loc('select[aria-label="Уровни"]').selectOption('chain')
  const exported = unzipSync(await download('download-images','Textures.zip'))
  const gray = decode(exported[paths[2]]!)
  assert.equal(gray.depth, 16)
  assert.deepEqual(gray.data, change)
  assert.deepEqual(importPng(exported[paths[1]]!, indexed, p), indexed.native(p, 2))
  assert.equal(Object.keys(exported).length, ship.texture(p).levels.length + 3)
  assert.deepEqual([...problems], [])
  console.log('3 packages: atomic rollback, UTX ZIP reopened, P8 explicit MIP, native G16, multi-level PNG export: OK')

  // Exercise actual directory handles in temporary origin-private storage. No OS picker or user path.
  const sandbox = await browser.newPage({ viewport: { width: 390, height: 844 } })
  sandbox.on('pageerror', e => problems.push(e.message))
  const local = 'https://utx.invalid/'
  await sandbox.route('**/*', r => r.request().url() === local
    ? r.fulfill({ path: join(root, 'site/index.html'), contentType: 'text/html' }) : r.abort())
  await sandbox.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { value: () => navigator.storage.getDirectory() })
  })
  await sandbox.goto(local)
  await sandbox.locator('#files').setInputFiles(copy(icon))
  await sandbox.locator('[data-pending="0"][data-packages="1"]').waitFor()
  await sandbox.getByRole('textbox', { name: 'Поиск текстур' }).fill(a)
  await sandbox.getByRole('button', { name: 'Заменить текстуры' }).click()
  await sandbox.locator('#pictures').setInputFiles([file(a + '.png', paint(32, true)), file('missing.png', paint(32, false))])
  await sandbox.locator('.proof-strip img').last().waitFor()
  assert(await sandbox.locator('.transfer-body').evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= document.querySelector('.transfer-actions')!.getBoundingClientRect().top))
  await sandbox.getByRole('button', { name: 'Отмена' }).click()
  await sandbox.getByRole('button', { name: 'Экспорт текстур' }).click()
  await sandbox.locator('select[aria-label="Назначение"]').selectOption('1')
  await sandbox.getByTestId('download-images').click()
  const status = await sandbox.locator('.notice.success').innerText()
  const dir = status.match(/UTXEngine-[a-f0-9-]+/)?.[0]
  assert(dir)
  const saved = await sandbox.evaluate(async name => {
    const root = await navigator.storage.getDirectory()
    const output = await root.getDirectoryHandle(name)
    const pack = await output.getDirectoryHandle('Icon.utx')
    const folder = await pack.getDirectoryHandle('skill_i')
    const file = await (await folder.getFileHandle('skill1086.png')).getFile()
    return Array.from(new Uint8Array(await file.arrayBuffer()))
  }, dir)
  assert.deepEqual(Buffer.from(saved), singlePng)
  assert.deepEqual(problems, [])
  console.log('Narrow layout and directory handle export to isolated browser storage: OK')
} finally { await browser.close() }
