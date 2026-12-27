import type { Library, RenderRequest } from './library.ts'
import { describe, type Texture } from './workspace.ts'

type Done = (image: ImageBitmap | null, error?: string) => void
type Job = { row: Texture; request: RenderRequest; callbacks: Set<Done> }

// An unsubscribed cell no longer occupies a place in the decode queue. Bitmaps are
// consumed synchronously: canvases own their pixels and never hold an evicted bitmap.
export class Images {
  private cache = new Map<string, ImageBitmap>()
  private used = 0
  private waiting = new Map<string, Job>()
  private busy = false
  private epoch = 0
  private readonly library: Library
  constructor(library: Library) { this.library = library }

  load(row: Texture, request: RenderRequest, revision: number, done: Done) {
    const ref = row.item.palette
    const key = JSON.stringify([row.id, request, ref && 'external' in ref ? revision : 0])
    const bitmap = this.cache.get(key)
    if (bitmap) {
      this.cache.delete(key)
      this.cache.set(key, bitmap)
      done(bitmap)
      return
    }
    let job = this.waiting.get(key)
    if (!job) {
      job = { row, request, callbacks: new Set() }
      this.waiting.set(key, job)
    }
    job.callbacks.add(done)
    if (!this.busy) queueMicrotask(() => void this.pump())
    return () => {
      job.callbacks.delete(done)
      if (!job.callbacks.size && this.waiting.get(key) === job) this.waiting.delete(key)
    }
  }

  private async pump() {
    if (this.busy) return
    this.busy = true
    try {
      while (this.waiting.size) {
        let [key, job] = this.waiting.entries().next().value!
        for (const pair of this.waiting) {
          if ('level' in pair[1].request) { [key, job] = pair; break }
        }
        const generation = this.epoch
        let image: ImageBitmap | null = null, error: string | undefined
        try {
          image = await this.library.render(job.row.pack, job.row.path, job.request)
        } catch (e) { error = describe(e) }
        if (generation !== this.epoch || this.waiting.get(key) !== job) {
          image?.close()
          continue
        }
        this.waiting.delete(key)
        if (image) {
          this.cache.set(key, image)
          this.used += image.width * image.height * 4
          while (this.used > 80 * 1024 * 1024 || this.cache.size > 1600) {
            const [id, old] = this.cache.entries().next().value!
            this.cache.delete(id)
            this.used -= old.width * old.height * 4
            old.close()
          }
        }
        job.callbacks.forEach(done => done(image, error))
      }
    } finally { this.busy = false }
  }

  clear() {
    this.epoch++
    this.waiting.clear()
    this.cache.forEach(image => image.close())
    this.cache.clear()
    this.used = 0
  }
}
