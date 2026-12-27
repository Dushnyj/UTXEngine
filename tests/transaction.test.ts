/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { trimEdits } from '../web/transfer/history.ts'
import type { Draft } from '../web/transfer/edits.ts'
import { output } from '../web/transfer/output.ts'

test('cancellation during the final ZIP entry aborts before the download', async () => {
  const ctrl = new AbortController()
  const file = new Blob(['content'])
  const last = new Blob(['end'])
  const stream = last.stream.bind(last)
  last.stream = () => { ctrl.abort(); return stream() }
  await assert.rejects(output([
    { path: 'a.png', load: async () => file }, { path: 'b.png', load: async () => last },
  ], false, 'textures.zip', ctrl.signal, () => {}), { name: 'AbortError' })
})

test('history counts shared files once and drops the oldest revision that exceeds storage', () => {
  const revision = (file: File, input: File) => new Map([['a', { result: { file, edits: [{ input, path: 'a' }] } } as Draft]])
  const blob = (size: number) => new File([new Uint8Array(size)], 'a')
  const shared = blob(10000)
  const older = revision(blob(4000), shared)
  const newest = revision(blob(6000), shared)
  const history = [revision(blob(3000), shared), older, newest]
  trimEdits(history, 20512)
  assert.deepEqual(history, [older, newest])
  trimEdits(history, 15000)
  assert.equal(history.length, 0)
})
