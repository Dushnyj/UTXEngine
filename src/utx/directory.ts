import { Reader, UtxError, type ByteSource } from './binary.ts'
import { FILE_FOOTER_BYTES, type Envelope } from './envelope.ts'

export interface TextureExport {
  readonly path: string
  readonly start: number
  readonly end: number
}

export interface PaletteLink {
  readonly packageName: string
  readonly path: string
}

interface Entry {
  name: string
  outer: number
  start: number
  end: number
  kind: string
}

function requireDirectory(ok: boolean, message: string, offset: number) {
  if (!ok) throw new UtxError('directory', message, offset)
}

function nameAt(r: Reader, names: readonly string[]): string {
  const name = names[r.index()]
  if (!name) throw new UtxError('directory', 'Invalid name reference', r.position)
  return name
}

/** Supported UE2 package layouts: names, objects, imports, exports, optional footer. */
export function readDirectory(body: ByteSource, container: Envelope['container'] = 'GamekitData121') {
  const header = new Reader(body, 4)
  const version = header.u16()
  const licensee = header.u16()
  if (!profiles.has(`${version}/${licensee}`)) {
    throw new UtxError('profile', `Unsupported Unreal version ${version}/${licensee}`, 4)
  }
  header.skip(4) // package flags
  const nameCount = header.u32()
  const namesStart = header.u32()
  const exportCount = header.u32()
  const exportsStart = header.u32()
  const importCount = header.u32()
  const importsStart = header.u32()
  header.skip(16) // package GUID
  const generations = header.u32()
  requireDirectory(generations > 0 && generations <= 1024, 'Invalid generation count', 52)
  header.skip((generations - 1) * 8)
  requireDirectory(header.u32() === exportCount && header.u32() === nameCount,
    'Inconsistent generation table', header.position)
  requireDirectory(header.position === namesStart && namesStart < importsStart &&
    importsStart < exportsStart && exportsStart < body.length, 'Invalid table layout', 12)
  requireDirectory(nameCount > 0 && nameCount <= 250_000 && exportCount > 0 &&
    exportCount <= 200_000 && importCount > 0 && importCount <= 32_768 &&
    nameCount * 6 <= importsStart - namesStart && exportCount * 12 <= body.length - exportsStart &&
    importCount * 7 <= exportsStart - importsStart, 'Invalid table counts', 12)

  const nr = new Reader(body, namesStart, importsStart)
  const names: string[] = []
  for (let i = 0; i < nameCount; i++) {
    const name = nr.string(256)
    requireDirectory(name.length > 0, 'Invalid name component', nr.position)
    names.push(name)
    nr.skip(4) // flags
  }

  const ir = new Reader(body, importsStart, exportsStart)
  const imports = Array.from({ length: importCount }, () => ({
    pkg: nameAt(ir, names),
    type: nameAt(ir, names),
    outer: ir.i32(),
    name: nameAt(ir, names),
  }))
  requireDirectory(ir.remaining === 0, 'Unexpected import data', ir.position)
  for (const item of imports) {
    let node = item
    for (let depth = 0; node.outer !== 0; depth++) {
      const parent = imports[-node.outer - 1]
      if (!parent || depth >= 32) throw new UtxError('directory', 'Invalid import tree', importsStart)
      node = parent
    }
    requireDirectory(node.pkg === 'Core' && node.type === 'Package', 'Invalid import root', importsStart)
  }

  const externalPalettes = new Map<number, PaletteLink>()
  for (const [i, item] of imports.entries()) {
    if (item.pkg !== 'Engine' || item.type !== 'Palette') continue
    let node = item
    const parts: string[] = []
    while (node.outer !== 0) {
      parts.unshift(node.name)
      node = imports[-node.outer - 1]!
    }
    externalPalettes.set(-i - 1, Object.freeze({ packageName: node.name, path: parts.join('.') }))
  }
  const er = new Reader(body, exportsStart)
  const objects: Entry[] = []
  for (let i = 0; i < exportCount; i++) {
    const classRef = imports[-er.index() - 1]
    const parent = classRef && imports[-classRef.outer - 1]
    if (classRef?.type !== 'Class' || classRef.pkg !== 'Core' || parent?.type !== 'Package' ||
        parent.pkg !== 'Core' || parent.outer !== 0) {
      throw new UtxError('profile', 'Unexpected export class in texture package', er.position)
    }
    requireDirectory(er.index() === 0, 'Unexpected superclass', er.position)
    const outer = er.i32()
    const name = nameAt(er, names)
    requireDirectory(!(er.u32() & 0x02000000), 'State frames are unsupported', er.position)
    const size = er.index()
    const start = er.index()
    const end = start + size
    requireDirectory(size > 0 && start >= nr.position && end <= importsStart,
      'Object outside the data section', er.position)
    objects.push({ name, outer, start, end, kind: parent.name + '.' + classRef.name })
  }
  if (container === 'Unreal' && er.remaining) {
    requireDirectory(er.remaining === 13 && er.string(12) === 'SafePackage', 'Invalid footer', er.position)
  }
  requireDirectory(er.remaining === 0 || (container === 'GamekitData121' && er.remaining === FILE_FOOTER_BYTES),
    'Unexpected export data', er.position)

  let previousEnd = nr.position
  for (const entry of objects.toSorted((a, b) => a.start - b.start)) {
    requireDirectory(entry.start >= previousEnd, 'Overlapping objects', entry.start)
    previousEnd = entry.end
  }

  const textures: TextureExport[] = []
  const palettes = new Map<number, TextureExport>()
  const paths = new Set<string>()
  for (const [i, entry] of objects.entries()) {
    let path = entry.name
    let outer = entry.outer
    for (let depth = 0; outer !== 0; depth++) {
      const group = objects[outer - 1]
      if (!group || !['Core.Package', 'Engine.Font'].includes(group.kind) ||
          depth >= 32 || path.length + group.name.length >= 1024) {
        throw new UtxError('directory', 'Invalid, cyclic or oversized object path', entry.start)
      }
      path = group.name + '.' + path
      outer = group.outer
    }
    if (entry.kind === 'Engine.Palette') palettes.set(i + 1, { path, start: entry.start, end: entry.end })
    if (entry.kind === 'Engine.Texture') {
      const key = path.toLowerCase()
      requireDirectory(!paths.has(key), 'Ambiguous texture path', entry.start)
      paths.add(key)
      textures.push({ path, start: entry.start, end: entry.end })
    }
  }
  requireDirectory(textures.length > 0, 'No textures in package', exportsStart)
  return { version, licensee, names, textures, palettes, externalPalettes, otherExports: exportCount - textures.length }
}

const profiles = new Set([
  '117/0', '118/0', '123/0', '123/18', '123/25', '123/30', '123/33', '123/35',
  '123/36', '123/37', '123/38', '125/38', '126/0',
])
