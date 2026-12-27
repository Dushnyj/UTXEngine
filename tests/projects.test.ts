/// <reference lib="dom" />
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './fixture.ts'
import { defaults } from '../src/graphics/index.ts'
import { openUtx } from '../src/utx/index.ts'
import { exportPng } from '../src/transfer/index.ts'
import { saveProject, readProject, matchProject, type ProjectState } from '../web/project/format.ts'
import type { Drawing } from '../web/transfer/protocol.ts'
import { resolveProject } from '../web/project/controller.ts'
import type { Package } from '../web/workspace.ts'

const { filename, bytes } = fixture()
const original = new File([bytes], filename)
const target = { file: filename, texture: 'Group.Tile' }
const edit: Drawing = { base: 'original', path: target.texture, session: 'one', level: 0,
  template: { version: 2, layers: [{ ...defaults, kind: 'fill', color: '#667711', visible: false }] },
  under: { templates: [], picture: { path: target.texture, level: 0, fit: 'exact', smooth: false,
    input: new File([new Uint8Array(exportPng(openUtx(filename, bytes), target.texture))], 'example.png') } },
}
const state: ProjectState = {
  documents: [{ file: filename, edit }], view: { size: 96, layout: 'small', bg: 1, selection: [target] },
  pending: { template: edit.template, level: 0, targets: [target] },
}

test('portable project preserves hidden layers, imported images, selected objects and uncommitted work', async () => {
  const sources = [{ path: filename, original }]
  const blob = await saveProject(state, sources)
  assert(!(await blob.text()).includes(bytes.toString('base64')))
  const project = await readProject(blob)
  await matchProject(project, sources)
  const restored = project.state.documents[0]!.edit
  assert('template' in restored)
  assert.equal(restored.session, edit.session)
  assert.deepEqual(restored.template, edit.template)
  assert.equal(restored.under!.picture!.input.name, 'example.png')
  assert.deepEqual(await restored.under!.picture!.input.arrayBuffer(), await edit.under!.picture!.input.arrayBuffer())
  assert.deepEqual(project.state.pending, state.pending)
  assert.deepEqual(project.state.view, state.view)
  await assert.rejects(matchProject(project, []), /Sample.utx/)
  const different = new File([new Uint8Array(bytes.length)], filename)
  await assert.rejects(matchProject(project, [{ path: filename, original: different }]), /Sample.utx/)
  const raw = JSON.parse(await blob.text())
  await assert.rejects(readProject(new Blob([JSON.stringify({ ...raw, version: 99 })])))
  await assert.rejects(readProject(new Blob([JSON.stringify({ ...raw, sources: [] })])))
})

test('a project pins the external palette owner and rejects missing or ambiguous dependencies', () => {
  const item = { ...openUtx(filename, bytes).texture(target.texture), format: 'P8' as const,
    palette: { masked: false, external: { packageName: 'Colors', path: 'Group.Palette' } } }
  const catalog = { textures: [item], container: 'GamekitData121', version: 123, licensee: 37 }
  const pack: Package = { id: '1', name: filename, path: filename, original, catalog, rows: [
    { ...item, item, pack: '1', id: '1:tile', name: 'Tile', group: 'Group', file: filename, mips: 2, bytes: 80 },
  ] }
  const owner: Package = { id: '2', name: 'Colors.utx', path: 'Folder/Colors.utx', original,
    catalog: { ...catalog, textures: [] }, rows: [] }
  assert.throws(() => resolveProject(state, [pack]), /Colors.utx/)
  assert.throws(() => resolveProject(state, [pack, owner, { ...owner, path: 'Colors.utx' }]), /Colors.utx/)
  const { sources, plans } = resolveProject(state, [pack, owner])
  assert.deepEqual(sources.map(s => s.path), [filename, owner.path])
  assert.deepEqual([...plans.keys()], ['1'])
  assert.throws(() => resolveProject({ ...state, pending: { ...state.pending!, level: 2 } }, [pack, owner]), /MIP 2/)
})

test('project restore rejects incompatible versions, duplicate roots and inconsistent session identities', async () => {
  const sources = [{ path: filename, original }]
  const other: Drawing = { ...edit, path: 'Group.Alt', session: 'two',
    template: { version: 2, layers: [{ ...defaults, kind: 'fill', color: '#ffffff' }] } }
  const blob = await saveProject({ ...state, documents: [...state.documents, { file: filename, edit: other }] }, sources)
  const raw = JSON.parse(await blob.text())
  const decode = () => readProject(new Blob([JSON.stringify(raw)]))
  assert.equal((await decode()).state.documents.length, 2)
  raw.recipe.rendererVersion = 2
  await assert.rejects(decode)
  raw.recipe.rendererVersion = 1
  raw.sources.push(raw.sources[0])
  await assert.rejects(decode)
  raw.sources.pop()
  raw.sessions[raw.recipe.operations.at(-1).id] = 'one'
  await assert.rejects(decode)
})
