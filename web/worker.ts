import { MAX_FILE_BYTES, openUtx, readPalette, UtxError, type PaletteLink, type UtxPackage } from '../src/utx/index.ts'
import { readEnvelope } from '../src/utx/envelope.ts'
import { author, type Job } from './author.ts'
import type { Command, Item, RenderRequest, Response } from './library.ts'
import { compute, TransferError } from './transfer/compute.ts'
import { archiveImages, ArchiveError } from './transfer/archive.ts'

// Classic dedicated worker, compiled alongside the UI with the shared DOM library.
declare function postMessage(reply: Response, transfer?: Transferable[]): void

const files = new Map<string, File>()
type Snapshot = { pkg: UtxPackage; imports: Map<PaletteLink, Uint8Array>; size: number }
const packages = new Map<string, Snapshot>()
let retained = 0

class DisplayError extends Error {}

function describe(error: unknown) {
  if (error instanceof DisplayError || error instanceof TransferError || error instanceof ArchiveError) return error.message
  if (error instanceof UtxError) {
    switch (error.code) {
      case 'container': return 'Неподдерживаемый контейнер UTX.'
      case 'profile': return 'Неподдерживаемая версия пакета или неверное исходное имя файла.'
      case 'directory': return 'Ошибка каталога объектов UTX.'
      case 'texture': return 'Не удалось прочитать текстуру или палитру.'
      case 'edit': return 'Текстура или MIP-уровень не найдены.'
      default: return 'Файл повреждён или имеет неподдерживаемую структуру.'
    }
  }
  if (error instanceof DOMException) return 'Нет доступа к файлу. Откройте его заново.'
  return 'Не удалось обработать данные UTX.'
}

async function readFile(file: File) {
  if (file.size > MAX_FILE_BYTES) throw new DisplayError('Размер UTX превышает 192 МиБ.')
  // Refuse unknown containers before requesting the full payload.
  readEnvelope(file.name, new Uint8Array(await file.slice(0, 64).arrayBuffer()))
  return new Uint8Array(await file.arrayBuffer())
}

function forget(id: string) {
  const snapshot = packages.get(id)
  if (snapshot) {
    packages.delete(id)
    retained -= snapshot.size
  }
}

async function load(file: File): Promise<Snapshot> {
  const imports = new Map<PaletteLink, Uint8Array>()
  const pkg = openUtx(file.name, await readFile(file), { resolvePalette: link => imports.get(link) })
  return { pkg, imports, size: file.size }
}

async function open(id: string, file = files.get(id)): Promise<Snapshot> {
  const cached = packages.get(id)
  if (cached) {
    packages.delete(id)
    packages.set(id, cached)
    return cached
  }
  if (!file) throw new DisplayError('Пакет не открыт.')
  // Limit retained source bytes and the number of decoded directories independently.
  for (const key of packages.keys()) {
    if (retained + file.size <= MAX_FILE_BYTES && packages.size < 12) break
    forget(key)
  }
  const snapshot = await load(file)
  packages.set(id, snapshot)
  retained += file.size
  return snapshot
}

async function resolveColors(link: PaletteLink) {
  // Package names are object references, never paths to read from the filesystem.
  const name = link.packageName + '.utx'
  const matches = [...files.values()].filter(f => f.name.toLowerCase() === name.toLowerCase())
  if (!matches.length) throw new DisplayError(`Для палитры откройте файл ${name}.`)
  if (matches.length > 1) throw new DisplayError(`Несколько файлов ${name}. Оставьте один для чтения палитры.`)
  const owner = matches[0]!
  const source = await readFile(owner)
  try {
    return readPalette(owner.name, source, link.path)
  } catch (error) {
    if (error instanceof UtxError && error.code === 'texture') {
      throw new DisplayError(`В ${owner.name} нет однозначной палитры ${link.path}.`)
    }
    throw error
  }
}

function thumbnailLevel(info: Item, size: number) {
  if (!Number.isInteger(size) || size < 1) throw new DisplayError('Недопустимый размер миниатюры.')
  // Keep the smallest available level that doesn't need scaling up.
  let index = 0
  for (const [i, level] of info.levels.entries()) {
    if (Math.max(level.width, level.height) < size) break
    index = i
  }
  return index
}

function surface(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new DisplayError('Браузер не поддерживает рисование в фоновом потоке.')
  return context
}

async function ensurePalette({ pkg, imports }: Snapshot, path: string) {
  const info = pkg.texture(path)
  if (info.palette && 'external' in info.palette) {
    const link = info.palette.external
    if (!imports.has(link)) imports.set(link, await resolveColors(link))
  }
}

