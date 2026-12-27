/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { openUtx } from '../src/utx/index.ts'
import { exportPng } from '../src/transfer/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const copy = (name: string) => join(root, 'fixtures/local/Scryde', name)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(20_000)
  const problems: string[] = []
  page.on('pageerror', e => problems.push(e.message))
  page.on('dialog', d => d.accept())
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const canvas = page.locator('.art-paper canvas')
  const ready = () => page.locator('.art-paper canvas[data-state=ready]').waitFor()
  const layers = page.locator('.layer-list [data-kind=raster]')
  const strokeCount = () => layers.evaluateAll(rows => rows.reduce((n, row) => n + Number(row.getAttribute('data-strokes')), 0))
  const opacity = page.getByLabel('Непрозрачность — значение', { exact: true })
  const digest = () => canvas.evaluate(async (el: HTMLCanvasElement) => {
    const data = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
  })
  async function open(path: string, search: string) {
    await page.goto('about:blank')
    await page.goto(pathToFileURL(join(root, 'site/index.html')).href)
    await page.locator('#files').setInputFiles(copy(path))
    await page.getByRole('textbox', { name: 'Поиск текстур' }).fill(search)
    await page.locator('[data-testid=inspector] canvas[data-state=ready]').waitFor()
    await button('Редактор текстур').click()
    await ready()
  }

  // Read actual pixels on animation frames, not React state or the time a job was queued.
  // The worker spy exists only in this isolated test document.
  async function stroke(y: number, erase: boolean, steps: number) {
    await button(erase ? 'Ластик' : 'Кисть').click()
    await ready()
    const before = await strokeCount()
    const rect = (await canvas.boundingBox())!
    await page.mouse.move(rect.x + rect.width * .2, rect.y + rect.height * y)
    const probe = await canvas.evaluateHandle((el: HTMLCanvasElement, { y, erase }) => {
      const ctx = el.getContext('2d')!
      const x0 = Math.floor(el.width * .2), y0 = Math.floor(el.height * y)
      const alpha = () => ctx.getImageData(x0, y0, 1, 1).data[3]!
      const initial = alpha()
      const stats = { initial, frames: 0, first: -1, requests: 0, moves: 0 }
      const post = Worker.prototype.postMessage
      Worker.prototype.postMessage = new Proxy(post, {
        apply(target, worker, args) {
          if (args[0]?.task?.kind === 'canvas') stats.requests++
          return Reflect.apply(target, worker, args)
        },
      })
      const move = () => { stats.moves++ }
      el.addEventListener('pointermove', move)
      el.addEventListener('pointerdown', () => {
        const start = performance.now()
        function sample() {
          stats.frames++
          if (alpha() === (erase ? 0 : 255)) stats.first = performance.now() - start
          else if (performance.now() - start < 3000) requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      }, { once: true })
      return () => {
        Worker.prototype.postMessage = post
        el.removeEventListener('pointermove', move)
        return stats
      }
    }, { y, erase })
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width * .86, rect.y + rect.height * (y + .11), { steps })
    const stats = await probe.evaluate(read => read())
    await probe.dispose()
    const during = await strokeCount()
    const painted = await digest()
    await page.mouse.up()
    await ready()
    console.log(erase ? 'eraser' : 'brush', await canvas.getAttribute('width'), stats)
    assert.notEqual(stats.initial, erase ? 0 : 255, 'Test must change the sampled texel')
    assert(stats.first >= 0 && stats.frames <= 2, 'Stroke did not appear on the first two frames while moving')
    assert.equal(stats.requests, 0, 'Pointer movement must not resubmit the layer stack')
    assert.equal(during, before, 'Uncommitted stroke created a history entry')
    assert.equal(await strokeCount(), before + 1)
    assert.equal(await layers.count(), 1)
    assert.deepEqual(await digest(), painted, 'Finishing the stroke changed the preview')
  }

  const icon = 'SysTextures/Icon.utx'
  await open(icon, 'skill_i.skill1086')
  const source = await digest()
  const png = exportPng(openUtx('Icon.utx', readFileSync(copy(icon))), 'skill_i.skill1087')
  await page.locator('#art-image').setInputFiles({ name: 'stamp.png', mimeType: 'image/png', buffer: Buffer.from(png) })
  await page.locator('.layer-list [data-kind=image]').waitFor()
  await ready()
  const base = await digest()
  await stroke(.27, true, 45)
  const erased = await digest()
  assert.notDeepEqual(base, erased)
  await stroke(.27, false, 45)
  const painted = await digest()
  await button('Отменить действие').click()
  await ready()
  assert.deepEqual(await digest(), erased, 'Worker and incremental eraser disagree')
  await button('Повторить действие').click()
  await ready()
  assert.deepEqual(await digest(), painted, 'Worker and incremental brush disagree')
  await button('Основа').click()
  await ready()
  assert.deepEqual(await digest(), source)
  await button('Слои').click()
  await ready()
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + 5, box.y + 5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 5, box.y + 5, { steps: 4 })
  assert.notDeepEqual(await digest(), painted)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await ready()
  assert.deepEqual(await digest(), painted, 'Cancelled pixels survived')
  assert.equal(await strokeCount(), 2)

  await open('Textures/Oren_DEV_T.utx', 'De_Statue001')
  await stroke(.38, true, 95)
  await stroke(.38, false, 95)
  await open(icon, 'skill_i.skill1086')
  await button('Ластик').click()
  await opacity.fill('30')
  const stampAtCentre = async () => {
    const b = (await canvas.boundingBox())!
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    await ready()
  }
  await stampAtCentre()
  assert.notDeepEqual(await digest(), source, 'Layers must keep fractional alpha')
  await button('В UTX').click()
  await ready()
  assert.deepEqual(await digest(), source, 'A partial erase should preserve the DXT1 mask')
  await page.getByTestId('apply-editor').click()
  await page.locator('dialog.editor').waitFor({ state: 'hidden' })
  assert.equal(await button('Сохранить UTX').count(), 0, 'No binary change should be offered')
  await button('Редактор текстур').click()
  await ready()
  assert.equal(await strokeCount(), 1, 'A sub-threshold stroke is still an editable document')
  assert.notDeepEqual(await digest(), source)
  await button('Ластик').click()
  await opacity.fill('30')
  await button('В UTX').click()
  await ready()
  assert.deepEqual(await digest(), source)
  // Drawing from a comparison tab resumes the unquantized working surface.
  await stampAtCentre()
  assert.equal(await button('Слои').getAttribute('aria-pressed'), 'true')
  await button('В UTX').click()
  await ready()
  assert.notDeepEqual(await digest(), source, 'Two 30% erases should cross the DXT1 cutoff')
  assert.equal(await strokeCount(), 2)

  await open('Textures/T_22_11.utx', 'Height.22_11')
  await page.locator('.art-view').filter({ hasText: 'G16' }).waitFor()
  await button('Ластик').click()
  await opacity.fill('37')
  const original = await digest()
  for (let i = 0; i < 3; i++) await stampAtCentre()
  const live = await digest()
  assert.notDeepEqual(live, original)
  await button('Отменить действие').click()
  await ready()
  await button('Повторить действие').click()
  await ready()
  assert.deepEqual(await digest(), live, 'Native G16 replay and incremental projection differ')
  assert.equal(await strokeCount(), 3)
  console.log('Cancellation, history, DXT1 threshold, comparison tabs and G16 replay: OK')
  assert.deepEqual(problems, [])
} finally {
  await browser.close()
}
