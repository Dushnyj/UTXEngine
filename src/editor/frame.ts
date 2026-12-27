import { checkPixels, type Pixels } from '../utx/pixels.ts'

/** Editor operation. It knows nothing about package paths, formats or file I/O. */
export function frame(source: Pixels, rgb: readonly [number, number, number], thickness: number): Pixels {
  const { width, height } = source
  checkPixels(source, width, height)
  if (!Number.isInteger(thickness) || thickness < 1 || thickness * 2 > Math.min(width, height) ||
      rgb.length !== 3 || rgb.some(c => !Number.isInteger(c) || c < 0 || c > 255)) {
    throw new RangeError('Invalid frame thickness or colour')
  }
  const rgba = new Uint8Array(source.rgba)
  const color = [...rgb, 255]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (Math.min(x, y, width - x - 1, height - y - 1) < thickness) {
        rgba.set(color, (y * width + x) * 4)
      }
    }
  }
  return { width, height, rgba }
}
