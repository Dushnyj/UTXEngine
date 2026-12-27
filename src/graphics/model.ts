import { deflateSync, inflateSync, strToU8 } from 'fflate'
import { decodeBase64, encodeBase64 } from './base64.ts'
import type { Rect, Surface } from './regions.ts'

export type MaskedRect = Rect & { mask?: Uint8Array }
export type Patch = { x: number; y: number; image: Surface; mask?: Uint8Array }
export type Point = [number, number]
export type Common = { name?: string; locked?: boolean; visible: boolean; opacity: number; blend: 'normal' | 'multiply' | 'screen' }
export type Stroke = Common & { kind: 'stroke'; color: string; size: number; erase: boolean; points: Point[]
  preserveAlpha?: boolean; clip?: Rect; mask?: Uint8Array }
export type Raster = Common & { kind: 'raster'; mode: 'paint' | 'retouch'; strokes: Stroke[]; patch?: Patch; clear?: MaskedRect }
export type Layer = Common & (
  | Raster | Stroke
  | { kind: 'region'; rect: MaskedRect; template: Template }
  | { kind: 'frame'; color: string; thickness: number; inset: number }
  | { kind: 'fill'; color: string }
  | { kind: 'adjust'; brightness: number; contrast: number; saturation: number; hue: number }
  | { kind: 'text'; x: number; y: number; text: string; color: string; size: number; bold: boolean;
      outline: number; outlineColor: string; align: 'left' | 'center' | 'right' }
  | { kind: 'image'; x: number; y: number; src: string; width: number; smooth: boolean }
)
export type Template = { version: 1 | 2; layers: Layer[] }
export const defaults: Common = { visible: true, opacity: 100, blend: 'normal' }
export const maxLayers = 256
export const maxPoints = 65536
export const maxTemplate = 24 * 1024 * 1024

const maxRaw = 128 * 1024 * 1024
export const maxStrokes = 8192
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const integer = (n: unknown, min = 0): n is number => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= 4096
const only = (item: object, names: string[]) => Object.keys(item).every(k => names.includes(k))
type Rule = (v: unknown) => boolean
const between = (lo: number, hi: number): Rule => v => typeof v === 'number' && v >= lo && v <= hi
const oneOf = (...choices: string[]): Rule => v => typeof v === 'string' && choices.includes(v)
const flag: Rule = v => typeof v === 'boolean'
const color: Rule = v => typeof v === 'string' && /^#[\da-f]{6}$/i.test(v)
const pos = between(-100, 200), coord = between(0, 100), adjust = between(-100, 100)
const common = { visible: flag, opacity: coord, blend: oneOf('normal', 'multiply', 'screen') }
const rules: Record<Layer['kind'], Record<string, Rule>> = {
  raster: { mode: oneOf('paint','retouch'), strokes: Array.isArray },
  region: { rect: object, template: object },
  fill: { color },
  frame: { color, thickness: between(0.01, 50), inset: between(0, 49) },
  adjust: { brightness: adjust, contrast: adjust, saturation: adjust, hue: between(-180, 180) },
  stroke: { color, erase: flag, size: between(0.01, 100), points: v => Array.isArray(v) && v.length > 0 &&
    v.length <= maxPoints && v.every(p => Array.isArray(p) && p.length === 2 && p.every(coord)) },
  text: { x: pos, y: pos, color, size: between(0.1, 200), outline: between(0, 25), outlineColor: color,
    bold: flag, align: oneOf('left', 'center', 'right'), text: v => typeof v === 'string' && v.length <= 160 },
  image: { x: pos, y: pos, width: between(0.1, 400), smooth: flag,
    src: v => typeof v === 'string' && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(v) },
}

