import type { UtxPackage } from '../utx/index.ts'
import { checkSignal, inspect, plan, renderGroups, type Entry } from './operations.ts'
import { filePath, migrateRecipe } from './recipe.ts'
import { failure, sha256, sources, type Library } from './sources.ts'
import { summarizeReport } from './summary.ts'
import { SdkError } from './types.ts'
import type { BuildOptions, Diagnostic, OperationResult, Original, Output, PackageResult, Preview, Recipe, Report,
  RunOptions } from './types.ts'

type Action = 'preflight' | 'preview' | 'build'
type Batch = { report: Report; outputs: Output[] }

function checkMode(options: BuildOptions, streaming: boolean) {
  if (options.requirePinned !== undefined && typeof options.requirePinned !== 'boolean') {
    throw new SdkError({ code: 'invalid-options', stage: 'plan', severity: 'error', message: 'Expected boolean requirePinned' })
  }
  if (options.mode === undefined || options.mode === 'independent' || (!streaming && options.mode === 'atomic')) return
  throw new SdkError({ code: 'invalid-options', stage: 'plan', severity: 'error',
    message: streaming ? 'Streaming requires independent packages' : 'Unknown batch mode' })
}

function organize(recipe: Recipe) {
  const assets = new Map(recipe.assets.map(a => [a.id, a]))
  const files = new Map<string, Entry[]>()
  const operations: OperationResult[] = []
  for (const op of recipe.operations) {
    const { id, file, texture, level } = op
    const result: OperationResult = { id, file, texture, level, status: op.enabled === false ? 'disabled' : 'blocked' }
    operations.push(result)
    const key = filePath(file)!.normalize('NFC').toLowerCase()
    const targets = files.get(key) ?? []
    targets.push({ op, result, asset: assets.get(op.asset)! })
    files.set(key, targets)
  }
  return { files, operations }
}

async function processFile(library: Library, entries: Entry[], action: Action, options: RunOptions, budget: number) {
  const file = entries[0]!.op.file
  const record: PackageResult = { path: file, status: 'failed' }
  const report: Report = { ok: false, diagnostics: [], operations: entries.map(e => e.result), packages: [record] }
  const outputs: Output[] = [], previews: Preview[] = []
  let used = 0
  try {
    checkSignal(options)
    const source = await library.load(file)
    record.inputSha256 = source.hash
    record.path = source.path
    const stacks = await plan(source, entries, report.diagnostics, options, action === 'preflight')
    checkSignal(options)
    if (action !== 'build') {
      used = inspect(source, stacks, options, report.diagnostics, action === 'preview' ? previews : undefined, budget)
    }
    if (!report.diagnostics.some(d => d.severity === 'error')) {
      if (action === 'build') {
        const output = source.pkg.buildGroups(renderGroups(source.pkg, stacks, options))
        record.outputSha256 = output.changedBytes ? await sha256(output.bytes) : source.hash
        checkSignal(options)
        record.changedBytes = output.changedBytes
        record.changes = output.changes
        outputs.push({ path: source.path, bytes: output.bytes })
      }
      record.status = action === 'build' ? 'built' : action === 'preview' ? 'previewed' : 'ready'
      report.ok = true
    }
  } catch (error) {
    const d = record.inputSha256 ? failure(error, 'encode', 'encode-failed') : failure(error, 'source', 'source-read')
    if (d.code === 'file-missing' && entries.every(e => e.result.status === 'disabled')) {
      // No registered original to restore. Never downgrade a failed read or digest mismatch.
      report.diagnostics.push({ ...d, file, severity: 'warning' })
      record.status = 'skipped'
      report.ok = true
      return { report, outputs, previews, used }
    }
    report.diagnostics.push({ file: record.path, ...d })
    if (!d.operation) {
      for (const op of report.operations) if (op.status === 'blocked') op.status = 'failed'
    }
  }
  if (record.status === 'ready' || record.status === 'built' || record.status === 'previewed') {
    for (const op of report.operations) if (op.status === 'blocked') op.status = record.status
  } else {
    previews.length = 0
    used = 0
  }
  return { report, outputs, previews, used }
}

