import test from 'node:test'
import assert from 'node:assert/strict'
import { waves } from '../web/transfer/waves.ts'
import type { Drawing } from '../web/transfer/protocol.ts'

const layer = (path: string, level: number): Drawing => ({
  path, level, template: { version: 1, layers: [] }, session: 'one', base: 'original',
})
test('large assemblies are bounded by decoded size and never split one MIP chain across builds', () => {
  const layouts = ['large','second','third'].map(path => ({
    path, levels: [{ width: 4096, height: 4096 }, { width: 2048, height: 2048 }],
  }))
  const edits = [layer('large', 0), layer('second', 0), layer('large', 1), layer('third', 0)]
  const batches = waves(layouts, edits)
  assert.deepEqual(batches.flat().sort((a,b) => a.path.localeCompare(b.path)), [edits[0], edits[2], edits[1], edits[3]])
  assert(batches.some(batch => batch.includes(edits[0]!) && batch.includes(edits[2]!)))
  assert(batches.length > 1)
  for (const batch of batches) assert(batch.reduce((n, e) => n + (e.level ? 16 : 64), 0) <= 128)
  assert.throws(() => waves(layouts, [layer('missing', 0)]))
  assert.throws(() => waves(layouts, [layer('second', 3)]))
})