// The same aggregate budgets apply recursively, including hidden atlas cells.
function inspectTemplate(t: Template) {
  let count = 0, points = 0, strokes = 0, bytes = 0, raw = 0, restored = 0
  let customJson = false
  const buffers = new Set<ArrayBufferLike>()
  const views = new Set<Uint8Array | Uint16Array>()
  function account(data: Uint8Array | Uint16Array) {
    if (views.has(data)) return
    // The wire codec shares identical views, not arbitrary slices of a backing allocation.
    views.add(data)
    restored += data.byteLength
    customJson ||= 'toJSON' in data
    if (!buffers.has(data.buffer)) {
      buffers.add(data.buffer)
      raw += data.buffer.byteLength
    }
    if (Math.max(raw, restored) > maxRaw) throw new Error('Суммарный размер растров превышает 128 МиБ.')
  }
  function mask(value: Uint8Array | undefined, length: number) {
    if (value === undefined) return
    if (!(value instanceof Uint8Array) || value.length !== length) throw new Error('Неверная маска выделения.')
    account(value)
  }
  function rect(r: MaskedRect) {
    if (!object(r) || !only(r, ['x','y','width','height','mask']) || !integer(r.x) || !integer(r.y) ||
        !integer(r.width, 1) || !integer(r.height, 1) || r.x + r.width > 4096 || r.y + r.height > 4096) {
      throw new Error('Неверные границы области.')
    }
    mask(r.mask, r.width * r.height)
  }
  function patch(p: Patch) {
    if (!object(p) || !only(p, ['x','y','image','mask']) || !object(p.image)) throw new Error('Неверный растр.')
    const { image } = p
    const { width, height } = image
    rect({ x: p.x, y: p.y, width, height })
    const size = width * height
    mask(p.mask, size)
    if ('rgba' in image && only(image, ['width','height','rgba']) && image.rgba instanceof Uint8Array &&
        image.rgba.length === size * 4) return account(image.rgba)
    if ('values' in image && only(image, ['width','height','values','format']) && image.format === 'G16' &&
        image.values instanceof Uint16Array && image.values.length === size) return account(image.values)
    throw new Error('Неверные данные растрового слоя.')
  }
  function check(layer: Layer, depth: number, version: number) {
    const fail = () => { throw new Error('Неверные параметры слоя ' + count + '.') }
    if (!object(layer) || typeof layer.kind !== 'string' || !Object.hasOwn(rules, layer.kind)) fail()
    const fields = Object.entries({ ...common, ...rules[layer.kind] })
    const extra = version === 1 ? [] : ['name','locked']
    if (version === 1 && (layer.kind === 'raster' || layer.kind === 'region')) fail()
    if (version === 2 && layer.kind === 'raster') extra.push('patch', 'clear')
    if (version === 2 && layer.kind === 'stroke') extra.push('clip', 'mask', 'preserveAlpha')
    if (!only(layer, ['kind', ...fields.map(([name]) => name), ...extra]) ||
        fields.some(([k, rule]) => !Object.hasOwn(layer, k) || !rule(Reflect.get(layer, k))) ||
        (layer.name !== undefined && (typeof layer.name !== 'string' || layer.name.length > 80)) ||
        (layer.locked !== undefined && !flag(layer.locked))) fail()
    if (layer.kind === 'stroke') {
      if (++strokes > maxStrokes) throw new Error('В шаблоне допускается до 8 192 мазков.')
      points += layer.points.length
      if (points > maxPoints) throw new Error('Слишком много точек кисти. Объедините слои.')
      if (layer.preserveAlpha !== undefined && !flag(layer.preserveAlpha)) fail()
      if (layer.clip !== undefined) {
        rect(layer.clip)
        mask(layer.mask, layer.clip.width * layer.clip.height)
      } else if (layer.mask !== undefined) fail()
    } else if (layer.kind === 'raster') {
      if (layer.patch !== undefined) patch(layer.patch)
      if (layer.clear !== undefined) rect(layer.clear)
      for (const stroke of layer.strokes) {
        if (stroke?.kind !== 'stroke') fail()
        check(stroke, depth, version)
      }
    } else if (layer.kind === 'region') {
      rect(layer.rect)
      visit(layer.template, depth + 1)
    } else if (layer.kind === 'image') {
      bytes += layer.src.length
      if (bytes > maxTemplate) throw new Error('Изображения в шаблоне превышают 24 МиБ.')
    }
  }
  function visit(doc: Template, depth: number) {
    if (depth > 4 || !object(doc) || ![1,2].includes(doc.version) || !Array.isArray(doc.layers) ||
        !only(doc, ['version','layers'])) throw new Error('Нужен шаблон UTX Engine версии 1 или 2.')
    for (const layer of doc.layers) {
      if (++count > maxLayers) throw new Error('В одном шаблоне допускается до 256 слоёв.')
      check(layer, depth, doc.version)
    }
  }
  visit(t, 0)
  return { counts: { points, count, strokes, raw: Math.max(raw, restored) }, customJson }
}

export function validate(t: Template) {
  return inspectTemplate(t).counts
}

// Shared masks are stored once. Limit total decoded bytes before inflating
// any user-supplied payload. Version 1 JSON stays byte-compatible.
export function parseTemplate(text: string): Template {
  if (text.length > maxTemplate) throw new Error('Максимальный размер шаблона — 24 МиБ.')
  let t: Template
  try {
    let budget = maxRaw
    const buffers: (Uint8Array | Uint16Array)[] = []
    t = JSON.parse(text, (_, value: unknown) => {
      if (!object(value) || !Object.hasOwn(value, '$buffer')) return value
      const id = value.$buffer
      if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > buffers.length) throw new Error()
      if (id < buffers.length && only(value, ['$buffer'])) return buffers[id]
      const { bits, size, data } = value
      if (id !== buffers.length || !only(value, ['$buffer','bits','size','data']) || typeof data !== 'string' ||
          (bits !== 8 && bits !== 16) || typeof size !== 'number' || !Number.isInteger(size) ||
          size <= 0 || size > budget || (bits === 16 && size % 2 !== 0)) throw new Error()
      budget -= size
      const zipped = decodeBase64(data, maxTemplate)
      const bytes = inflateSync(zipped, { out: new Uint8Array(size + 1) })
      if (bytes.length !== size) throw new Error()
      const raw = bytes.slice()
      const samples = bits === 8 ? raw : new Uint16Array(raw.buffer)
      buffers.push(samples)
      return samples
    })
  } catch { throw new Error('Файл шаблона повреждён.') }
  validate(t)
  return t
}

export function serialize(template: Template) {
  const { customJson } = inspectTemplate(template)
  const buffers = new Map<Uint8Array | Uint16Array, number>()
  let budget = maxTemplate
  // Buffer.toJSON would expand every byte into a JS number before the replacer runs.
  // Normalize only such views, preserving shared masks and offsets without a Node dependency.
  const source = customJson ? structuredClone(template) : template
  const json = JSON.stringify(source, (_, value: unknown) => {
    if (!(value instanceof Uint8Array || value instanceof Uint16Array)) return value
    const id = buffers.get(value)
    if (id !== undefined) return { $buffer: id }
    const index = buffers.size
    buffers.set(value, index)
    const raw = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    const data = encodeBase64(deflateSync(raw, { level: 3 }), budget)
    budget -= data.length
    return { $buffer: index, bits: value.BYTES_PER_ELEMENT * 8, size: raw.length, data }
  })
  if (json.length > maxTemplate || strToU8(json).length > maxTemplate) throw new Error('Максимальный размер шаблона — 24 МиБ.')
  return json
}
