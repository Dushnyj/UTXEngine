/// <reference lib="dom" />
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.ts'
import { openUtx } from '../src/utx/index.ts'
import { compute } from '../web/transfer/compute.ts'
import type { Drawing, Replacement } from '../web/transfer/protocol.ts'
import { defaults, type Template } from '../src/graphics/index.ts'

const sample = fixture()
const original = openUtx(sample.filename, sample.bytes)
const [a, b] = original.textures.map(t => t.path) as [string, string]
const draw = (path: string, template: Template): Drawing => ({ path, level: 0, template, base: 'original', session: '1' })
const red = draw(a, { version: 1, layers: [{ ...defaults, kind: 'fill', color: '#ff0000' }] })
const border = draw(b, { version: 1, layers: [{ ...defaults, kind: 'frame', thickness: 15, inset: 0, color: '#00ff00' }] })

async function build(edits: Replacement[], current = original) {
  const result = await compute({ kind: 'assemble', edits }, current, original, async () => {})
  assert(result.kind === 'assemble')
  const bytes = new Uint8Array(await result.file.arrayBuffer())
  return { pkg: openUtx(result.file.name, bytes), result, bytes }
}

test('drawing recipes are deterministic, scoped to target MIPs and rebuilt against the original UTX', async () => {
  const first = await build([red, { ...border, level: 1 }])
  assert.deepEqual(first.pkg.pixels(b), original.pixels(b))
  assert.notDeepEqual(first.pkg.pixels(b, 1), original.pixels(b, 1))
  assert.equal(first.result.edits.length, 2)
  assert.deepEqual((await build(first.result.edits, first.pkg)).bytes, first.bytes)
  assert.deepEqual(original.pixels(a).rgba.subarray(0, 3), new Uint8Array(3))
})

test('a stacked recipe remembers its base even after another package rebuild, without accumulating compression', async () => {
  const first = await build([red])
  const stacked = await build([{ ...border, path: a, under: { templates: [red.template] } }], first.pkg)
  const saved = stacked.result.edits[0]!
  assert('template' in saved && saved.base === 'original')
  assert.deepEqual(saved.under?.templates, [red.template])
  assert.notDeepEqual(stacked.bytes, first.bytes)
  assert.deepEqual((await build([saved], original)).bytes, stacked.bytes)
  assert.deepEqual((await build([{ ...saved, template: { version: 1, layers: [] } }])).bytes, first.bytes)
})
