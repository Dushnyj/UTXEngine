/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { encode } from 'fast-png'
import { openUtx } from '../../src/utx/index.ts'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  page.setDefaultTimeout(10_000)
  const problems: string[] = []
  page.on('pageerror', e => problems.push(e.message))
  page.on('console', m => { if (['warning', 'error'].includes(m.type())) problems.push(m.text()) })
  page.on('request', r => { if (/^https?:/i.test(r.url())) problems.push(r.url()) })
  await page.goto(new URL('../../site/index.html', import.meta.url).href)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const modal = page.getByRole('dialog', { name: 'Создать UTX' })
  const png = (name: string, value: number, width = 32) => ({
    name, mimeType: 'image/png',
    buffer: Buffer.from(encode({ width, height: 32, data: new Uint8Array(width * 32 * 4).fill(value), channels: 4, depth: 8 })),
  })
  async function save(filename: string, total: number) {
    const [download] = await Promise.all([page.waitForEvent('download'), button('Скачать UTX').click()])
    assert.equal(download.suggestedFilename(), filename)
    const bytes = readFileSync(await download.path())
    await download.delete()
    await modal.waitFor({ state: 'hidden' })
    await page.locator(`[data-testid=gallery][data-total="${total}"]`).waitFor()
    await page.locator('[data-testid=gallery] canvas[data-state=ready]').first().waitFor()
    return bytes
  }

  // The offline build must expose named controls even when captions are
  // hidden, with no background requests to the repository.
  const header = page.getByRole('banner')
  const repo = header.getByRole('link', { name: /GitHub/ })
  assert.equal(await repo.getAttribute('href'), 'https://github.com/Dushnyj/UTXEngine')
  for (const [width, height] of [[320, 568], [520, 360], [721, 540], [1280, 720]] as const) {
    await page.setViewportSize({ width, height })
    assert(await page.locator('.start').evaluate(el => el.scrollWidth <= el.clientWidth))
    assert(await header.evaluate(el => el.scrollWidth <= el.clientWidth))
    assert(await repo.isVisible())
    for (const name of ['Открыть UTX','Открыть папку','Создать UTX']) assert(await button(name).isVisible())
  }
  await button('Справка').focus()
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'Обозреватель текстур' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert(await button('Справка').evaluate(el=>el===document.activeElement))
  await button('Создать UTX').click()
  assert(await button('Скачать UTX').isDisabled())
  await field('Имя пакета').fill('Test_Icons')
  const add = page.locator('#author-png')
  await add.setInputFiles([png('Haste.png', 255), png('Wind.png', 132)])
  await field('Путь текстуры 1').fill('Skills.Buffs.Haste')
  await field('Путь текстуры 2').fill('skills.buffs.HASTE')
  assert(await button('Скачать UTX').isDisabled())
  await field('Путь текстуры 2').fill('Skills.Wind')
  await field('Формат 2').selectOption('RGBA8')
  await field('MIP 2').selectOption('full')
  await add.setInputFiles(png('wrong.png', 255, 31))
  await modal.getByRole('alert').waitFor()
  assert.equal(await field('Путь текстуры 1').inputValue(), 'Skills.Buffs.Haste')
  await page.setViewportSize({ width: 375, height: 700 })
  assert(await modal.evaluate(d => d.scrollWidth <= d.clientWidth))
  const original = await save('Test_Icons.utx', 2)
  const created = openUtx('Test_Icons.utx', original)
  assert.equal(created.texture('Skills.Buffs.Haste').format, 'DXT1')
  assert.equal(created.texture('Skills.Wind').levels.length, 6)
  assert.equal(created.pixels('Skills.Wind').rgba[1], 132)

  for (const width of [320, 375, 651, 721, 980, 1131, 1261, 1440]) {
    await page.setViewportSize({ width, height: 720 })
    assert(await header.evaluate(el => el.scrollWidth <= el.clientWidth &&
      Array.from(el.querySelectorAll('button')).every(b => b.getBoundingClientRect().right <= el.clientWidth)), String(width))
    assert.equal(await repo.isVisible(), width >= 1440)
    for (const name of ['Открыть UTX','Открыть папку','Создать UTX']) assert(await button(name).isVisible())
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await button('Создать UTX').click()
  await page.locator('#author-utx').setInputFiles({
    name: 'Test_Icons.utx', mimeType: 'application/octet-stream', buffer: original,
  })
  await field('Путь текстуры 1').waitFor()
  await field('Имя пакета').fill('Rebuilt')
  await field(`Путь текстуры ${created.textures.findIndex(t => t.path === 'Skills.Wind') + 1}`).fill('New.Wind')
  await button('Удалить Skills.Buffs.Haste').click()
  await add.setInputFiles(png('Next.png', 255))
  const rebuilt = openUtx('Rebuilt.utx', await save('Rebuilt.utx', 2))
  assert.equal(rebuilt.texture('New.Wind').levels.length, 6)
  assert.equal(rebuilt.texture('Next').width, 32)
  assert.throws(() => rebuilt.texture('Skills.Buffs.Haste'))
  await page.locator('[data-packages="2"][data-pending="0"]').waitFor()
  await button('Создать UTX').click()
  await add.setInputFiles(Array.from({ length: 512 }, (_, i) => png('cancel_' + i + '.png', 255)))
  await button('Остановить').click()
  assert(await button('Скачать UTX').isDisabled())
  await add.setInputFiles(png('retry.png', 255))
  await field('Путь текстуры 1').waitFor()
  assert.equal(await field('Путь текстуры 1').inputValue(), 'retry')
  assert.equal(await field('Путь текстуры 2').count(), 0)
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(problems, [])
  console.log('UTX authoring: import, validation, nested groups, download, gallery, rebuild, mobile layout, cancellation, Escape: OK')
} finally { await browser.close() }