async function render(snapshot: Snapshot, path: string, request: RenderRequest) {
  const { pkg } = snapshot
  const info = pkg.texture(path)
  const level = 'size' in request ? thumbnailLevel(info, request.size) : request.level
  await ensurePalette(snapshot, path)
  const { width, height, rgba } = pkg.pixels(path, level)
  // Extract channels before the canvas premultiplies RGB by alpha. In particular
  // RGB under a fully transparent pixel is not recoverable from getImageData().
  if ('channel' in request && request.channel !== 'RGBA') {
    const offset = 'RGBA'.indexOf(request.channel)
    for (let i = 0; i < rgba.length; i += 4) {
      if (request.channel !== 'RGB') rgba[i] = rgba[i + 1] = rgba[i + 2] = rgba[i + offset]!
      rgba[i + 3] = 255
    }
  }
  const pixels = rgba.buffer instanceof ArrayBuffer
    ? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length)
    : new Uint8ClampedArray(rgba)
  const source = surface(width, height)
  source.putImageData(new ImageData(pixels, width, height), 0, 0)
  const extent = Math.max(width, height)
  if ('level' in request || request.size >= extent) return source.canvas.transferToImageBitmap()
  const scale = request.size / extent
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const target = surface(w, h)
  target.imageSmoothingQuality = 'high'
  target.drawImage(source.canvas, 0, 0, w, h)
  return target.canvas.transferToImageBitmap()
}

async function handle(command: Command) {
  if (command.kind === 'add' || command.kind === 'remove') {
    // openUtx caches resolved colours internally. Do not retain a stale or now ambiguous owner.
    for (const [id, snapshot] of packages) if (snapshot.imports.size) forget(id)
    if (command.kind === 'add') {
      for (const { id, file } of command.entries) {
        forget(id)
        forget('base:' + id)
        files.set(id, file)
      }
    } else {
      for (const id of command.ids) {
        forget(id)
        forget('base:' + id)
        files.delete(id)
      }
    }
    return
  }

  const { seq } = command
  try {
    if (command.kind === 'transfer') {
      const { task } = command
      if (task.kind === 'unpack') {
        const inputs = await archiveImages(task.file)
        postMessage({ seq, kind: 'transfer', result: { kind: 'unpack', inputs } })
        return
      }
      const snapshot = await open(command.id)
      let source = snapshot
      if (task.kind !== 'png' && task.original) {
        // Only a preview reads a stable base. Assembly can pass an intermediate
        // snapshot that already contains earlier disjoint waves of the same job.
        source = task.kind === 'assemble' ? await load(task.original) : await open('base:' + command.id, task.original)
      }
      const result = await compute(task, snapshot.pkg, source.pkg, async path => {
        await ensurePalette(snapshot, path)
        if (source !== snapshot) await ensurePalette(source, path)
      })
      const transfer: Transferable[] = []
      if (result.kind === 'canvas') {
        transfer.push(result.pixels.rgba.buffer)
        if (result.heights) transfer.push(result.heights.buffer)
        if (result.blocks) transfer.push(result.blocks.mask.buffer)
        if (result.raster) {
          for (const s of [result.raster.bottom, result.raster.ink]) {
            transfer.push('rgba' in s ? s.rgba.buffer : s.values.buffer)
          }
        }
      }
      postMessage({ seq, kind: 'transfer', result }, transfer)
      return
    }
    const snapshot = await open(command.id)
    if (command.kind === 'index') {
      const { textures, container, version, licensee } = snapshot.pkg
      postMessage({ seq, kind: 'index', catalog: { textures, container, version, licensee } })
    } else {
      const bitmap = await render(snapshot, command.path, command.request)
      postMessage({ seq, kind: 'render', bitmap }, [bitmap])
    }
  } catch (error) {
    postMessage({ seq, kind: 'error', message: describe(error) })
  }
}

// File.arrayBuffer() yields to the event loop: serialize mutations and loads so that a
// delayed read cannot repopulate the LRU after removal, or race another large allocation.
let queue = Promise.resolve()
globalThis.onmessage = ({ data }: MessageEvent<Command | { kind: 'author'; job: Job }>) => {
  if (data.kind === 'author') {
    void author(data.job).then(result => self.postMessage(result),
      e => self.postMessage({ kind: 'error', message: e instanceof Error ? e.message : 'Ошибка сборки UTX.' }))
    return
  }
  queue = queue.then(() => handle(data))
}
