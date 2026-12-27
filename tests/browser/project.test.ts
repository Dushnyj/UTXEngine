/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { fixture } from '../fixture.ts'
import { readProject } from '../../web/project/format.ts'

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.setDefaultTimeout(12000)
  const problems: string[] = []
  page.on('pageerror', e => problems.push(e.message))
  page.on('console', m => { if (['warning', 'error'].includes(m.type())) problems.push(m.text()) })
  page.on('dialog', d => d.accept())
  page.on('request', r => { if (/^https?:/i.test(r.url())) problems.push(r.url()) })
  const loc = (s: string) => page.locator(s)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const modal = page.getByRole('dialog')
  const { filename, bytes } = fixture()
  const open = async (buffer = bytes) => {
    await loc('#files').setInputFiles({ name: filename, mimeType: 'application/octet-stream', buffer })
    await loc('[data-pending="0"][data-packages="1"]').waitFor()
    await loc('[data-testid=inspector] canvas[data-state=ready]').waitFor()
  }
  const projects = () => button('Проекты').click()
  const frame = loc('.layer-list [data-kind=frame]')
  const editor = async () => {
    await button('Редактор текстур').click()
    await loc('dialog.editor canvas[data-state=ready]').waitFor()
  }
  const apply = async () => {
    await page.getByTestId('apply-editor').click()
    await modal.waitFor({ state: 'hidden' })
  }
  const autosaved = async (unfinished: boolean) => {
    const end = Date.now() + 12000
    while (Date.now() < end) {
      const current = await page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((ok, fail) => {
          const request = indexedDB.open('utx-engine.projects')
          request.onsuccess = () => ok(request.result)
          request.onerror = () => fail(request.error)
        })
        try {
          return await new Promise<boolean | undefined>(ok => {
            const req = db.transaction('recent').objectStore('recent').index('updated').openCursor(null, 'prev')
            req.onsuccess = () => ok(req.result?.value.unfinished)
          })
        } finally { db.close() }
      })
      if (current === unfinished) return
      await new Promise(resolve => setTimeout(resolve, 125))
    }
    if (!await modal.count()) await projects()
    await loc('.project-row, .transfer-error').first().waitFor({ timeout: 2000 }).catch(() => {})
    throw new Error(`Expected unfinished=${unfinished}: ${await modal.innerText()} / ${problems.join(', ')}`)
  }
  await page.goto(new URL('../../site/index.html', import.meta.url).href)
  await projects()
  await button('Закрыть').click()
  await open()
  await editor()
  await button('Рамка').click()
  await frame.waitFor()
  await autosaved(true)
  await page.reload()
  await open()
  await projects()
  await button('Восстановить').click()
  await frame.waitFor()
  await apply()
  await button('Сохранить UTX').waitFor()
  await autosaved(false)

  await editor()
  await frame.locator('button').first().click()
  await apply()
  assert.equal(await button('Сохранить UTX').count(), 0)
  await projects()
  const [file] = await Promise.all([page.waitForEvent('download'), button('Скачать проект').click()])
  assert.equal(file.suggestedFilename(), 'UTXEngine.utxproj')
  const buffer = readFileSync(await file.path())
  await file.delete()
  const project = await readProject(new Blob([new Uint8Array(buffer)]))
  assert.equal(project.state.documents.length, 1)
  const edit = project.state.documents[0]!.edit
  assert('template' in edit && edit.template.layers[0]!.visible === false)
  const load = () => loc('#project-file').setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer })
  await page.reload()
  await open(fixture({ format: 'DXT3' }).bytes)
  await projects()
  await load()
  await modal.getByText('Оригинал изменился', { exact: false }).waitFor()
  assert.equal(await button('Сохранить UTX').count(), 0)
  await page.reload()
  await open()
  await projects()
  await load()
  await modal.waitFor({ state: 'hidden' })
  await editor()
  await frame.waitFor()
  await frame.locator('button').first().click()
  await apply()
  await button('Сохранить UTX').waitFor()
  await autosaved(false)
  await page.setViewportSize({ width: 390, height: 844 })
  await projects()
  await loc('.project-row').first().waitFor()
  assert(await modal.evaluate(e => e.scrollWidth <= e.clientWidth))
  const toggle = modal.getByRole('checkbox')
  await toggle.uncheck()
  const remove = button('Удалить автосохранение')
  while (await remove.count()) {
    const n = await remove.count()
    await remove.first().click()
    await page.waitForFunction(before => document.querySelectorAll('.project-row').length < before, n)
  }
  await page.reload()
  await projects()
  assert(!await toggle.isChecked())
  assert.deepEqual(problems, [])
  console.log('Project OK: draft, recovery, hidden layers, download, hash mismatch, reopen, mobile, clear, opt out')
} finally { await browser.close() }
