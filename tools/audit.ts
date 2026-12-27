import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  openUtx, readPalette, UtxError, type OpenOptions, type TextureInfo, type UtxPackage,
} from '../src/utx/index.ts'
import { checkReplacements } from './replacements.ts'

type Sample = { path: string; bytes: number; sha256: string }
type Status = 'ok' | 'read-only' | 'unsupported' | 'error'

interface Result extends Sample {
  status: Status
  stage: 'source' | 'open' | 'decode' | 'edit' | 'compare' | 'reopen' | 'preview' | 'replace' | 'done'
  replacements?: ReturnType<typeof checkReplacements>
  code?: string
  message?: string
  container: string | null
  version: number | null
  licensee: number | null
  otherExports: number | null
  textures: number
  mips: number
  readOnly: number
  formats: Record<string, number>
  dependencies: string[]
  emptyTailLevels: number
  decodedTextures: number
  decodedMips: number
  edits: number
  editedFormats: string[]
  editedPaths: string[]
  nativeEdits: { P8: number; G16: number }
  nativeMipsChecked: number
  editedMipsChecked: number
  indexOnlyP8: string[]
  visibleEdits: number
  changedBytes: number
  checks: string[]
}

const root = fileURLToPath(new URL('../', import.meta.url))
const fixtures = realpathSync(join(root, 'fixtures/local/Scryde'))

function readCopy(sample: Sample): Buffer {
  // A changed snapshot must never redirect this tool into the live client.
  const path = realpathSync(join(fixtures, sample.path))
  const rel = relative(fixtures, path)
  assert(!isAbsolute(rel) && !rel.startsWith('..' + sep) && rel !== '..', 'Outside fixture directory')
  const bytes = readFileSync(path)
  assert.equal(bytes.length, sample.bytes, 'File size differs from snapshot')
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sample.sha256, 'SHA-256 differs from snapshot')
  return bytes
}

function inventory(pkg: UtxPackage, result: Result) {
  const smallest = new Map<string, TextureInfo>()
  const native: TextureInfo[] = []
  assert(pkg.container && Number.isInteger(pkg.version) && Number.isInteger(pkg.licensee) &&
    Number.isInteger(pkg.otherExports), 'Incomplete package metadata')
  result.container = pkg.container
  result.version = pkg.version
  result.licensee = pkg.licensee
  result.otherExports = pkg.otherExports
  result.textures = pkg.textures.length
  for (const info of pkg.textures) {
    const { format, width, height, levels } = info
    assert.equal(typeof info.editable, 'boolean', 'Missing texture editability')
    result.mips += levels.length
    result.emptyTailLevels += info.emptyTailLevels
    result.formats[format] = (result.formats[format] ?? 0) + 1
    if (format === 'P8' || format === 'G16') {
      assert(info.editable, 'Native edit unavailable: ' + info.path)
      native.push(info)
      continue
    }
    if (!info.editable) {
      result.readOnly++
      continue
    }
    const last = smallest.get(format)
    if (!last || width * height < last.width * last.height) smallest.set(format, info)
  }
  return [...smallest.values(), ...native]
}

function decodeAll(pkg: UtxPackage, result: Result) {
  for (const info of pkg.textures) {
    assert(info.levels.length > 0, 'Texture without mip levels: ' + info.path)
    for (const [i, level] of info.levels.entries()) {
      const image = pkg.pixels(info.path, i)
      assert(image.width === level.width && image.height === level.height &&
        image.rgba.length === level.width * level.height * 4, `Invalid dimensions: ${info.path} mip ${i}`)
      result.decodedMips++
    }
    result.decodedTextures++
  }
}

