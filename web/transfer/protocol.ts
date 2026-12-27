import type { RasterState, Template } from '../../src/graphics/index.ts'
import type { Fit } from '../../src/transfer/index.ts'
import type { BlockMap, Pixels } from '../../src/utx/index.ts'

export interface Picture {
  path: string
  level: number
  input: File
  fit: Fit
  smooth: boolean
  frozen?: boolean
}

export interface Drawing {
  path: string
  level: number
  template: Template
  session: string
  // Applied operations remain editable inputs, never a round trip through DXT.
  under?: { picture?: Picture; templates: Template[] }
  base: 'original' | 'current'
}

export type Replacement = Picture | Drawing
export type Plane = 'base' | 'layers' | 'encoded' | 'isolated'

export type Task =
  | { kind: 'unpack'; file: File }
  | { kind: 'preview'; edit: Picture; original?: File }
  | { kind: 'canvas'; edit: Drawing; plane: Plane; thumbnail?: boolean; original?: File }
  | { kind: 'assemble'; edits: Replacement[]; original?: File }
  | { kind: 'png'; path: string; level: number; rgba: boolean }

export interface Proof {
  kind: 'preview'
  before: Blob
  after: Blob
  scaled: Blob
  width: number
  height: number
  mode: string
}
export interface Assembly {
  kind: 'assemble'
  file: File
  bytes: number
  levels: number
  changed: string[]
  edits: Replacement[]
}
export type Result = Proof | Assembly | { kind: 'png'; blob: Blob }
  | { kind: 'canvas'; pixels: Pixels; heights?: Uint16Array; raster?: RasterState; blocks?: BlockMap }
  | { kind: 'unpack'; inputs: { path: string; file: File }[] }
