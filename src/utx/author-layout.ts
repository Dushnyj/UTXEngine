import type { EncodedTexture } from './author-pixels.ts'
import { UtxError } from './binary.ts'
import { formatIds } from './texture.ts'
import { indexSize, Writer } from './writer.ts'

const headerBytes = 64
const material = new Uint8Array(42)
// UE2 123/37 default material: 36 fixed bytes, empty texture list and shader, zero tail word.
material[1] = 1

const fields = ['None', 'Core', 'Class', 'Package', 'Engine', 'Texture', 'Palette',
  'Format', 'UBits', 'VBits', 'USize', 'VSize', 'UClamp', 'VClamp', 'bMasked', 'bAlphaTexture']

function nameFlags(name: string) {
  switch (name) {
    case 'None': case 'Package': case 'Class': return 0x04070410
    case 'Core': case 'Engine': case 'Texture': return 0x04070010
    default: return 0x00070010
  }
}

export function objectParts(path: string) {
  if (typeof path !== 'string' || path.length > 1024) throw new UtxError('edit', 'Invalid object path')
  const parts = path.split('.')
  if (parts.length > 33 || parts.some(p => !/^\w{1,63}$/.test(p) || /^(none$|__utx_)/i.test(p))) {
    throw new UtxError('edit', 'Invalid object path: ' + path)
  }
  return parts
}

interface Entry {
  kind: 'Package' | 'Texture' | 'Palette'
  name: number
  outer: number
  data?: EncodedTexture
  paletteRef?: number
  start: number
  size: number
}

// Exports are 1-based. Groups and private palettes precede their consumers.
function directory(textures: readonly EncodedTexture[]) {
  const names = new Map<string, number>()
  const spelling = new Map<string, string>()
  function intern(value: string) {
    const key = value.toLowerCase()
    const previous = spelling.get(key)
    if (previous !== undefined && previous !== value) {
      throw new UtxError('edit', 'Inconsistent object name case: ' + previous + ' / ' + value)
    }
    if (!names.has(value)) {
      spelling.set(key, value)
      names.set(value, names.size)
    }
    return names.get(value)!
  }
  fields.forEach(intern)
  const entries: Entry[] = []
  const objects = new Map<string, number>()
  function add(entry: Omit<Entry, 'start' | 'size'>) {
    if (entries.length >= 200_000) throw new UtxError('bounds', 'Too many exports')
    return entries.push({ ...entry, start: 0, size: 0 })
  }
  let palettes = 0
  for (const texture of textures) {
    const parts = objectParts(texture.path)
    let outer = 0
    for (const [i, part] of parts.entries()) {
      const name = intern(part)
      const key = outer + ':' + name
      const previous = objects.get(key)
      const group = i < parts.length - 1
      if (previous !== undefined) {
        if (!group || entries[previous - 1]!.kind !== 'Package') {
          throw new UtxError('edit', 'Duplicate object or group conflict: ' + texture.path)
        }
        outer = previous
      } else if (group) {
        outer = add({ kind: 'Package', name, outer })
        objects.set(key, outer)
      } else {
        const paletteRef = texture.palette ? add({ kind: 'Palette', outer, data: texture,
          name: intern('__utx_palette_' + (++palettes)) }) : 0
        objects.set(key, add({ kind: 'Texture', name, outer, data: texture, paletteRef }))
      }
    }
  }
  const imports: [string, number, string][] = [['Package', 0, 'Engine'], ['Class', -1, 'Texture']]
  const classes = new Map<string, number>([['Texture', -2]])
  if (entries.some(e => e.kind === 'Package')) {
    imports.push(['Package', 0, 'Core'], ['Class', -3, 'Package'])
    classes.set('Package', -4)
  }
  if (palettes) classes.set('Palette', -imports.push(['Class', -1, 'Palette']))
  return { entries, names, imports, classes }
}

