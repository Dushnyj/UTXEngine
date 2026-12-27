import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTemplate, serialize, type Template } from '../src/graphics/index.ts'

const layer = { visible: true, opacity: 70, blend: 'normal' as const }
const template: Template = { version: 1, layers: [
  { ...layer, kind: 'text', x: 25, y: 30, color: '#ffffff', bold: true, size: 32, text: 'Ю+4', outline: 2, outlineColor: '#110000', align: 'center' },
  { ...layer, kind: 'frame', thickness: 3.125, inset: 0, color: '#abc0f0' },
  { ...layer, kind: 'stroke', erase: false, size: 5, color: '#ffa000', points: [[0, 100], [91, 62]] },
] }

test('a saved layer stack restores order, fractional coordinates and unicode, never the source UTX', () => {
  const serialized = serialize(template)
  assert.deepEqual(parseTemplate(serialized), template)
  assert.throws(() => parseTemplate(serialized.replace('"version":1', '"version":42')))
})

test('templates are data only: reject invalid colours, invalid ranges, external URLs and large paths', () => {
  const shape = template.layers[1]!
  for (const bad of [null, 123, { ...shape, thickness: -1 }, { ...shape, opacity: 101 }, { ...shape, color: 'var(--x)' },
    { ...shape, visible: '1' }, { ...shape, blend: 'xor' }, { ...shape, kind: 'script' }, { ...shape, hiddenPayload: 1 },
    { ...template.layers[2], points: [[1, -8]] }, { ...template.layers[2], points: Array(65537).fill([0, 1]) },
    { ...layer, kind: 'image', src: 'https://example.org/a.png', x: 1, y: 2, width: 10, smooth: false },
    { ...layer, kind: 'image', src: 'data:image/svg+xml;base64,QQ==', x: 1, y: 2, width: 10, smooth: false }]) {
    assert.throws(() => parseTemplate(JSON.stringify({version: 1, layers: [bad]})))
  }
  assert.throws(() => parseTemplate(JSON.stringify({version: 1, layers: Array(999).fill(shape)})))
})
