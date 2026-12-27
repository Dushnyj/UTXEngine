import { UtxError } from './binary.ts'
import { readLevel, writeLevel } from './envelope.ts'
import { convertG16, decodeG16, encodeG16, nextG16, type G16Image } from './g16.ts'
import { mapToIndices, type ColorTable, type P8Image } from './p8.ts'
import type { PaletteInfo, PalettePlan } from './palettes.ts'
import { blockChanged, checkPixels, decode, dxtMipParent, encodeChanges, nextMip, type Pixels } from './pixels.ts'
import type { MipLevel, TextureInfo } from './texture.ts'

export type NativeImage = P8Image | G16Image

export interface TextureEdit {
  readonly path: string
  readonly image: Pixels | NativeImage
  /** Explicit edits take precedence over generated data on this level. */
  readonly level?: number
}

export interface ChangedLevel extends MipLevel {
  readonly path: string
  readonly level: number
  readonly changedBytes: number
}

export interface ChangedPalette extends PaletteInfo {
  readonly length: number
  readonly changedBytes: number
}

interface Directory {
  texture(path: string): TextureInfo
  readonly palettes: readonly PaletteInfo[]
}
interface Job {
  info: TextureInfo
  levels: Map<number, TextureEdit['image']>
}
interface EncodedLevel {
  level: number
  mip: MipLevel
  original: Uint8Array
  encoded: Uint8Array
}

function countDifferences(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) throw new UtxError('verify', 'Unexpected output size')
  let count = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++
  return count
}

function jobsFor(directory: Directory, edits: readonly TextureEdit[]) {
  const jobs = new Map<TextureInfo, Job>()
  for (const { path, image, level = 0 } of edits) {
    const info = directory.texture(path)
    const mip = info.levels[level]
    if (!Number.isInteger(level) || !mip) throw new UtxError('edit', 'Invalid mip level')
    if (!image || image.width !== mip.width || image.height !== mip.height) {
      throw new UtxError('edit', 'Replacement dimensions must match the mip level')
    }
    if ('format' in image) {
      if (image.format !== info.format || (image.format !== 'G16' && image.format !== 'P8')) {
        throw new UtxError('edit', 'Incorrect native format')
      }
      if (image.format === 'P8' && (!(image.indices instanceof Uint8Array) || image.indices.length !== mip.length)) {
        throw new UtxError('edit', 'Invalid P8 indices')
      }
    } else checkPixels(image, mip.width, mip.height)
    const job = jobs.get(info) ?? { info, levels: new Map<number, TextureEdit['image']>() }
    if (job.levels.has(level)) throw new UtxError('edit', `Duplicate edit: ${info.path}, mip ${level}`)
    job.levels.set(level, image)
    jobs.set(info, job)
  }
  return [...jobs.values()]
}

/** One encoder for preview and export. Only the consumed levels are processed. */
function* encodeLevels(filename: string, source: Uint8Array, job: Job, plan: PalettePlan): Generator<EncodedLevel> {
  const { info, levels } = job
  const { format } = info
  let table: ColorTable | undefined
  let heights: { old: G16Image; next: G16Image } | undefined
  let parent: { old: Pixels; next: Pixels } | undefined

  for (let level = Math.min(...levels.keys()); level < info.levels.length; level++) {
    const mip = info.levels[level]!
    const { width, height } = mip
    const replacement = levels.get(level)
    // No surviving DXT edit. Skip dependent levels, not later explicit replacements.
    if (!replacement && parent && parent.old === parent.next) continue
    const generateChild = level + 1 < info.levels.length && !levels.has(level + 1)
    const original = readLevel(filename, source, mip.offset, mip.length)
    let encoded: Uint8Array
    if (format === 'G16') {
      const old = decodeG16(width, height, original)
      let next: G16Image
      if (replacement && 'format' in replacement && replacement.format === 'G16') next = replacement
      else if (replacement && 'rgba' in replacement) next = convertG16(old, replacement)
      else if (heights) next = nextG16(heights.old, heights.next, old)
      else throw new UtxError('edit', 'Expected a G16 replacement')
      encoded = encodeG16(next)
      heights = generateChild ? { old, next } : undefined
    } else if (replacement && 'format' in replacement && replacement.format === 'P8') {
      // No colour lookup needed when the caller provides the entire indexed chain.
      encoded = new Uint8Array(replacement.indices)
      parent = undefined
      if (generateChild) {
        table ??= plan.table(info)
        parent = {
          old: decode(format, width, height, original, table),
          next: decode(format, width, height, encoded, table),
        }
      }
    } else {
      if (format === 'P8') table ??= plan.table(info)
      const old = decode(format, width, height, original, table)
      let next: Pixels
      if (replacement && 'rgba' in replacement) next = replacement
      else if (parent) next = nextMip(parent.old, parent.next, old, format)
      else throw new UtxError('edit', 'Expected an RGBA replacement')
      if (format === 'P8') {
        encoded = mapToIndices(table!, original, old, next)
        // Children use the actual palette colours, not the pre-quantization RGB input.
        if (generateChild) next = decode(format, width, height, encoded, table)
      } else encoded = encodeChanges(format, original, old, next)
      parent = generateChild ? { old, next } : undefined
    }
    yield { level, mip, original, encoded }
    // A single-level preview never resumes this generator.
    if (parent && (format === 'DXT1' || format === 'DXT3' || format === 'DXT5')) {
      parent.next = dxtMipParent(format, original, encoded, parent.old, parent.next)
    }
  }
}