// Compare premultiplied colours, not the invisible RGB values of transparent entries.
function paletteContrast(colors: Uint8Array, from: number, masked: boolean) {
  assert.equal(colors.length, 1024, 'Incomplete palette')
  const alpha = (i: number) => i === 0 && masked ? 0 : colors[i * 4 + 3]!
  const initial = alpha(from)
  let score = 0
  let index = (from + 1) & 255
  for (let i = 0; i < 256; i++) {
    const a = alpha(i)
    let distance = ((a - initial) * 255) ** 2
    for (let c = 0; c < 3; c++) {
      distance += (colors[i * 4 + c]! * a - colors[from * 4 + c]! * initial) ** 2
    }
    if (distance > score) {
      score = distance
      index = i
    }
  }
  return { index, visible: score > 0 }
}

function contrast(pkg: UtxPackage, info: TextureInfo) {
  if (info.format === 'P8' || info.format === 'G16') {
    const image = pkg.native(info.path)
    assert.equal(image.format, info.format)
    if (image.format === 'P8') {
      assert(info.palette)
      image.indices[0] = paletteContrast(pkg.palette(info.path), image.indices[0]!, info.palette.masked).index
    } else {
      // One low bit is deliberately finer than the precision of the RGBA preview.
      image.values[0] = image.values[0]! ^ 1
    }
    return { path: info.path, image }
  }
  // Other formats: a high-contrast change in one 4×4 block.
  const image = pkg.pixels(info.path)
  const { width, height, rgba } = image
  const value = rgba[0]! >= 128 ? 0 : 255
  for (let y = 0; y < Math.min(height, 4); y++) {
    for (let x = 0; x < Math.min(width, 4); x++) {
      rgba.set([value, value, value, 255], (y * width + x) * 4)
    }
  }
  return { path: info.path, image }
}

function bytesOf(values: Uint8Array | Uint16Array) {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength)
}

function checkNative(
  pkg: UtxPackage, reopened: UtxPackage, info: TextureInfo, visible: boolean, result: Result,
) {
  const { path, format } = info
  if (format !== 'P8' && format !== 'G16') return
  const colors = format === 'P8' ? pkg.palette(path) : undefined
  if (colors) assert.equal(Buffer.compare(colors, reopened.palette(path)), 0, 'Palette changed: ' + path)
  let dirty = true
  let nextG16 = 0
  for (const [level, mip] of info.levels.entries()) {
    const old = pkg.native(path, level)
    const current = reopened.native(path, level)
    const label = `${path} mip ${level}`
    assert(old.format === format && current.format === format, 'Native format mismatch: ' + label)
    assert(current.width === mip.width && current.height === mip.height, 'Native dimensions mismatch: ' + label)
    const before: Uint8Array | Uint16Array = old.format === 'P8' ? old.indices : old.values
    const after: Uint8Array | Uint16Array = current.format === 'P8' ? current.indices : current.values
    assert.equal(after.length, mip.width * mip.height, 'Native length mismatch: ' + label)
    assert.equal(before.length, after.length)
    // Exactly one sample can differ. No mip may change once its parent became identical.
    const skip = dirty ? 1 : 0
    assert(bytesOf(before.subarray(skip)).equals(bytesOf(after.subarray(skip))),
      'Unexpected change outside single sample: ' + label)
    if (format === 'P8' && level === 0) {
      assert(colors && info.palette)
      const expected = paletteContrast(colors, before[0]!, info.palette.masked)
      assert.equal(after[0], expected.index, 'P8 index changed on write: ' + path)
      assert.equal(visible, expected.visible, 'P8 visible-change mismatch: ' + path)
      if (!visible) result.indexOnlyP8.push(path)
    }
    if (format === 'G16') {
      if (dirty) assert.equal(after[0], level === 0 ? before[0]! ^ 1 : nextG16, 'G16 value mismatch: ' + label)
      let sum = 0, samples = 0
      for (let y = 0; y < Math.min(2, mip.height); y++) {
        for (let x = 0; x < Math.min(2, mip.width); x++) {
          sum += after[y * mip.width + x]!
          samples++
        }
      }
      nextG16 = Math.round(sum / samples)
    }
    dirty = before[0] !== after[0]
    if (level === 0) assert(dirty, 'Native edit had no effect: ' + path)
    result.nativeMipsChecked++
  }
  result.nativeEdits[format]++
}

