import type { Rasterize, Template } from '../graphics/index.ts'
import type { Fit } from '../transfer/index.ts'
import type { BlockMap, ChangedLevel, Pixels, TextureFormat, UtxError } from '../utx/index.ts'

export const SDK_CONTRACT_VERSION = '1.0'
export const RENDERER_VERSION = 1

/** In-memory inputs are snapped at registration. Deferred readers must match a trusted digest on every read. */
export type Original = { path: string } & (
  | { bytes: Uint8Array }
  | { sha256: string; read(): Uint8Array | Promise<Uint8Array> }
)

export type Asset =
  | { id: string; kind: 'template'; template: Template }
  | { id: string; kind: 'png'; png: Uint8Array; fit: Fit; smooth: boolean }

export interface Fingerprint {
  packageSha256: string
  /** Selected MIP, descendant payloads and effective palette, independent of file offsets. */
  contentSha256: string
  format: TextureFormat
  width: number
  height: number
  levels: number
}

export interface Target {
  file: string
  texture: string
  level: number
}

export interface Operation extends Target {
  id: string
  asset: string
  enabled?: boolean
  expected?: Fingerprint
  /** Unresolved during initial preflight. Requires explicit approval before this step can run. */
  pendingPin?: true
  /** Geometry only. A different payload still requires explicit approval. */
  allowResize?: boolean
}

export interface Recipe {
  version: 1
  /** Missing in legacy v1 drafts. Both fields are written by serializeRecipe. */
  contractVersion?: typeof SDK_CONTRACT_VERSION
  rendererVersion?: typeof RENDERER_VERSION
  assets: readonly Asset[]
  operations: readonly Operation[]
}

export type DiagnosticCode =
  | 'invalid-recipe' | 'invalid-options' | 'invalid-source' | 'duplicate-source' | 'file-missing' | 'source-changed'
  | 'source-read' | 'unsupported-container' | 'invalid-package' | 'palette-missing' | 'palette-ambiguous'
  | 'texture-missing' | 'mip-missing' | 'format-changed' | 'size-changed' | 'mips-changed'
  | 'pin-missing' | 'package-changed' | 'content-changed' | 'replacement-conflict' | 'rasterizer-required'
  | 'invalid-image' | 'render-failed' | 'encode-failed' | 'verify-failed' | 'cancelled' | 'memory-limit'

export interface Diagnostic {
  code: DiagnosticCode
  stage: 'recipe' | 'source' | 'open' | 'compatibility' | 'plan' | 'render' | 'encode' | 'verify'
  severity: 'warning' | 'error'
  message: string
  file?: string
  texture?: string
  level?: number
  operation?: string
  relatedOperation?: string
  dependency?: string
  cause?: { code: UtxError['code']; offset?: number }
}

export class SdkError extends Error {
  readonly diagnostic: Diagnostic
  constructor(diagnostic: Diagnostic, cause?: unknown) {
    super(diagnostic.message, { cause })
    this.name = 'SdkError'
    this.diagnostic = diagnostic
  }
}

export type OperationResult = Target & {
  id: string
  status: 'disabled' | 'failed' | 'blocked' | 'ready' | 'previewed' | 'built'
  observed?: Fingerprint
}
export interface PackageResult {
  path: string
  status: 'failed' | 'blocked' | 'ready' | 'previewed' | 'built' | 'skipped'
  inputSha256?: string
  outputSha256?: string
  changedBytes?: number
  changes?: readonly ChangedLevel[]
}

export interface Report {
  ok: boolean
  diagnostics: Diagnostic[]
  operations: OperationResult[]
  packages: PackageResult[]
}

export interface Preview extends Target {
  before: Pixels
  after: Pixels
  blocks: BlockMap | null
}

export interface Output {
  path: string
  bytes: Uint8Array
}

export interface RunOptions {
  /** Reject active operations without an approved baseline. Existing fingerprints are always checked. */
  requirePinned?: boolean
  rasterize?: Rasterize
  signal?: { readonly aborted: boolean }
  onProgress?: (progress: { file: string; completed: number; total: number }) => void
}

export interface BuildOptions extends RunOptions {
  /** Independent by default: a failed file never releases partial edits. */
  mode?: 'independent' | 'atomic'
}
