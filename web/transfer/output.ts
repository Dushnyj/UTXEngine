import { Zip, ZipPassThrough } from 'fflate'
import type { Library } from '../library.ts'
import type { Texture } from '../workspace.ts'
import type { Draft, Progress } from './edits.ts'
import { imagePath, packagePath } from '../../src/transfer/index.ts'

type Output = { path: string; downloadName?: string; load: () => Promise<Blob> }
type Picker = { showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle> }
const pick = (globalThis as typeof globalThis & Picker).showDirectoryPicker
export const hasDirectory = !!pick
export type LevelChoice = 'top' | 'chain' | number

export function pngOutputs(lib: Library, rows: Texture[], level: LevelChoice, rgba: boolean): Output[] {
  return rows.flatMap(row => {
    const mips = level === 'chain' ? row.item.levels.map((_, i) => i) : [level === 'top' ? 0 : level]
    return mips.map(n => {
      const path = imagePath(row, n)
      const single = rows.length === 1 && mips.length === 1
      const name = single ? path.slice(row.file.lastIndexOf('/') + 1).replaceAll('/', '.') : ''
      return {
        path,
        ...(name && new TextEncoder().encode(name).length <= 255 && { downloadName: name }),
        load: async () => (await lib.transfer(row.pack, { kind: 'png', path: row.path, level: n, rgba })).blob,
      }
    })
  })
}

export function utxOutputs(drafts: Draft[]): Output[] {
  return drafts.map(({ pack, result }) => ({
    path: packagePath(drafts.length === 1 && /\.utx \(\d+\)$/i.test(pack.path) ? pack.original.name : pack.path),
    load: async () => result.file,
  }))
}

export function download(name: string, data: Blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

async function folder() {
  if (!pick) throw new Error('Выберите скачивание ZIP.')
  const base = await pick.call(window, { mode: 'readwrite' })
  // Always create an isolated output directory. Never open an input UTX for writing.
  const name = 'UTXEngine-' + crypto.randomUUID().slice(0, 12)
  const root = await base.getDirectoryHandle(name, { create: true })
  const dirs = new Map<string, FileSystemDirectoryHandle>()
  return { name, async write(path: string, data: Blob) {
    const parts = path.split('/')
    const filename = parts.pop()!
    let dir = root, key = ''
    for (const part of parts) {
      key += '/' + part
      dir = dirs.get(key) ?? await dir.getDirectoryHandle(part, { create: true })
      dirs.set(key, dir)
    }
    try {
      await dir.getFileHandle(filename)
      throw new Error('Файл уже существует: ' + path)
    } catch (e) {
      if (!(e instanceof DOMException) || e.name !== 'NotFoundError') throw e
    }
    const handle = await dir.getFileHandle(filename, { create: true })
    const stream = await handle.createWritable()
    try { await stream.write(data); await stream.close() }
    catch (e) { await stream.abort().catch(() => undefined); throw e }
  } }
}

function archive() {
  // PNG and UTX payloads are already encoded. Stream ZIP entries without re-compression.
  const blocks: BlobPart[] = []
  let length = 0
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    length += chunk.length
    if (length > 512 * 1024 * 1024) throw new Error('Архив превышает 512 МиБ. Выберите папку или уменьшите выборку.')
    blocks.push(new Uint8Array(chunk))
  })
  return {
    async write(path: string, blob: Blob, signal: AbortSignal) {
      const part = new ZipPassThrough(path)
      zip.add(part)
      const reader = blob.stream().getReader()
      try {
        for (;;) {
          const { value, done } = await reader.read()
          signal.throwIfAborted()
          if (done) break
          part.push(value)
        }
        part.push(new Uint8Array(0), true)
      } finally { reader.releaseLock() }
    },
    finish() { zip.end(); return new Blob(blocks, { type: 'application/zip' }) },
  }
}

export async function output(files: Output[], toFolder: boolean, archiveName: string,
  signal: AbortSignal, progress: Progress): Promise<string> {
  if (!files.length) throw new Error('Нечего выгружать.')
  const names = new Set<string>()
  for (const { path } of files) {
    const key = path.normalize('NFC').toLowerCase()
    if (names.has(key)) throw new Error('Два объекта претендуют на один путь: ' + path)
    names.add(key)
  }
  if (!toFolder && files.length > 65534) throw new Error('Для более чем 65 534 файлов выберите папку или разделите экспорт.')
  const dest = toFolder ? await folder() : null
  const zip = !dest && files.length > 1 ? archive() : null
  let done = 0
  try {
    for (const entry of files) {
      signal.throwIfAborted()
      progress(done, files.length, entry.path)
      const data = await entry.load()
      signal.throwIfAborted()
      if (dest) await dest.write(entry.path, data)
      else if (zip) await zip.write(entry.path, data, signal)
      else download(entry.downloadName ?? entry.path.split('/').pop()!, data)
      done++
    }
    signal.throwIfAborted()
    if (zip) download(archiveName, zip.finish())
    return dest ? `Записано: ${done} · ${dest.name}` : `Передано на скачивание: ${done}`
  } catch (e) {
    if (dest) {
      const message = signal.aborted ? 'Остановлено' : (e instanceof Error ? e.message : 'Ошибка записи')
      throw new Error(`${message}. В ${dest.name} записано: ${done} из ${files.length}.`)
    }
    throw e
  }
}
