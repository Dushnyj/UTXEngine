import type { TextureInfo } from '../src/utx/index.ts'
import type { Result, Task } from './transfer/protocol.ts'

export type Item = TextureInfo
export type Catalog = {
  textures: readonly Item[]
  container: string
  version: number
  licensee: number
}
export type Entry = { id: string; file: File }
export type Channel = 'RGBA' | 'RGB' | 'R' | 'G' | 'B' | 'A'
export type RenderRequest = { size: number } | { level: number; channel: Channel }

export type Command =
  | { kind: 'transfer'; id: string; seq: number; task: Task }
  | { kind: 'add'; entries: Entry[] }
  | { kind: 'remove'; ids: string[] }
  | { kind: 'index'; id: string; seq: number }
  | { kind: 'render'; id: string; seq: number; path: string; request: RenderRequest }

export type Response =
  | { kind: 'transfer'; seq: number; result: Result }
  | { kind: 'index'; seq: number; catalog: Catalog }
  | { kind: 'render'; seq: number; bitmap: ImageBitmap }
  | { kind: 'error'; seq: number; message: string }

type Ticket = { id: string; reject(error: Error): void } & (
  | { kind: 'transfer'; resolve(result: Result): void }
  | { kind: 'index'; resolve(catalog: Catalog): void }
  | { kind: 'render'; resolve(bitmap: ImageBitmap): void }
)

/** Owns the worker. A successful render transfers ownership of the bitmap to the caller. */
export class Library {
  readonly #worker: Worker
  readonly #pending = new Map<number, Ticket>()
  #seq = 0
  #closed?: Error

  constructor(worker: Worker) {
    this.#worker = worker
    worker.onmessage = ({ data }: MessageEvent<Response>) => {
      const ticket = this.#pending.get(data.seq)
      this.#pending.delete(data.seq)
      if (data.kind === 'render') {
        if (ticket?.kind === 'render') return ticket.resolve(data.bitmap)
        data.bitmap.close() // Removed while decoding: never hand old data to a new file with the same id.
      }
      if (!ticket) return
      if (data.kind === 'index' && ticket.kind === 'index') ticket.resolve(data.catalog)
      else if (ticket.kind === 'transfer' && data.kind === 'transfer') ticket.resolve(data.result)
      else ticket.reject(new Error(data.kind === 'error' ? data.message : 'Некорректный ответ обработчика UTX.'))
    }
    worker.onerror = () => this.#stop(new Error('Ошибка фонового обработчика UTX. Обновите страницу.'))
    worker.onmessageerror = () => this.#stop(new Error('Не удалось получить данные из обработчика UTX.'))
  }

  #post(command: Command) {
    if (this.#closed) throw this.#closed
    this.#worker.postMessage(command)
  }

  #cancel(ids: Set<string>) {
    for (const [seq, ticket] of this.#pending) {
      if (!ids.has(ticket.id)) continue
      this.#pending.delete(seq)
      ticket.reject(new DOMException('Пакет закрыт или заменён.', 'AbortError'))
    }
  }

  add(entries: Entry[]) {
    this.#post({ kind: 'add', entries })
    this.#cancel(new Set(entries.map(entry => entry.id)))
  }

  remove(ids: string[]) {
    this.#post({ kind: 'remove', ids })
    this.#cancel(new Set(ids))
  }

  index(id: string): Promise<Catalog> {
    return new Promise((resolve, reject) => {
      const seq = ++this.#seq
      this.#post({ kind: 'index', id, seq })
      this.#pending.set(seq, { kind: 'index', id, resolve, reject })
    })
  }

  render(id: string, path: string, request: RenderRequest): Promise<ImageBitmap> {
    return new Promise((resolve, reject) => {
      const seq = ++this.#seq
      this.#post({ kind: 'render', id, path, request, seq })
      this.#pending.set(seq, { kind: 'render', id, resolve, reject })
    })
  }

  async transfer<T extends Task>(id: string, task: T): Promise<Extract<Result, { kind: T['kind'] }>> {
    const result = await new Promise<Result>((resolve, reject) => {
      const seq = ++this.#seq
      this.#post({ kind: 'transfer', id, seq, task })
      this.#pending.set(seq, { kind: 'transfer', id, resolve, reject })
    })
    if (result.kind !== task.kind) throw new Error('Несовместимый ответ обработчика.')
    return result as Extract<Result, { kind: T['kind'] }>
  }

  #stop(reason: Error) {
    if (this.#closed) return
    this.#closed = reason
    this.#worker.terminate()
    for (const { reject } of this.#pending.values()) reject(reason)
    this.#pending.clear()
  }

  destroy() {
    this.#stop(new DOMException('Обозреватель закрыт.', 'AbortError'))
  }
}
