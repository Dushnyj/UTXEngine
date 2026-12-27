import { compose, type Rasterize, type Surface } from '../graphics/index.ts'
import { importPng, prepareReplacement, toPixels } from '../transfer/index.ts'
import { Variants } from '../transfer/variants.ts'
import { convertG16 } from '../utx/g16.ts'
import { mapToIndices } from '../utx/p8.ts'
import type { TextureEdit, TextureInfo, UtxPackage } from '../utx/index.ts'
import { failure, type Library } from './sources.ts'
import { SdkError, type Asset, type Diagnostic, type Fingerprint, type Operation, type OperationResult,
  type Preview, type RunOptions } from './types.ts'

export type Entry = { op: Operation; result: OperationResult; asset: Asset }
type Package = Awaited<ReturnType<Library['load']>>
type Stack = { info: TextureInfo; level: number; steps: Entry[] }
type Stacks = Map<TextureInfo, Map<number, Stack>>

function compare(op: Operation, current: Fingerprint, requirePinned: boolean): Diagnostic[] {
  const old = op.expected
  const issues: Diagnostic[] = []
  function report(code: Diagnostic['code'], message: string, warning = false) {
    issues.push({ code, message, stage: 'compatibility', severity: warning ? 'warning' : 'error' })
  }
  if (!old) {
    if (requirePinned || op.pendingPin) report('pin-missing', 'Approve an observed fingerprint before applying this step')
    return issues
  }
  if (old.format !== current.format) report('format-changed', 'Texture format changed')
  if (old.levels !== current.levels) report('mips-changed', 'Stored MIP count changed')
  if (old.width !== current.width || old.height !== current.height) {
    report('size-changed', 'Target geometry changed', op.allowResize)
  }
  if (old.contentSha256 !== current.contentSha256) report('content-changed', 'MIP chain or palette changed')
  if (!issues.length && old.packageSha256 !== current.packageSha256) {
    report('package-changed', 'Package changed outside target', true)
  }
  return issues
}

function diagnostic(step: Entry, d: Diagnostic): Diagnostic {
  const { id, file, texture, level } = step.op
  if (step.result.status === 'disabled') return { ...d, operation: id, file, texture, level, severity: 'warning' }
  if (d.severity === 'error') step.result.status = 'failed'
  return { ...d, operation: id, file, texture, level }
}

function conflict(step: Entry, prior: Entry) {
  return diagnostic(step, { code: 'replacement-conflict', stage: 'plan', severity: 'error',
    message: 'Replacement would discard a previous operation', relatedOperation: prior.op.id })
}

export function checkSignal(options: RunOptions) {
  if (options.signal?.aborted) throw new SdkError({
    code: 'cancelled', message: 'Processing cancelled', stage: 'plan', severity: 'error',
  })
}

type PlanSource = Pick<Package, 'pkg'> & Partial<Pick<Package, 'fingerprint'>>

export async function plan(source: PlanSource, entries: Entry[], diagnostics: Diagnostic[], options: RunOptions,
  observeDisabled = false) {
  const groups: Stacks = new Map()
  const pins = new Map<TextureInfo, Map<number, Fingerprint>>()
  for (const step of entries) {
    checkSignal(options)
    const { op, result, asset } = step
    const disabled = result.status === 'disabled'
    if (disabled && !observeDisabled) continue
    let info: TextureInfo
    try { info = source.pkg.texture(op.texture) }
    catch (error) {
      diagnostics.push(diagnostic(step, failure(error, 'compatibility', 'texture-missing')))
      continue
    }
    const level = op.level
    if (!info.levels[level]) {
      diagnostics.push(diagnostic(step, { code: 'mip-missing', stage: 'compatibility', severity: 'error',
        message: 'Target MIP missing' }))
      continue
    }
    const levels = groups.get(info) ?? new Map<number, Stack>()
    const stack = levels.get(level) ?? { info, level, steps: [] }
    const prior = stack.steps.at(-1)
    if (!disabled && prior && asset.kind === 'png') {
      diagnostics.push(conflict(step, prior))
      continue
    }
    try {
      if (source.fingerprint) {
        const byLevel = pins.get(info) ?? new Map<number, Fingerprint>()
        const pin = byLevel.get(level) ?? await source.fingerprint(info, level)
        byLevel.set(level, pin)
        pins.set(info, byLevel)
        result.observed = { ...pin }
        for (const issue of compare(op, pin, options.requirePinned === true)) diagnostics.push(diagnostic(step, issue))
      }
      if (disabled) continue
      stack.steps.push(step)
      levels.set(level, stack)
      groups.set(info, levels)
    } catch (error) {
      diagnostics.push(diagnostic(step, failure(error, 'compatibility', 'invalid-package')))
    }
  }
  return groups
}

