/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { encode } from 'fast-png'
import { fixture } from './fixture.ts'
import { openUtx } from '../src/utx/index.ts'
import { createWorkspace } from '../src/sdk/index.ts'
import { defaults } from '../src/graphics/index.ts'
import { compute } from '../web/transfer/compute.ts'
import { Edits } from '../web/transfer/edits.ts'
import type { Images } from '../web/images.ts'
import type { Texture, Workspace } from '../web/workspace.ts'
import type { Drawing, Replacement, Task } from '../web/transfer/protocol.ts'

const { filename, bytes } = fixture()
const original = openUtx(filename, bytes)
const path = 'Group.Tile'
const draw = (visible = true): Drawing => ({ base: 'original', path, level: 0, session: 'test',
  template: { version: 2, layers: [{ ...defaults, kind: 'fill', opacity: 54, color: '#c536aa', visible }] } })

function session() {
  const row = { id: 'p:' + path, pack: 'p', path } as Texture
  const pack = { id: 'p', name: filename, path: filename, original: new File([bytes], filename),
    catalog: { textures: original.textures } }
  let current = pack.original
  const unpack = async (file: File) => openUtx(filename, new Uint8Array(await file.arrayBuffer()))
  const edits = new Edits({
    get: () => ({ packages: [pack] }),
    switchFiles(files: { file: File }[]) { current = files[0]?.file ?? current },
    library: { async transfer(_: string, t: Exclude<Task, { kind: 'unpack' }>) {
      return compute(t, await unpack(current), await unpack('original' in t && t.original || current), async () => {})
    } },
  } as unknown as Workspace, { clear() {} } as unknown as Images)
  function apply(edit: Replacement) {
    return edits.apply([{ row, edit }], new AbortController().signal, () => {})
  }
  return { edits, apply, row, output: async () => new Uint8Array(await current.arrayBuffer()) }
}

test('disabling the last layer keeps the document but does not publish a changed file; undo/redo restore both', async () => {
  const { apply, edits, output } = session()
  await apply(draw())
  const changed = await output()
  await apply(draw(false))
  assert.equal(edits.drafts.size, 0)
  assert.equal(edits.modified.size, 0)
  assert.deepEqual(edits.documents.get('p')!.result.edits, [draw(false)])
  assert.deepEqual(await output(), new Uint8Array(bytes))
  edits.undo()
  assert.deepEqual(await output(), changed)
  edits.redo()
  assert.deepEqual(edits.documents.get('p')!.result.edits, [draw(false)])
})

test('PNG then layer in separate UI transactions exactly matches a single SDK build and preview', async () => {
  const { apply, edits, output, row } = session()
  const data = Uint8Array.from({ length: 256 }, (_, i) => i % 4 === 3 ? 255 : (i * 111) % 251)
  const png = encode({ width: 8, height: 8, depth: 8, channels: 4, data })
  await apply({ path, level: 0, fit: 'exact', smooth: false, input: new File([new Uint8Array(png)], 'in.png') })
  const drawing = { ...draw(), base: 'current' as const }
  const preview = await edits.canvas(row, drawing, 'encoded')
  await apply(drawing)
  const sdk = createWorkspace([{ path: filename, bytes }])
  const result = await sdk.build({ version: 1, assets: [
    { id: 'png', kind: 'png', png, fit: 'exact', smooth: false },
    { id: 'fx', kind: 'template', template: drawing.template },
  ], operations: ['png','fx'].map(asset => ({ file: filename, id: asset, asset, texture: path, level: 0 })) })
  assert.deepEqual(await output(), result.outputs[0]!.bytes)
  assert.deepEqual(preview.pixels, openUtx(filename, result.outputs[0]!.bytes).pixels(path))
})
