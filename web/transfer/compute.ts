import { UtxError, type Pixels, type TextureEdit, type UtxPackage } from '../../src/utx/index.ts'
import { exportPng, importPng, prepareReplacement, resize, toPixels } from '../../src/transfer/index.ts'
import { encodeFragment } from '../../src/graphics/index.ts'
import { createBrowserRasterizer } from '../../src/browser/index.ts'
import { buildSnapshot } from '../../src/sdk/workspace.ts'
import { SdkError } from '../../src/sdk/index.ts'
import { asTemplates, toRecipe } from './recipe.ts'
import type { Replacement, Result, Task } from './protocol.ts'
import { paint } from '../editor/render.ts'
import { maxWaveBytes } from './waves.ts'

export class TransferError extends Error {}

function bitmap(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d')
  if (!ctx) throw new TransferError('Браузер не поддерживает обработку изображения.')
  return ctx
}

async function proof({ width, height, rgba }: Pixels) {
  const source = bitmap(width, height)
  const data = new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.length)
  source.putImageData(new ImageData(data, width, height), 0, 0)
  const ratio = Math.min(1, 768 / Math.max(width, height))
  if (ratio === 1) return source.canvas.convertToBlob()
  const small = bitmap(Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio)))
  small.imageSmoothingQuality = 'high'
  small.drawImage(source.canvas, 0, 0, small.canvas.width, small.canvas.height)
  return small.canvas.convertToBlob()
}

async function picture(file: File, pkg: UtxPackage, path: string): Promise<TextureEdit['image']> {
  if (/\.png$/i.test(file.name) || file.type === 'image/png') {
    return importPng(new Uint8Array(await file.arrayBuffer()), pkg, path)
  }
  if (!/\.(jpe?g|bmp|webp)$/i.test(file.name)) throw new TransferError('Выберите PNG, JPEG, BMP или WebP.')
  const img = await createImageBitmap(file)
  try {
    const { width, height } = img
    if (!width || !height || width > 4096 || height > 4096) throw new TransferError('Предел изображения — 4096 × 4096.')
    const ctx = bitmap(width, height)
    ctx.drawImage(img, 0, 0)
    return { width, height, rgba: new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer) }
  } finally { img.close() }
}

export async function compute(task: Exclude<Task, { kind: 'unpack' }>, current: UtxPackage, source: UtxPackage,
  resolve: (path: string) => Promise<void>): Promise<Result> {
  if (task.kind === 'png') {
    await resolve(task.path)
    const bytes = exportPng(current, task.path, task.level, task.rgba)
    return { kind: 'png', blob: new Blob([new Uint8Array(bytes)], { type: 'image/png' }) }
  }
  try {
    if (task.kind === 'canvas') {
      const { path, level } = task.edit
      await resolve(path)
      const { image, raster } = await paint(task.edit, source, task.plane, task.thumbnail ?? false)
      if (task.plane === 'encoded' && !task.thumbnail) {
        const { pixels, blocks } = source.previewBlocks({ path, level, image })
        return { kind: 'canvas', pixels, ...(blocks && { blocks }) }
      }
      const result = task.plane === 'encoded' ? source.preview({ path, level, image }) : toPixels(source, path, image)
      const size = Math.max(result.width, result.height)
      const display = task.thumbnail && size > 64
        ? resize(result, Math.max(1, Math.round(result.width * 64 / size)),
          Math.max(1, Math.round(result.height * 64 / size)), 'stretch', true) : result
      if (!('rgba' in display)) throw new TransferError('Не удалось подготовить превью.')
      // Editing height maps requires the native samples, not their 8-bit projection.
      if (!task.thumbnail && task.plane === 'layers' && 'values' in image) {
        return { kind: 'canvas', pixels: display, heights: image.values, ...(raster && { raster }) }
      }
      return { kind: 'canvas', pixels: display, ...(raster && { raster }) }
    }
    if (task.kind === 'preview') {
      const { path, level, input } = task.edit
      await resolve(path)
      const raw = await picture(input, source, path)
      const edit = prepareReplacement(source, task.edit, raw)
      return {
        kind: 'preview', width: raw.width, height: raw.height,
        mode: 'format' in edit.image ? edit.image.format : 'RGBA',
        before: await proof(current.pixels(path, level)),
        scaled: await proof(toPixels(source, path, edit.image)),
        after: await proof(source.preview(edit)),
      }
    }
    return await assemble(task.edits, source, resolve)
  } catch (e) {
    if (e instanceof UtxError || e instanceof TransferError) throw e
    if (e instanceof SdkError) {
      const d = e.diagnostic
      throw new TransferError((d.texture ? d.texture + ' · MIP ' + d.level + ': ' : '') + d.message)
    }
    if (e instanceof DOMException) throw new TransferError('Изображение повреждено, недоступно или не поддерживается.')
    throw new TransferError(e instanceof Error ? e.message : String(e))
  }
}

async function freeze(file: File, source: UtxPackage, path: string) {
  if (file.size > 160 * 1024 * 1024) throw new TransferError('Файл изображения больше 160 МиБ.')
  if (/\.png$/i.test(file.name) || file.type === 'image/png') {
    return new File([await file.arrayBuffer()], file.name, { type: 'image/png' })
  }
  const image = await picture(file, source, path)
  if (!('rgba' in image)) throw new TransferError('Неверные данные изображения.')
  return new File([new Uint8Array(encodeFragment(image))], file.name, { type: 'image/png' })
}

// Resolve browser permissions and binary assets first. The SDK owns rendering, MIP ordering,
// quantization, encoding and verification for every accepted web transaction.
async function assemble(input: Replacement[], source: UtxPackage, resolve: (path: string) => Promise<void>): Promise<Result> {
  const frozen = new Map<File, File>()
  const records: Replacement[] = []
  let working = 0
  for (const spec of input) {
    const { path, level } = spec
    await resolve(path)
    const mip = source.texture(path).levels[level]
    if (!mip) throw new TransferError('Нет такого MIP-уровня.')
    working += mip.width * mip.height * 4
    if (working > maxWaveBytes) throw new TransferError('Превышен лимит памяти одного этапа сборки.')
    if ('template' in spec || spec.frozen) {
      records.push(spec)
      continue
    }
    let file = frozen.get(spec.input)
    if (!file) {
      file = await freeze(spec.input, source, path)
      frozen.set(spec.input, file)
    }
    records.push({ ...spec, frozen: true, input: file })
  }
  const { recipe } = await toRecipe(records.map(edit => ({ file: source.filename, edit })))
  const drawing = await createBrowserRasterizer(asTemplates(recipe.assets))
  try {
    const output = await buildSnapshot(source, recipe, { rasterize: drawing.rasterize })
    return {
      kind: 'assemble', file: new File([output.bytes], source.filename, { type: 'application/octet-stream' }),
      bytes: output.changedBytes, levels: output.changes.length, edits: records,
      changed: [...new Set(output.changes.map(m => m.path))],
    }
  } finally { drawing.close() }
}
