import assert from 'node:assert/strict'
import test from 'node:test'
import { zipSync } from 'fflate'
import { archiveImages } from '../web/transfer/archive.ts'

test('PNG paths survive ZIP import; unrelated files never appear as inputs', async () => {
  const name = 'Icon.utx/skill_i/skill1086.png'
  const bytes = Uint8Array.of(1,2,3)
  const result = await archiveImages(new File([zipSync({ [name]: bytes, 'notes.txt': bytes })], 'set.zip'))
  assert.equal(result.length, 1)
  assert.equal(result[0]!.path, name)
  assert.equal(result[0]!.file.name, 'skill1086.png')
  assert.deepEqual(new Uint8Array(await result[0]!.file.arrayBuffer()), bytes)
})

test('malformed ZIPs, non-relative paths and case collisions are rejected before matching', async () => {
  const x = Uint8Array.of(11)
  const invalid = [x, zipSync({ 'A.png': x, 'a.png': x }), zipSync({ '../image.png': x }), zipSync({ 'test.exe': x })]
  for (const data of invalid) await assert.rejects(archiveImages(new File([new Uint8Array(data)], 'bad.zip')))
})
