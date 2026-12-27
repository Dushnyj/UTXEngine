import type { TextureEdit, TextureInfo } from '../utx/index.ts'
import type { Fit } from './scale.ts'

type Image = TextureEdit['image']
type Variant = { level: number; fit: Fit; smooth: boolean }

// Per package and per run. A local palette offset is meaningful only in this exact snapshot.
// The returned image is shared; composition and encoding must treat it as immutable.
export class Variants {
  private asset: object | undefined
  private readonly images = new Map<string, Image>()
  private bytes = 0

  key(asset: object, info: TextureInfo, { level, fit, smooth }: Variant) {
    if (asset !== this.asset) {
      this.images.clear()
      this.bytes = 0
      this.asset = asset
    }
    const mip = info.levels[level]!
    return JSON.stringify([info.format, info.palette, mip.width, mip.height, fit, smooth])
  }

  get(key: string) { return this.images.get(key) }

  set(key: string, image: Image) {
    const data = 'rgba' in image ? image.rgba : 'indices' in image ? image.indices : image.values
    if (this.bytes + data.buffer.byteLength > 64 * 1024 * 1024 || this.images.size >= 256) return
    this.images.set(key, image)
    this.bytes += data.buffer.byteLength
  }
}