const noRasterizer: Rasterize = () => {
  throw new SdkError({ code: 'rasterizer-required', severity: 'error', stage: 'render',
    message: 'Supply a rasterizer for visible text and image layers' })
}

function surface(pkg: UtxPackage, path: string, level: number, image?: TextureEdit['image']): Surface {
  if (pkg.texture(path).format !== 'G16') return image ? toPixels(pkg, path, image) : pkg.pixels(path, level)
  if (image && 'values' in image) return image
  const native = pkg.native(path, level)
  if (native.format !== 'G16') throw new Error('Expected native heights')
  return image && 'rgba' in image ? convertG16(native, image) : native
}

function render(pkg: UtxPackage, stack: Stack, options: RunOptions, variants: Variants): TextureEdit {
  const { info, level, steps } = stack
  const path = info.path
  let image: TextureEdit['image'] | undefined
  let indexed: { indices: Uint8Array; before: ReturnType<typeof toPixels> } | undefined
  for (const step of steps) {
    checkSignal(options)
    const { asset } = step
    try {
      if (asset.kind === 'png') {
        const target = { path, level, fit: asset.fit, smooth: asset.smooth }
        const key = variants.key(asset, info, target)
        image = variants.get(key)
        if (!image) {
          image = prepareReplacement(pkg, target, importPng(asset.png, pkg, path)).image
          variants.set(key, image)
        }
      } else {
        const base = surface(pkg, path, level, image)
        if (image && 'indices' in image && 'rgba' in base) indexed = { indices: image.indices, before: base }
        image = compose(base, asset.template, options.rasterize ?? noRasterizer)
      }
    } catch (error) {
      throw new SdkError(diagnostic(step, failure(error, 'render',
        asset.kind === 'png' ? 'invalid-image' : 'render-failed')), error)
    }
  }
  if (!image) throw new Error('Empty operation stack')
  // When an indexed PNG replaces the base, preserve its duplicate indices under untouched pixels.
  if (indexed && 'rgba' in image) {
    const table = { colors: pkg.palette(path), masked: info.palette!.masked }
    const indices = mapToIndices(table, indexed.indices, indexed.before, image)
    image = { format: 'P8', width: image.width, height: image.height, indices }
  }
  return { path, level, image }
}

export function* renderGroups(pkg: UtxPackage, groups: Stacks, options: RunOptions) {
  const variants = new Variants()
  for (const levels of groups.values()) {
    yield Array.from(levels.values(), stack => render(pkg, stack, options, variants))
  }
}

/** Internal editor path: render live assets directly, without copying binary layers or creating a recipe. */
export function renderTarget(pkg: UtxPackage, path: string, level: number, assets: readonly Asset[],
  rasterize?: Rasterize): TextureEdit['image'] {
  const info = pkg.texture(path)
  if (!assets.length) {
    return info.format === 'G16' || info.format === 'P8' ? pkg.native(path, level) : pkg.pixels(path, level)
  }
  const steps: Entry[] = []
  for (const asset of assets) {
    const op = { id: asset.id, file: pkg.filename, texture: path, level, asset: asset.id }
    const step: Entry = { op, asset, result: { ...op, status: 'blocked' } }
    const prior = steps.at(-1)
    if (prior && asset.kind === 'png') throw new SdkError(conflict(step, prior))
    steps.push(step)
  }
  return render(pkg, { info, level, steps }, rasterize ? { rasterize } : {}, new Variants()).image
}

export function inspect(source: Package, groups: Stacks, options: RunOptions, diagnostics: Diagnostic[],
  previews?: Preview[], budget = 0) {
  let used = 0
  const variants = new Variants()
  for (const levels of groups.values()) for (const stack of levels.values()) {
    const { level, info, steps } = stack
    if (steps.some(step => step.result.status === 'failed')) continue
    const last = steps.at(-1)!
    try {
      const m = info.levels[level]!
      if (previews && (used += 9 * m.width * m.height) > budget) {
        throw new SdkError(diagnostic(last, { code: 'memory-limit', severity: 'error', stage: 'plan',
          message: 'Preview exceeds 256 MiB; select a smaller set' }))
      }
      const edit = render(source.pkg, stack, options, variants)
      if (previews) {
        const { pixels, blocks } = source.pkg.previewBlocks(edit)
        previews.push({ file: source.path, texture: info.path, level, blocks,
          before: source.pkg.pixels(info.path, level), after: pixels })
      }
    } catch (error) {
      const d = failure(error, 'encode', 'encode-failed')
      if (d.code === 'cancelled' || d.code === 'memory-limit') throw error
      diagnostics.push(d.operation ? d : diagnostic(last, d))
    }
  }
  return used
}