/** Internal worker path for a single already-open original. Only local, unbound drafts are allowed. */
export async function buildSnapshot(pkg: UtxPackage, input: Recipe, options: RunOptions = {}) {
  checkMode(options, false)
  checkSignal(options)
  const recipe = migrateRecipe(input)
  for (const op of recipe.operations) {
    if (op.file !== pkg.filename || op.expected || op.pendingPin || options.requirePinned) {
      throw new SdkError({ code: 'invalid-recipe', stage: 'recipe', severity: 'error', file: op.file,
        operation: op.id, texture: op.texture, level: op.level,
        message: 'Expected an unbound draft for the open package; use a workspace for pinned operations' })
    }
  }
  const entries = organize(recipe).files.values().next().value ?? []
  const diagnostics: Diagnostic[] = []
  const stacks = await plan({ pkg }, entries, diagnostics, options)
  const error = diagnostics.find(issue => issue.severity === 'error')
  if (error) throw new SdkError(error)
  checkSignal(options)
  try {
    const output = pkg.buildGroups(renderGroups(pkg, stacks, options))
    checkSignal(options)
    return output
  } catch (cause) {
    if (cause instanceof SdkError) throw cause
    throw new SdkError({ ...failure(cause, 'encode', 'encode-failed'), file: pkg.filename }, cause)
  }
}

/** No filesystem, DOM, network, or mutable "current file": every invocation starts from the registered originals. */
export function createWorkspace(originals: readonly Original[]) {
  const library = sources(originals)

  async function* batches(files: Map<string, Entry[]>, action: Action, options: RunOptions) {
    let completed = 0, budget = 256 * 1024 * 1024
    for (const entries of files.values()) {
      const result = await processFile(library, entries, action, options, budget)
      budget -= result.used
      options.onProgress?.({ file: result.report.packages[0]!.path, completed: ++completed, total: files.size })
      yield result
      if (result.report.diagnostics.some(d => d.code === 'cancelled')) break
    }
  }

  async function collect(recipe: Recipe, action: Action, options: BuildOptions) {
    const { files, operations } = organize(recipe)
    const report: Report = { ok: true, diagnostics: [], operations, packages: [] }
    const outputs: Output[] = [], previews: Preview[] = []
    for await (const part of batches(files, action, options)) {
      report.ok &&= part.report.ok
      report.packages.push(...part.report.packages)
      for (const d of part.report.diagnostics) report.diagnostics.push(d)
      outputs.push(...part.outputs)
      for (const p of part.previews) previews.push(p)
    }
    if (!report.ok && options.mode === 'atomic') {
      outputs.length = 0
      for (const op of report.operations) if (op.status === 'built') op.status = 'blocked'
      for (const pkg of report.packages) if (pkg.status === 'built') pkg.status = 'blocked'
    }
    return { report, outputs, previews }
  }

  async function preflight(input: Recipe, options: RunOptions = {}) {
    const run = { ...options }
    checkMode(run, false)
    const recipe = migrateRecipe(input)
    const { report } = await collect(recipe, 'preflight', run)
    const pinned: Recipe | null = report.ok ? { ...recipe, operations: recipe.operations.map((op, i) => {
      const observed = report.operations[i]!.observed
      // Never rebase a disabled step on possibly different content, or resolve a pending
      // approval implicitly just because a previously absent file became available.
      if (op.enabled === false) {
        if (op.expected || op.pendingPin) return op
        if (run.requirePinned || !observed) return { ...op, pendingPin: true as const }
      }
      return observed ? { ...op, expected: { ...observed } } : op
    }) } : null
    return { report, pinned, summary: summarizeReport(report) }
  }

  async function preview(input: Recipe, options: RunOptions = {}) {
    checkMode(options, false)
    const { report, previews } = await collect(migrateRecipe(input), 'preview', { ...options })
    return { report, previews }
  }

  async function build(input: Recipe, options: BuildOptions = {}): Promise<Batch> {
    checkMode(options, false)
    const { report, outputs } = await collect(migrateRecipe(input), 'build', { ...options })
    return { report, outputs }
  }

  /** Backpressure: the next package is read only after the caller resumes the iterator. */
  async function* buildEach(input: Recipe, options: RunOptions = {}): AsyncGenerator<Batch> {
    checkMode(options, true)
    const { files } = organize(migrateRecipe(input))
    for await (const { report, outputs } of batches(files, 'build', { ...options })) yield { report, outputs }
  }
  return Object.freeze({ open: library.open, catalog: library.catalog, preflight, preview, build, buildEach })
}

export type Workspace = ReturnType<typeof createWorkspace>