export interface BlockMap {
  readonly width: number
  readonly height: number
  readonly mask: Uint8Array
  readonly count: number
}

export function previewLevel(
  filename: string, source: Uint8Array, directory: Directory, edit: TextureEdit, plan: PalettePlan,
  trace = false,
) {
  const job = jobsFor(directory, [edit])[0]!
  const first = encodeLevels(filename, source, job, plan).next()
  if (first.done) throw new UtxError('edit', 'Missing preview level')
  const { mip, encoded, original } = first.value
  const { format } = job.info
  const pixels = decode(format, mip.width, mip.height, encoded, format === 'P8' ? plan.table(job.info) : undefined)
  let blocks: BlockMap | null = null
  if (trace && (format === 'DXT1' || format === 'DXT3' || format === 'DXT5')) {
    const width = Math.ceil(mip.width / 4), height = Math.ceil(mip.height / 4)
    const mask = new Uint8Array(width * height)
    const stride = format === 'DXT1' ? 8 : 16
    let count = 0
    for (let i = 0; i < mask.length; i++) {
      if (blockChanged(original, encoded, i * stride, stride)) {
        mask[i] = 255
        count++
      }
    }
    blocks = { width, height, mask, count }
  }
  return { pixels, blocks }
}

type Patch = { encoded: Uint8Array } & (
  { kind: 'texture'; change: ChangedLevel } | { kind: 'palette'; change: ChangedPalette }
)

function* groupedJobs(directory: Directory, groups: Iterable<readonly TextureEdit[]>) {
  const seen = new Set<TextureInfo>()
  for (const edits of groups) {
    for (const job of jobsFor(directory, edits)) {
      if (seen.has(job.info)) throw new UtxError('edit', 'Split mip chain: ' + job.info.path)
      seen.add(job.info)
      yield job
    }
  }
}

export function assemble(
  filename: string, source: Uint8Array, directory: Directory, groups: Iterable<readonly TextureEdit[]>,
  plan: PalettePlan, reindex: (file: Uint8Array) => Directory,
) {
  const patches: Patch[] = []
  for (const { palette, colors } of plan.changes.values()) {
    const changedBytes = countDifferences(readLevel(filename, source, palette.offset, 1024), colors)
    if (changedBytes) patches.push({
      kind: 'palette', encoded: colors, change: { ...palette, length: 1024, changedBytes },
    })
  }
  for (const job of groupedJobs(directory, groups)) {
    for (const { level, mip, original, encoded } of encodeLevels(filename, source, job, plan)) {
      const changedBytes = countDifferences(original, encoded)
      if (changedBytes) patches.push({
        kind: 'texture', encoded, change: { ...mip, level, path: job.info.path, changedBytes },
      })
    }
  }
  patches.sort((a, b) => a.change.offset - b.change.offset)
  const bytes = new Uint8Array(source)
  let end = 0, changedBytes = 0
  const changes: ChangedLevel[] = []
  const paletteChanges: ChangedPalette[] = []
  for (const patch of patches) {
    const { offset, length } = patch.change
    if (offset < end || length !== patch.encoded.length) throw new UtxError('verify', 'Invalid write range')
    writeLevel(filename, bytes, offset, patch.encoded)
    end = offset + length
    changedBytes += patch.change.changedBytes
    if (patch.kind === 'palette') paletteChanges.push(patch.change)
    else changes.push(patch.change)
  }

  if (patches.length) {
    const after = reindex(bytes)
    for (const patch of patches) {
      const { offset, length, path } = patch.change
      if (patch.kind === 'texture') {
        const current = after.texture(path)
        const mip = current.levels[patch.change.level]
        if (!mip || current.format !== directory.texture(path).format ||
            mip.width !== patch.change.width || mip.height !== patch.change.height ||
            mip.length !== length || mip.offset !== offset) {
          throw new UtxError('verify', `Output disagrees with texture plan: ${path}`)
        }
      } else if (!after.palettes.some(p => p.path === path && p.offset === offset)) {
        throw new UtxError('verify', `Output disagrees with palette plan: ${path}`)
      }
      if (countDifferences(patch.encoded, readLevel(filename, bytes, offset, length))) {
        throw new UtxError('verify', `Incorrect output data: ${path}`)
      }
    }
    // Disjoint, byte-exact patches and the global difference count guard the entire file.
    if (countDifferences(source, bytes) !== changedBytes) {
      throw new UtxError('verify', 'Unexpected modifications outside the write plan')
    }
  }
  return { bytes, changes, paletteChanges, changedBytes }
}
