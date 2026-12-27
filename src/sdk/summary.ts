import type { DiagnosticCode, OperationResult, PackageResult, Report } from './types.ts'

type Counts<T extends string> = Partial<Record<T, number>>
type Totals = {
  operations: Counts<OperationResult['status']>
  diagnostics: Counts<DiagnosticCode>
  errors: number
  warnings: number
}
export type PackageSummary = Totals & Pick<PackageResult, 'path' | 'status'>
export type ReportSummary = Totals & {
  packages: Counts<PackageResult['status']>
  byPackage: PackageSummary[]
}

function increment<T extends string>(counts: Counts<T>, key: T) {
  counts[key] = (counts[key] ?? 0) + 1
}

/** Sparse counters only: no payloads, per-operation IDs or duplicated diagnostics. */
export function summarizeReport(report: Report): ReportSummary {
  const key = (path: string) => path.replaceAll('\\', '/').normalize('NFC').toLowerCase()
  const totals = (): Totals => ({ operations: {}, diagnostics: {}, errors: 0, warnings: 0 })
  const summary: ReportSummary = { ...totals(), packages: {}, byPackage: [] }
  const files = new Map<string, PackageSummary>()
  function group(path: string, status: PackageResult['status'] = 'blocked') {
    const id = key(path)
    const known = files.get(id)
    if (known) return known
    const item = { ...totals(), path, status }
    files.set(id, item)
    summary.byPackage.push(item)
    increment(summary.packages, status)
    return item
  }
  for (const pkg of report.packages) group(pkg.path, pkg.status)
  // Cancellation can leave operations for files not visited by the iterator.
  for (const op of report.operations) {
    increment(summary.operations, op.status)
    increment(group(op.file).operations, op.status)
  }
  for (const issue of report.diagnostics) {
    const severity = issue.severity === 'error' ? 'errors' : 'warnings'
    increment(summary.diagnostics, issue.code)
    summary[severity]++
    if (issue.file) {
      const pkg = group(issue.file)
      increment(pkg.diagnostics, issue.code)
      pkg[severity]++
    }
  }
  return summary
}
