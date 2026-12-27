import test from 'node:test'
import assert from 'node:assert/strict'
import {
  appendStroke, beginRaster, compose, defaults, parseTemplate, projectRaster, serialize, startStroke,
  validate, type Raster, type Stroke, type Template,
} from '../src/graphics/index.ts'
import { trimHistory } from '../web/editor/history.ts'
import { fixture } from './fixture.ts'
import { openUtx } from '../src/utx/index.ts'

test('block overlay describes encoded bytes, not just a dirty rectangle', () => {
  const { filename, bytes } = fixture()
  const pkg = openUtx(filename, bytes)
  const path = 'Group.Tile'
  const image = pkg.pixels(path)
  image.rgba[3] = 179
  const before = pkg.previewBlocks({ path, image })
  assert.equal(before.blocks?.count, 0)
  image.rgba[3] = 0
  const after = pkg.previewBlocks({ path, image })
  assert.equal(after.blocks?.count, 1)
  assert.equal(after.blocks?.mask[0], 255)
  assert.deepEqual(after.pixels, pkg.preview({ path, image }))
})

const base = { width: 4, height: 2, rgba: Uint8Array.from({ length: 32 }, (_, i) => i % 4 === 3 ? 255 : 42) }
const brush: Stroke = { kind: 'stroke', ...defaults, color: '#dd8833', size: 1, erase: false, points: [[0,0],[100,0]] }
const empty: Raster = { kind: 'raster', mode: 'paint', strokes: [], ...defaults }
const doc = (layer: Raster): Template => ({ version: 2, layers: [layer] })

test('300 strokes occupy one editable layer; history is immutable and local erasing reveals the base', () => {
  let state: Template = { version: 1, layers: [] }
  const snapshots = []
  for (let i = 0; i < 300; i++) {
    snapshots.push(state)
    state = appendStroke(state, state.layers.length - 1, i === 299 ? { ...brush, erase: true } : brush)
  }
  assert.equal(state.layers.length, 1)
  assert.deepEqual(compose(base, state), base)
  assert.equal(compose(base, snapshots[299]!).rgba[0], 221)
  assert.equal(snapshots[0]!.layers.length, 0)
  assert.deepEqual(parseTemplate(serialize(state)), state)
  assert.throws(() => appendStroke(doc({ ...empty, locked: true }), 0, brush))
})

test('retouching alpha, locked alpha, clipped masked brush and translucent paint reproduce exactly', () => {
  const clip = { x: 1, y: 0, width: 2, height: 1 }
  const erase = { ...brush, erase: true, clip, mask: Uint8Array.of(255, 0) }
  const retouch = appendStroke({ version: 1, layers: [] }, -1, erase)
  assert.equal(compose(base, retouch).rgba[7], 0)
  const locked = compose(base, appendStroke(retouch, 0, { ...brush, preserveAlpha: true }))
  assert.equal(locked.rgba[7], 0)
  assert.equal(locked.rgba[11], 255)
  for (const mode of ['retouch','paint'] as const) {
    const layer: Raster = { ...empty, mode, blend: 'multiply', opacity: 73, strokes: [brush, erase] }
    const state = beginRaster(base, layer)
    const display = structuredClone(base)
    const project = projectRaster(display, state, layer)
    for (const stroke of layer.strokes) {
      const add = startStroke(state.ink, stroke, project)
      stroke.points.forEach(add)
    }
    assert.deepEqual(display, compose(base, doc(layer)))
  }
})

test('atlas operations keep exact native G16 samples outside the source and destination; masks survive save', () => {
  const h = { format: 'G16' as const, width: 4, height: 1, values: Uint16Array.of(1,2,3,4) }
  const layer: Raster = { ...empty, mode: 'retouch', name: 'Фрагмент', locked: true,
    clear: { x: 0, y: 0, width: 1, height: 1 },
    patch: { x: 2, y: 0, image: { ...h, width: 2, values: Uint16Array.of(43981, 200) }, mask: Uint8Array.of(255, 0) } }
  const saved = parseTemplate(serialize(doc(layer)))
  assert.deepEqual(saved, doc(layer))
  assert.deepEqual(compose(h, saved).values, Uint16Array.of(0,2,43981,4))
  assert.throws(() => compose(h, doc({ ...layer, patch: { ...layer.patch!, x: 3 } })))
  assert.throws(() => validate(doc({ ...layer, patch: { ...layer.patch!, mask: new Uint8Array(100) } })))
  assert.throws(() => validate(doc({ ...layer, name: 'x'.repeat(300) })))
})

test('history counts shared buffers once and drops only the oldest snapshots under pressure', () => {
  const image = structuredClone(base)
  const template = doc({ ...empty, patch: { x: 0, y: 0, image } })
  const copy = structuredClone(template)
  const prev = { template }
  const shared = { template: appendStroke(template, 0, brush) }
  const history = [{ template: copy }, prev, shared]
  trimHistory(history, template, image.rgba.length)
  assert.deepEqual(history, [prev, shared])
})

test('restore rejects invalid runs and masks while shared buffers survive roundtrip', () => {
  const mask = Uint8Array.of(255, 0, 0, 255)
  const dot = { ...brush, clip: { x: 0, y: 0, width: 2, height: 2 }, mask }
  const raw = serialize(doc({ ...empty, strokes: [dot, dot] }))
  const result = parseTemplate(raw).layers[0]
  assert(result?.kind === 'raster')
  assert.equal(result.strokes[0]?.mask, result.strokes[1]?.mask)
  assert.throws(() => parseTemplate(raw.replace('"size":4', '"size":999999999')))
  assert.throws(() => parseTemplate(raw.replace('"$buffer":0', '"$buffer":1')))
  assert.throws(() => validate(doc({ ...empty, strokes: [{ ...dot, mask: new Uint8Array(8) }] })))
})

test('an atlas template edits only the chosen cell with coordinates relative to that cell', () => {
  const template: Template = { version: 2, layers: [{ ...defaults, kind: 'region',
    rect: { x: 1, y: 1, width: 2, height: 1 }, template: { version: 1, layers: [brush] } }] }
  const out = compose(base, parseTemplate(serialize(template)))
  assert.deepEqual(out.rgba.slice(0,20), base.rgba.slice(0,20))
  assert.deepEqual(out.rgba.slice(20,28), Uint8Array.of(221,136,51,255,221,136,51,255))
  assert.deepEqual(out.rgba.slice(28), base.rgba.slice(28))
})
