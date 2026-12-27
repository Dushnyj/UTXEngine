import { Library, type Catalog, type Item } from './library.ts'
import type { Row } from './query.ts'

declare const WORKER_CODE: string

export interface Texture extends Row {
  pack: string
  item: Item
}
export interface Package {
  id: string
  original: File
  path: string
  name: string
  rows: Texture[]
  catalog?: Catalog
  error?: string
}
export interface Input { path: string; file: File }

export const describe = (e: unknown) => e instanceof Error ? e.message : String(e)
export const number = new Intl.NumberFormat('ru-RU')
export const dimensions = (t: { width: number; height: number }) => `${t.width} × ${t.height}`

export function fileInputs(files: FileList | File[]): Input[] {
  return Array.from(files, file => ({ path: file.webkitRelativePath || file.name, file }))
}

async function collect(entry: FileSystemEntry, out: Input[]) {
  if (entry.isFile) {
    if (!/\.(utx|png|jpe?g|bmp|webp|zip)$/i.test(entry.name)) return
    const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail))
    out.push({ file, path: entry.fullPath.replace(/^\//, '') })
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    for (;;) {
      const part = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
      if (!part.length) break
      for (const child of part) await collect(child, out)
    }
  }
}

export async function dropped(data: DataTransfer): Promise<Input[]> {
  const entries = Array.from(data.items, i => i.webkitGetAsEntry?.()).filter(e => !!e)
  if (!entries.length) return fileInputs(data.files)
  const out: Input[] = []
  for (const entry of entries) await collect(entry, out)
  return out
}

function rowsOf(pack: Package, catalog: Catalog): Texture[] {
  return catalog.textures.map(item => {
    const { path, width, height, format, levels } = item
    const dot = path.lastIndexOf('.')
    return {
      id: pack.id + ':' + path, file: pack.path, pack: pack.id, path, item, width, height, format,
      name: path.slice(dot + 1), group: dot < 0 ? '' : path.slice(0, dot),
      mips: levels.length, bytes: levels.reduce((n, m) => n + m.length, 0),
    }
  })
}

function createLibrary() {
  const url = URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' }))
  try { return new Library(new Worker(url, { name: 'UTX' })) }
  finally { URL.revokeObjectURL(url) }
}

// Files and the heavy snapshots stay in the worker. Only new package rows are materialized here.
export class Workspace {
  readonly library = createLibrary()
  private serial = 0
  private readonly packs = new Map<string, Package>()
  private readonly queue = new Set<string>()
  private running = false
  private timer = 0
  private listeners = new Set<() => void>()
  private snapshot = { packages: [] as Package[], revision: 0 }
  get = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private publish(changedFiles = false) {
    clearTimeout(this.timer)
    this.timer = 0
    this.snapshot = { packages: [...this.packs.values()], revision: this.snapshot.revision + Number(changedFiles) }
    this.listeners.forEach(fn => fn())
  }
  add(inputs: Input[]) {
    const entries = inputs.filter(e => /\.utx$/i.test(e.file.name))
    if (!entries.length) throw new Error('В выбранных файлах нет пакетов .utx')
    const sorted = entries.sort((a, b) => a.path.localeCompare(b.path, 'ru', { numeric: true }))
    const existing = new Set(Array.from(this.packs.values(), p => p.path.toLowerCase()))
    const opened = sorted.map(({ file, path }) => {
      const id = String(++this.serial)
      let label = path
      for (let n = 2; existing.has(label.toLowerCase()); n++) label = path + ' (' + n + ')'
      existing.add(label.toLowerCase())
      this.packs.set(id, { id, path: label, name: file.name, original: file, rows: [] })
      this.queue.add(id)
      return { id, file }
    })
    this.library.add(opened)
    this.publish(true)
    void this.drain()
    return opened.map(e => e.id)
  }
  // Only for verified builds with unchanged directories and level layouts.
  switchFiles(entries: { id: string; file: File }[]) {
    if (entries.some(e => !this.packs.has(e.id))) throw new Error('Один из пакетов уже закрыт.')
    this.library.add(entries)
    this.publish(true)
  }
  prioritize(id: string) {
    if (this.queue.delete(id)) {
      const pending = [...this.queue]
      this.queue.clear()
      this.queue.add(id)
      pending.forEach(key => this.queue.add(key))
    }
  }
  remove(ids: string[]) {
    this.library.remove(ids)
    for (const id of ids) {
      this.queue.delete(id)
      this.packs.delete(id)
    }
    this.publish(true)
  }
  private async drain() {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.size) {
        const id = this.queue.values().next().value!
        this.queue.delete(id)
        const pack = this.packs.get(id)!
        let next: Package
        try {
          const catalog = await this.library.index(id)
          next = { ...pack, catalog, rows: rowsOf(pack, catalog) }
        } catch (e) {
          next = { ...pack, error: describe(e) }
        }
        if (!this.packs.has(id)) continue
        this.packs.set(id, next)
        if (!this.timer) this.timer = window.setTimeout(() => this.publish(), 120)
      }
    } finally {
      this.running = false
      this.publish()
    }
  }
}
