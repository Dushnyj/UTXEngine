import { openUtx } from '../src/utx/index.ts'

const le = (n: number) => [n & 255, (n >> 8) & 255, 0, 0]
const index = (n: number) => n < 64 ? [n] : [(n & 63) | 64, n >> 6]

// Two P8s with a shared palette (including duplicate colours), and one G16.
// Three real mip records each. No game data and no engine serializers.
export function sample(external = false) {
  const names = ['None', 'Core', 'Engine', 'Class', 'Package', 'Texture', 'Palette', 'Format',
    'USize', 'VSize', 'UBits', 'VBits', 'bMasked', 'Colors', 'A', 'B', 'Terrain']
  if (external) names.push('Colors')
  const table = names.flatMap(s => [s.length + 1, ...Buffer.from(s), 0, ...le(0)])
  const first = 64 + table.length
  const colors = new Uint8Array(1024)
  for (let i = 0; i < 256; i++) colors.set([i, i, i, 255], i * 4)
  colors.set([5, 5, 5, 255], 6 * 4)
  const data = [0, ...index(256), ...colors]
  const imports = [1, 4, ...le(0), 2, 1, 3, 255, 255, 255, 255, 5, 1, 3, 255, 255, 255, 255, 6]
  // Core.Package Colors, then Engine.Palette Colors.Colors (import index -5).
  if (external) imports.push(1, 4, ...le(0), 17, 2, 6, 252, 255, 255, 255, 13)
  const exports = [0x83, 0, ...le(0), 13, ...le(0), ...index(data.length), ...index(first)]
  for (const id of [14, 15, 16]) {
    const start = first + data.length
    if (id === 16) data.push(7, 1, 10)
    else data.push(6, 5, external ? 0x85 : 1)
    if (id === 15) data.push(12, 0x83)
    data.push(8, 34, ...le(4), 9, 34, ...le(4), 10, 1, 2, 11, 1, 2, 0, 3)
    for (const bits of [2, 1, 0]) {
      const w = 1 << bits
      const bytes = id === 16 ? [0x34, 0x12] : [6]
      const payload = Array<number[]>(w * w).fill(bytes).flat()
      data.push(...le(first + data.length + 5 + payload.length), ...index(payload.length),
        ...payload, ...le(w), ...le(w), bits, bits)
    }
    exports.push(0x82, 0, ...le(0), id, ...le(0), ...index(first + data.length - start), ...index(start))
  }

  const im = first + data.length
  const bytes = Uint8Array.of(0xc1, 0x83, 0x2a, 0x9e, 123, 0, 0, 0, ...le(1),
    ...le(names.length), ...le(64), ...le(4), ...le(im + imports.length), ...le(external ? 5 : 3), ...le(im),
    ...new Uint8Array(16), ...le(1), ...le(4), ...le(names.length), ...table, ...data, ...imports, ...exports)
  return { bytes, pkg: openUtx('Native.utx', bytes) }
}