function writeTexture(w: Writer, names: ReadonlyMap<string, number>, data: EncodedTexture, paletteRef: number) {
  const { width, height, format, levels } = data
  function scalar(name: string, value: number, byte = false) {
    w.index(names.get(name)!)
    w.byte(byte ? 0x01 : 0x22)
    if (byte) w.byte(value)
    else w.u32(value)
  }
  if (format !== 'P8') scalar('Format', formatIds[format], true)
  if (paletteRef) {
    w.index(names.get('Palette')!)
    const n = indexSize(paletteRef)
    if (n === 1 || n === 2) w.byte(n === 1 ? 0x05 : 0x15)
    else { w.byte(0x55); w.byte(n) }
    w.index(paletteRef)
  }
  scalar('UBits', Math.log2(width), true)
  scalar('VBits', Math.log2(height), true)
  scalar('USize', width)
  scalar('VSize', height)
  scalar('UClamp', width)
  scalar('VClamp', height)
  const alpha = format === 'DXT3' || format === 'DXT5' || format === 'RGBA8'
  if (data.masked || alpha) {
    w.index(names.get(alpha ? 'bAlphaTexture' : 'bMasked')!)
    w.byte(0xd3) // true in the high bit, explicit zero-length payload
    w.byte(0)
  }
  w.index(names.get('None')!)
  w.bytes(material)
  w.index(levels.length)
  for (const [level, bytes] of levels.entries()) {
    const x = Math.max(1, width >> level), y = Math.max(1, height >> level)
    w.u32(w.position + 4 + indexSize(bytes.length) + bytes.length)
    w.index(bytes.length)
    w.bytes(bytes)
    w.u32(x)
    w.u32(y)
    w.byte(Math.log2(x))
    w.byte(Math.log2(y))
  }
}

/** Plain Unreal only. Never synthesize a proprietary envelope or transplant its footer. */
export function serialize(textures: readonly EncodedTexture[], guid: Uint8Array, compare?: Uint8Array) {
  const { entries, names, imports, classes } = directory(textures)
  let importsStart = 0, exportsStart = 0
  function write(w: Writer) {
    w.u32(0x9e2a83c1)
    w.u32((37 << 16) | 123)
    w.u32(1)
    w.u32(names.size)
    w.u32(headerBytes)
    w.u32(entries.length)
    w.u32(exportsStart)
    w.u32(imports.length)
    w.u32(importsStart)
    w.bytes(guid)
    w.u32(1)
    w.u32(entries.length)
    w.u32(names.size)
    for (const name of names.keys()) {
      w.ascii(name)
      w.u32(nameFlags(name))
    }
    for (const e of entries) {
      e.start = w.position
      if (e.kind === 'Texture') writeTexture(w, names, e.data!, e.paletteRef!)
      else {
        w.index(names.get('None')!)
        if (e.kind === 'Palette') {
          w.index(256)
          w.bytes(e.data!.palette!)
        }
      }
      e.size = w.position - e.start
    }
    importsStart = w.position
    for (const [type, outer, name] of imports) {
      w.index(names.get('Core')!)
      w.index(names.get(type)!)
      w.u32(outer)
      w.index(names.get(name)!)
    }
    exportsStart = w.position
    for (const e of entries) {
      w.index(classes.get(e.kind)!)
      w.index(0)
      w.u32(e.outer)
      w.index(e.name)
      w.u32(e.kind === 'Texture' ? 0x000f0004 : 0x00070004)
      w.index(e.size)
      w.index(e.start)
    }
    w.ascii('SafePackage')
    return w.position
  }
  // Measuring before allocating avoids repeated growth and permanent offset fixups.
  const length = write(new Writer())
  if (compare && compare.length !== length) throw new UtxError('profile', 'Unsupported package layout')
  const output = compare ?? new Uint8Array(length)
  if (write(new Writer(output, !!compare)) !== length) throw new UtxError('verify', 'Inconsistent package size')
  return output
}
