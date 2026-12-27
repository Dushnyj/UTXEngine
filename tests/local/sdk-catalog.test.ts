import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { defaults } from '../../src/graphics/index.ts'
import { createWorkspace, type Recipe } from '../../src/sdk/index.ts'

test('a missing or ambiguous external P8 palette leaves the catalog and independent targets accessible', async () => {
  const file = 'Textures/T_22_11.utx', name = 'T_21_24.utx', indexed = 'Height.22_11_S'
  const copy = (path: string) => readFileSync(new URL('../../fixtures/local/Scryde/' + path, import.meta.url))
  const input = { path: file, bytes: copy(file) }
  const owner = { path: 'Textures/' + name, bytes: copy('Textures/' + name) }
  for (const [dependencies, code] of [
    [[], 'palette-missing'], [[owner, { ...owner, path: name }], 'palette-ambiguous'],
  ] as const) {
    const sdk = createWorkspace([input, ...dependencies])
    const pkg = await sdk.open(file)
    const height = pkg.textures.find(t => t.format === 'G16')!
    assert(pkg.pixels(height.path).rgba.length)
    assert.throws(() => pkg.pixels(indexed), /palette/i)
    const { diagnostics } = await sdk.catalog(file)
    assert(diagnostics.some(d => d.code === code && d.texture === indexed && d.dependency === name))
    const base = { asset: 'fx', file, level: 0 }
    const draft: Recipe = { version: 1, assets: [{ id: 'fx', kind: 'template', template: { version: 2,
      layers: [{ ...defaults, kind: 'fill', color: '#ffffff' }] } }], operations: [
      { ...base, id: 'edit', texture: height.path }, { ...base, id: 'p8', texture: indexed, enabled: false },
    ] }
    const { report, pinned } = await sdk.preflight(draft)
    assert(pinned && report.ok)
    assert.equal(report.diagnostics[0]!.operation, 'p8')
    assert.equal(report.diagnostics[0]!.severity, 'warning')
    assert.equal((await sdk.build(pinned, { requirePinned: true })).outputs.length, 1)
  }
  const { pkg, diagnostics } = await createWorkspace([input, owner]).catalog(file)
  assert.deepEqual(diagnostics, [])
  assert(pkg.pixels(indexed).rgba.length)
})
