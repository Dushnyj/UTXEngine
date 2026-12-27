import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { defaults } from '../../src/graphics/index.ts'
import { openUtx } from '../../src/utx/index.ts'
import { createWorkspace, parseRecipe, serializeRecipe, type Recipe } from '../../src/sdk/index.ts'

const copy = (name: string) => readFileSync(new URL('../../fixtures/local/Scryde/' + name, import.meta.url))
const draft = (file: string, texture: string): Recipe => ({
  version: 1,
  assets: [{ id: 'fx', kind: 'template', template: { version: 1, layers: [
    { ...defaults, kind: 'frame', thickness: 5, inset: 0, color: '#fc3e2e' },
  ] } }],
  operations: [{ file, texture, asset: 'fx', level: 0, id: 'op' }],
})

test('literal slash in an Unreal object is not a filesystem separator', async () => {
  const path = 'SysTextures/L2UI_SCRYDE.utx'
  const sdk = createWorkspace([{ path, bytes: copy(path) }])
  const recipe = parseRecipe(serializeRecipe(draft(path, 'helper_nav.hp1/2x')))
  const { report } = await sdk.preflight(recipe)
  assert(report.ok)
  assert.equal(report.operations[0]!.observed!.width, 16)
})

test('P8 pin includes external colors even when the target package is unchanged', async () => {
  const path = 'Textures/T_22_11.utx', name = 'T_21_24.utx'
  const input = { path, bytes: copy(path) }
  const owner = { path: 'Textures/' + name, bytes: copy('Textures/' + name) }
  const recipe = draft(path, 'Height.22_11_S')
  const missing = await createWorkspace([input]).preflight(recipe)
  assert.equal(missing.report.diagnostics[0]!.code, 'palette-missing')
  assert.equal(missing.report.diagnostics[0]!.dependency, name)
  const ambiguous = await createWorkspace([input, owner, { ...owner, path: name }]).preflight(recipe)
  assert.equal(ambiguous.report.diagnostics[0]!.code, 'palette-ambiguous')
  const check = await createWorkspace([input, owner]).preflight(recipe)
  assert(check.pinned)
  const palette = openUtx(name, owner.bytes).palettes.find(p => p.path === 'Height.Palette12')!
  owner.bytes[palette.offset]! ^= 1
  const conflict = await createWorkspace([input, owner]).build(check.pinned)
  assert.equal(conflict.report.diagnostics[0]!.code, 'content-changed')
  assert.equal(conflict.outputs.length, 0)
})

test('unknown container keeps the core reason and never produces an output', async () => {
  const path = 'SysTextures/L2Font-ru.utx'
  const sdk = createWorkspace([{ path, bytes: copy(path) }])
  const { report, outputs } = await sdk.build(draft(path, 'Unused'))
  assert.equal(outputs.length, 0)
  assert.equal(report.diagnostics[0]!.code, 'unsupported-container')
  assert.equal(report.diagnostics[0]!.stage, 'open')
  assert.equal(report.diagnostics[0]!.cause!.code, 'container')
})