// Derive allowed ranges from the original directory, not from the builder's change log.
function compare(source: Buffer, output: Uint8Array, targets: TextureInfo[]) {
  assert.equal(output.length, source.length, 'Package size changed')
  let end = 0
  let changed = 0
  const spans = targets.flatMap(t => t.levels.map(({ offset, length }, level) => {
    // Native edits touch one sample only. For G16 also require that low bit on disk
    // (not just one bit in the result of reading it back through the same codec).
    if (level === 0 && t.format === 'G16') {
      assert.equal(source[offset]! ^ output[offset]!, 1, 'Expected one low-bit change: ' + t.path)
    }
    if (t.format === 'P8') return { offset, length: 1 }
    if (t.format === 'G16') return { offset, length: level === 0 ? 1 : 2 }
    return { offset, length }
  })).sort((a, b) => a.offset - b.offset)
  for (const { offset, length } of spans) {
    assert(offset >= end && offset + length <= source.length, 'Invalid or overlapping level')
    assert.equal(source.compare(output, end, offset, end, offset), 0, 'Unexpected change before mip data')
    end = offset + length
    for (let p = offset; p < end; p++) {
      if (source[p] !== output[p]) changed++
    }
  }
  assert.equal(source.compare(output, end, output.length, end, source.length), 0, 'Unexpected change after mip data')
  return changed
}

