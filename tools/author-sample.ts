import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createUtx, inspectAuthoredUtx, type TextureSource } from '../src/sdk/index.ts'
import { openUtx } from '../src/utx/index.ts'

// Deliberately high contrast and distinguishable by shape at 16 px. No client assets.
function mark(index: 1 | 2): TextureSource {
  const rgba = new Uint8Array(32 * 32 * 4)
  const ink = index === 1 ? [48, 236, 255] : [255, 164, 32]
  const digit = index === 1 ? ['010','110','010','010','111'] : ['111','001','111','100','111']
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const border = Math.min(x, y, 31 - x, 31 - y)
    const lit = digit[Math.floor((y - 6) / 4)]?.[Math.floor((x - 10) / 4)] === '1'
    const color = lit ? [255,255,255] : border === 1 || border === 2 ? ink : ink.map(v => v * (32 - y) / 128)
    rgba.set([...color, 255], (y * 32 + x) * 4)
  }
  return { path: 'pah_000' + index, format: 'DXT1', image: { width: 32, height: 32, rgba } }
}

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const folder = join(root, 'exports')
mkdirSync(folder, { recursive: true })
assert.equal(realpathSync(folder), folder)
const { filename, bytes } = createUtx('ProAtHome_Icons.utx', [mark(1), mark(2)], {
  guid: Uint8Array.of(0x9c,0x24,0xad,0x43,0x82,0x6a,0x49,0x86,0xb7,0xa9,0x8e,0x63,0x9b,0x14,0xde,0x40),
})
const output = join(folder, filename)
if (!existsSync(output)) writeFileSync(output, bytes, { flag: 'wx' })
assert.equal(realpathSync(output), output)
const saved = readFileSync(output)
assert(saved.equals(bytes), 'Another file already exists at the sample destination. Nothing was overwritten.')
const infos = inspectAuthoredUtx(filename, saved)
assert.deepEqual(infos.map(t => t.path), ['pah_0001', 'pah_0002'])
const pkg = openUtx(filename, saved)
assert.notDeepEqual(pkg.pixels('pah_0001'), pkg.pixels('pah_0002'))
console.log(output, saved.length, 'bytes')
for (const info of infos) console.log('ProAtHome_Icons.' + info.path, info.format, info.width, info.height)
