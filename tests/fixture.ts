// Small independently assembled Unreal package. No game assets or production serializers.
import { Buffer } from 'node:buffer'

const i32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeInt32LE(n)
  return [...b]
}
const compact = (n: number) => n < 64 ? [n] : [64 | (n & 63), n >> 6]
const ascii = (s: string) => [s.length + 1, ...Buffer.from(s, 'ascii'), 0]

export function fixture({ mixed = false, format = 'DXT1', levels = 2 }: {
  mixed?: boolean; format?: 'DXT1' | 'DXT3' | 'DXT5'; levels?: 2 | 3
} = {}) {
  const filename = 'Sample.utx'
  const names = ['None', 'Core', 'Class', 'Package', 'Engine', 'Texture', 'Group', 'Tile',
    'Format', 'UBits', 'VBits', 'USize', 'VSize', 'Alt']
  if (mixed) names.push('Shader')
  const table = names.flatMap(s => [...ascii(s), ...i32(0)])
  const first = 64 + table.length
  const body: number[] = [0]
  const imports = [
    1, 3, ...i32(0), 1, 1, 3, ...i32(0), 4, // Core and Engine
    1, 2, ...i32(-1), 3, 1, 2, ...i32(-2), 5, // Package and Texture
  ]
  const exports = [0x83, 0, ...i32(0), 6, ...i32(0), 1, ...compact(first)]
  const offsets: number[] = []
  const starts: number[] = []
  const entries: number[] = []
  for (const name of [7, 13]) {
    const start = first + body.length
    starts.push(start)
    const formatId = { DXT1: 3, DXT3: 7, DXT5: 8 }[format]
    body.push(8, 1, formatId, 9, 1, 3, 10, 1, 3, 11, 0x22, ...i32(8), 12, 0x22, ...i32(8), 0)
    body.push(...new Array<number>(36).fill(0), 1, ...ascii('test'), 0, 0, ...i32(0), levels)
    for (const bits of [3, 2, 1].slice(0, levels)) {
      const size = (bits === 3 ? 4 : 1) * (format === 'DXT1' ? 8 : 16)
      const offset = first + body.length + 4 + compact(size).length
      offsets.push(offset + 28)
      body.push(...i32(offset + size), ...compact(size), ...new Array<number>(size).fill(0),
        ...i32(1 << bits), ...i32(1 << bits), bits, bits)
    }
    entries.push(exports.length)
    exports.push(0x84, 0, ...i32(1), name, ...i32(0), ...compact(first + body.length - start), ...compact(start))
  }

  if (mixed) {
    imports.push(1, 2, ...i32(-2), 14)
    exports.push(0x85, 0, ...i32(1), 7, ...i32(0), 3, ...compact(first + body.length))
    body.push(0, 2, 0)
  }
  const count = mixed ? 4 : 3
  const im = first + body.length
  const ex = im + imports.length
  const header = [
    0xc1, 0x83, 0x2a, 0x9e, 123, 0, 37, 0, ...i32(1),
    ...i32(names.length), ...i32(64), ...i32(count), ...i32(ex), ...i32(mixed ? 5 : 4), ...i32(im),
    ...new Array<number>(16).fill(0), ...i32(1), ...i32(count), ...i32(names.length),
  ]
  const bytes = Buffer.concat([
    Buffer.from('GamekitData121', 'utf16le'),
    Buffer.from([...header, ...table, ...body, ...imports, ...exports].map(b => b ^ 0x11)), // Sample.utx
    Buffer.alloc(20, 0x5a),
  ])
  return { filename, bytes, offsets, starts, ex, entries }
}
