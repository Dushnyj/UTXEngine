import { createUtx, type TextureSource } from '../../src/utx/index.ts'
import { sample } from '../native-fixture.ts'

// Use in-memory File payloads for Playwright. No local paths, private packages or screenshots.
function upload(name: string, bytes: Uint8Array) {
  return { name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) }
}
export type InputFile = ReturnType<typeof upload>

function pack(name: string, textures: TextureSource[]) {
  return upload(name, createUtx(name, textures).bytes)
}

function tile(path: string, format: TextureSource['format'], size: number, full = false): TextureSource {
  const rgba = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      rgba[i] = x * 7
      rgba[i + 1] = y * 5
      rgba[i + 2] = 90 + path.length
      rgba[i + 3] = format === 'DXT1' ? 255 : 255 - ((x + y) % 100)
    }
  }
  return { path, format, image: { width: size, height: size, rgba }, ...(full && { mips: 'full' }) }
}

export function icons(count = 2) {
  const textures = [tile('Skills.Haste', 'DXT1', 32), tile('Skills.Shield', 'DXT1', 32)]
  for (let n = 2; n < count; n++) {
    textures.push(tile((n % 2 ? 'Skills' : 'Items') + '.Icon_' + n, 'DXT1', 32))
  }
  return pack('Icon.utx', textures)
}

export function canvasFile() {
  return pack('Artwork.utx', [tile('Canvas', 'DXT1', 1024)])
}

export function effects() {
  return pack('Effects.utx', [
    tile('Pattern.Opaque', 'DXT1', 32, true), tile('Pattern.Hard', 'DXT3', 32, true),
    tile('Pattern.Soft', 'DXT5', 32, true), tile('Pattern.Raw', 'RGBA8', 32, true),
  ])
}

export function indexed() {
  const palette = Uint8Array.from({ length: 1024 }, (_, n) => n % 4 === 3 ? 255 : n >> 2)
  const indices = Uint8Array.from({ length: 128 * 128 }, (_, n) => n % 256)
  return pack('Art.utx', [{ path: 'Paint.Tile', format: 'P8', palette, mips: 'full',
    image: { format: 'P8', width: 128, height: 128, indices } }])
}

export function terrain() {
  const values = Uint16Array.from({ length: 256 * 256 }, (_, n) => n)
  return pack('Terrain.utx', [{ path: 'Height.Field', format: 'G16',
    image: { format: 'G16', width: 256, height: 256, values } }])
}

export function palettePair() {
  return { consumer: upload('Native.utx', sample(true).bytes), owner: upload('Colors.utx', sample().bytes) }
}