function audit(sample: Sample): Result {
  const result: Result = {
    ...sample, status: 'error', stage: 'source', dependencies: [], emptyTailLevels: 0,
    container: null, version: null, licensee: null, otherExports: null,
    textures: 0, mips: 0, readOnly: 0, formats: {}, decodedTextures: 0, decodedMips: 0,
    edits: 0, editedFormats: [], editedPaths: [], changedBytes: 0, checks: [],
    nativeEdits: { P8: 0, G16: 0 }, nativeMipsChecked: 0, editedMipsChecked: 0,
    indexOnlyP8: [], visibleEdits: 0,
  }
  try {
    const source = readCopy(sample)
    result.checks.push('snapshot')
    result.stage = 'open'
    const filename = basename(sample.path)
    const palettes = new Map<string, Uint8Array>()
    const options: OpenOptions = {
      resolvePalette(link) {
        const key = link.packageName.toLowerCase() + '.utx'
        const id = key + ':' + link.path
        const cached = palettes.get(id)
        if (cached) return cached
        const matches = snapshot.filter(s => basename(s.path).toLowerCase() === key)
        if (matches.length !== 1) throw new Error('Unresolved package: ' + key)
        const dependency = matches[0]!
        const colors = readPalette(basename(dependency.path), readCopy(dependency), link.path)
        palettes.set(id, colors)
        result.dependencies.push(dependency.path + ':' + link.path)
        return colors
      },
    }
    const pkg = openUtx(filename, source, options)
    const targets = inventory(pkg, result)
    result.checks.push('index')
    result.stage = 'decode'
    decodeAll(pkg, result)
    result.checks.push('all-mips')
    if (!targets.length) {
      result.status = 'read-only'
      result.stage = 'done'
      return result
    }

    result.stage = 'edit'
    const edits = targets.map(info => contrast(pkg, info))
    const output = pkg.build(edits)
    result.checks.push('build')
    result.stage = 'compare'
    result.changedBytes = compare(source, output.bytes, targets)
    assert.equal(result.changedBytes, output.changedBytes, 'Builder reported a different change count')
    result.checks.push('size', 'outside-ranges', 'diff-count')

    result.stage = 'reopen'
    const reopened = openUtx(filename, output.bytes, options)
    assert.deepEqual(reopened.textures, pkg.textures, 'Texture directory changed')
    assert.equal(reopened.otherExports, pkg.otherExports)
    result.checks.push('reopen', 'directory')
    result.stage = 'preview'
    for (const [i, edit] of edits.entries()) {
      const info = targets[i]!
      for (const [level, mip] of info.levels.entries()) {
        const actual = reopened.pixels(edit.path, level)
        assert(actual.width === mip.width && actual.height === mip.height &&
          actual.rgba.length === mip.width * mip.height * 4, `Bad reopened mip: ${edit.path} ${level}`)
        if (!level) {
          const before = pkg.pixels(edit.path).rgba
          const after = actual.rgba
          const visible = info.format === 'P8'
            ? before[3] !== after[3] || (after[3] !== 0 && before.subarray(0, 3).some((c, j) => after[j] !== c))
            : Buffer.compare(before, after) !== 0
          if (info.format !== 'G16' && info.format !== 'P8') assert(visible, 'Edit had no effect: ' + edit.path)
          assert(Buffer.compare(after, pkg.preview(edit).rgba) === 0, 'Preview mismatch: ' + edit.path)
          checkNative(pkg, reopened, info, visible, result)
          if (visible) result.visibleEdits++
        }
        result.editedMipsChecked++
      }
      result.editedFormats.push(info.format)
      result.editedPaths.push(edit.path)
      result.edits++
    }
    assert.equal(result.nativeEdits.P8, result.formats.P8 ?? 0)
    assert.equal(result.nativeEdits.G16, result.formats.G16 ?? 0)
    if (result.visibleEdits === result.edits) result.checks.push('visible-change')
    if (result.nativeMipsChecked) result.checks.push('native-exact', 'native-locality')
    result.checks.push('preview', 'edited-mips')
    if (result.nativeMipsChecked || pkg.palettes.length) {
      result.stage = 'replace'
      result.replacements = checkReplacements(pkg, source)
      assert.equal(result.replacements.nativeLevels, result.nativeMipsChecked)
      if (result.nativeMipsChecked) result.checks.push('rgba-noop', 'native-replace')
      if (pkg.palettes.length) result.checks.push('palette-replace')
    }
    result.status = 'ok'
    result.stage = 'done'
  } catch (error) {
    result.code = error instanceof UtxError ? error.code : error instanceof Error ? error.name : 'unknown'
    result.message = error instanceof Error ? error.message : String(error)
    if (result.stage === 'open' && result.code === 'container') result.status = 'unsupported'
  }
  return result
}

const requested = new Set(process.argv.slice(2).map(p => p.replaceAll('\\', '/')))
const snapshot: Sample[] = JSON.parse(readFileSync(join(root, 'fixtures/local/snapshot.json'), 'utf8'))
const samples = snapshot.filter(s => !requested.size || requested.has(s.path))
assert(samples.length && (!requested.size || requested.size === samples.length),
  'Use exact snapshot paths, e.g. node tools/audit.ts SysTextures/Icon.utx')
assert.equal(new Set(samples.map(s => s.path.toLowerCase())).size, samples.length, 'Duplicate paths in snapshot')

const folder = join(root, 'reports')
mkdirSync(folder, { recursive: true })
const report = join(folder, requested.size ? 'audit-native-sample.jsonl' : 'audit-native.jsonl')
const counts: Record<Status, number> = { ok: 0, 'read-only': 0, unsupported: 0, error: 0 }
const fd = openSync(report, 'w')
try {
  for (const [i, sample] of samples.entries()) {
    const result = audit(sample)
    writeFileSync(fd, JSON.stringify(result) + '\n')
    counts[result.status]++
    if ((i + 1) % 50 === 0 || i + 1 === samples.length) {
      const peakMiB = Math.ceil(process.resourceUsage().maxRSS / 1024)
      console.log(`${i + 1}/${samples.length} peak RSS ${peakMiB} MiB`, counts)
    }
  }
} finally {
  closeSync(fd)
}
console.log(report)
if (counts.error) process.exitCode = 1
