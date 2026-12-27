/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { openUtx } from '../src/utx/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const copy = (name: string) => join(root, 'fixtures/local/Scryde', name)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.setDefaultTimeout(10_000)
  const problems: string[] = []
  page.on('pageerror', e => problems.push(e.message))
  page.on('console', msg => {
    if (['error', 'warning'].includes(msg.type())) problems.push(msg.text())
  })
  page.on('request', req => {
    if (/^https?:/i.test(req.url())) problems.push('Unexpected request: ' + req.url())
  })
  const loc = (query: string) => page.locator(query)
  const add = (...names: string[]) => loc('#files').setInputFiles(names.map(copy))
  const search = page.getByRole('textbox', { name: 'Поиск текстур' })
  const gallery = page.getByTestId('gallery')
  const preview = page.getByTestId('inspector')
  const ready = preview.locator('canvas[data-state=ready]')
  const total = (n: number) => loc(`[data-testid=gallery][data-total="${n}"]`).waitFor()
  const key = (name: string) => page.keyboard.press(name)
  const open = (pkg: string) => loc(`button[data-package="${pkg}"]`).click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const icon = 'SysTextures/Icon.utx'
  await page.goto(pathToFileURL(join(root, 'site/index.html')).href)
  assert.match(await page.title(), /UTX Engine/)
  await add(icon)
  await total(5691)
  await ready.waitFor()
  assert((await gallery.getByRole('option').count()) < 160)
  await gallery.focus()
  await key('End')
  await gallery.locator('[aria-posinset="5691"] canvas[data-state=ready]').waitFor()
  assert((await gallery.evaluate(el => el.scrollTop)) > 10000)
  await key('Home')
  await button('Компактно').click()
  await key('Control+f')
  await search.fill('skill1086')
  await total(1)
  await ready.waitFor()
  assert.equal(await ready.getAttribute('data-path'), 'skill_i.skill1086')
  await preview.getByTitle('В избранное').click()
  await search.fill('')
  await total(5691)
  await button('Таблица').click()
  await loc('.group[title=skill_i]').click()
  await total(1339)
  await gallery.focus()
  await key('Shift+ArrowRight')
  assert.equal(await loc('[role=option][aria-selected=true]').count(), 2)
  await key('Control+a')
  assert.match((await loc('.selection').innerText()).replace(/\s/g, ''), /1339/)
  await key('ArrowRight')
  await key('Space')
  const quick = page.getByTestId('quick')
  await quick.locator('canvas[data-state=ready]').waitFor()
  await page.waitForFunction(() => document.querySelector('.expanded canvas')!.getBoundingClientRect().width > 20)
  const first = await quick.locator('canvas').getAttribute('data-path')
  await key('ArrowRight')
  await quick.locator('canvas[data-state=ready]').waitFor()
  const second = await quick.locator('canvas').getAttribute('data-path')
  assert.notEqual(first, second)
  await key('Escape')
  await ready.waitFor()
  assert.equal(await ready.getAttribute('data-path'), second)
  await gallery.focus()
  await key('End')
  await gallery.locator('[aria-posinset="1339"] canvas[data-state=ready]').waitFor()
  await ready.waitFor()
  const end = await ready.getAttribute('data-path')
  await preview.getByTitle('Показать в пакете').click()
  await total(5691)
  await gallery.locator('[aria-selected=true] canvas[data-state=ready]').waitFor()
  await button('Сетка с подписями').click()
  await loc('.group[title=skill_i]').click()
  await total(1339)
  await gallery.locator('[aria-posinset="1339"] canvas[data-state=ready]').waitFor()
  assert.equal(await gallery.locator('[aria-selected=true]').getAttribute('aria-label'), end)
  await loc('.pinned button').last().click()
  await total(1)
  await ready.waitFor()
  assert.equal(await ready.getAttribute('data-path'), 'skill_i.skill1086')
  const [download] = await Promise.all([
    page.waitForEvent('download'), preview.getByRole('button', { name: 'Скачать превью PNG', exact: true }).click(),
  ])
  assert.equal(download.suggestedFilename(), 'skill_i.skill1086.png')
  assert.equal(await download.failure(), null)
  await download.delete()
  console.log('5,691 positions, virtual scroll, group, search, multi-select, quick view, favorites, PNG: OK')

  const files = ['Textures/T_22_11.utx', 'Textures/ship_test.utx', 'SysTextures/GamekitEffectsScryde2.utx']
  await add(...files)
  await loc('[data-pending="0"]').waitFor()
  const cases = [
    [0, 'Height.22_11', 0], [1, 'shipbody.shiptest_Wd_04', 2], [2, 'flow.fx_flow_mask_al_02', 3],
    [2, 'Particles.fx_m_t_9227', 1], [2, 'Esagila_stone_001_5', 2], [2, 'Particles2.FX_M_T4246', 3],
  ] as const
  const compared = new Set<string>()
  for (const [index, path, level] of cases) {
    const file = files[index]!
    const name = basename(file)
    await open(name)
    await search.fill(path)
    await gallery.locator(`[aria-label="${path}"]`).click()
    await ready.waitFor()
    if (level) await preview.locator('select').selectOption(String(level))
    const pkg = openUtx(name, readFileSync(copy(file)))
    const { width, height, rgba } = pkg.pixels(path, level)
    for (const channel of ['RGB','A']) {
      await preview.getByRole('button', { name: channel, exact: true }).click()
      await ready.waitFor()
      const canvas = await ready.evaluate((el: HTMLCanvasElement) => {
        const probe = new OffscreenCanvas(el.width, el.height).getContext('2d', { willReadFrequently: true })!
        probe.drawImage(el, 0, 0)
        const d = probe.getImageData(0, 0, el.width, el.height)
        let hash = 0
        for (const b of d.data) hash = Math.imul(hash ^ b, 16777619)
        return { width: el.width, height: el.height, path: el.dataset.path, hash }
      })
      let hash = 0
      for (let i = 0; i < rgba.length; i++) {
        const b = i % 4 === 3 ? 255 : channel === 'RGB' ? rgba[i]! : rgba[i | 3]!
        hash = Math.imul(hash ^ b, 16777619)
      }
      assert.deepEqual(canvas, { width, height, path, hash })
    }
    compared.add(pkg.texture(path).format)
  }
  assert.equal(compared.size, 6)
  console.log('Sampled RGB and alpha planes match original decoder for all six formats')

  await open('T_22_11.utx')
  await search.fill('Height.22_11_S')
  await gallery.locator('[aria-label="Height.22_11_S"]').click()
  await preview.locator('canvas[data-state=error]').waitFor({ state: 'attached' })
  assert.match(await preview.innerText(), /T_21_24\.utx/)
  await add('Textures/T_21_24.utx')
  await open('T_22_11.utx')
  await ready.waitFor()
  assert.equal(await ready.getAttribute('data-path'), 'Height.22_11_S')
  await add('SysTextures/L2Font-ru.utx')
  await page.locator('button[data-error]').waitFor()
  await open('Icon.utx')
  await total(5691)
  await page.setViewportSize({ width: 390, height: 844 })
  await preview.waitFor({ state: 'hidden' })
  await button('Просмотр').click()
  await ready.waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button('Пакеты').click()
  await page.getByText('Закрыть все пакеты').click()
  await button('Закрыть все').click()
  await loc('.start').waitFor()
  assert.deepEqual(problems, [])
  console.log('External P8, unsupported package isolation, mobile drawers, close and console: OK')
} finally { await browser.close() }
