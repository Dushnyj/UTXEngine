import type { TextureEdit, UtxPackage } from '../utx/index.ts'
import { decode } from '../utx/pixels.ts'
import { encodeG16 } from '../utx/g16.ts'
import { mapToIndices } from '../utx/p8.ts'
import { resize, type Fit } from './scale.ts'

export function toPixels(pkg: UtxPackage, path: string, image: TextureEdit['image']) {
  if ('rgba' in image) return image
  if (image.format === 'G16') return decode('G16', image.width, image.height, encodeG16(image))
  const masked = pkg.texture(path).palette!.masked
  return decode('P8', image.width, image.height, image.indices, { colors: pkg.palette(path), masked })
}

type Target = { path: string; level: number; fit: Fit; smooth: boolean }

/** Normalize once before either preview or encoding. Keep lossless native samples when possible. */
export function prepareReplacement(pkg: UtxPackage, edit: Target, source: TextureEdit['image']): TextureEdit {
  const { path, level, smooth, fit } = edit
  const info = pkg.texture(path)
  const m = info.levels[level]
  if (!m) throw new Error('Отсутствует MIP ' + level)
  let paddingIndex: number | undefined
  if ('format' in source && source.format === 'P8' && (m.width !== source.width || m.height !== source.height)) {
    if (smooth) source = toPixels(pkg, path, source)
    else if (fit === 'fit') {
      // Only quantize the transparent padding. Resampling the interior as RGBA
      // would merge distinct source indices with identical colours.
      const table = { colors: pkg.palette(path), masked: info.palette!.masked }
      const index = Uint8Array.of(0)
      const before = decode('P8', 1, 1, index, table)
      paddingIndex = mapToIndices(table, index, before, { width: 1, height: 1, rgba: new Uint8Array(4) })[0]
    }
  }
  if (info.format === 'G16' && 'rgba' in source) {
    for (let i = 0; i < source.rgba.length; i += 4) {
      const c = source.rgba
      if (c[i] !== c[i + 1] || c[i] !== c[i + 2] || c[i + 3] !== 255) {
        throw new Error('Для G16 нужен непрозрачный серый PNG. Для точных значений используйте 16 бит.')
      }
    }
  }
  const image = resize(source, m.width, m.height, fit, smooth, paddingIndex)
  // G16 has no alpha. Only the new letterbox pixels can be transparent here.
  if (info.format === 'G16' && fit === 'fit' && 'rgba' in image && image !== source) {
    for (let i = 3; i < image.rgba.length; i += 4) image.rgba[i] = 255
  }
  return { path, level, image }
}
