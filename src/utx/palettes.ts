import { UtxError } from './binary.ts'
import type { PaletteLink, readDirectory } from './directory.ts'
import { readLevel, type Envelope } from './envelope.ts'
import { checkColors, type ColorTable } from './p8.ts'
import { paletteOffset, type TextureInfo } from './texture.ts'

export interface PaletteInfo {
  readonly path: string
  readonly offset: number
  /** Known P8 consumers in this package, not references from other packages. */
  readonly consumers: readonly string[]
}

export interface PaletteEdit {
  /** Must be an object from this exact snapshot's palettes list. */
  readonly palette: PaletteInfo
  readonly colors: Uint8Array
  readonly confirmShared?: boolean
}

export interface OpenOptions {
  readonly resolvePalette?: (link: PaletteLink) => Uint8Array | undefined
}

export function listPalettes(body: Envelope, directory: ReturnType<typeof readDirectory>,
  textures: readonly TextureInfo[]): readonly PaletteInfo[] {
  const users = new Map<number, string[]>()
  for (const { path, palette } of textures) {
    if (!palette || !('offset' in palette)) continue
    const list = users.get(palette.offset) ?? []
    list.push(path)
    users.set(palette.offset, list)
  }
  return Object.freeze([...directory.palettes.values()].map(entry => {
    const offset = paletteOffset(body, directory.names, entry) + body.prefix
    return Object.freeze({ path: entry.path, offset, consumers: Object.freeze(users.get(offset) ?? []) })
  }))
}

export function bindPalettes(filename: string, source: Uint8Array,
  palettes: readonly PaletteInfo[], options: OpenOptions) {
  const local = new Set(palettes)
  const imported = new Map<PaletteLink, Uint8Array>()

  function paletteColors(palette: PaletteInfo) {
    if (!local.has(palette)) throw new UtxError('edit', 'Palette is not from this snapshot')
    return readLevel(filename, source, palette.offset, 1024)
  }

  function plan(edits: readonly PaletteEdit[]) {
    const changes = new Map<number, PaletteEdit>()
    for (const { palette, colors, confirmShared } of edits) {
      if (!local.has(palette)) throw new UtxError('edit', 'Palette is not from this snapshot')
      if (changes.has(palette.offset)) throw new UtxError('edit', 'Duplicate palette edit')
      if (palette.consumers.length > 1 && confirmShared !== true) {
        throw new UtxError('edit', `Shared palette: ${palette.path} (${palette.consumers.length} textures)`)
      }
      checkColors(colors)
      changes.set(palette.offset, { palette, colors: new Uint8Array(colors) })
    }

    function table(info: TextureInfo): ColorTable {
      const ref = info.palette
      if (!ref) throw new UtxError('edit', 'Texture does not use a palette')
      if ('offset' in ref) {
        const colors = changes.get(ref.offset)?.colors ?? readLevel(filename, source, ref.offset, 1024)
        return { colors, masked: ref.masked }
      }
      const link = ref.external
      let colors = imported.get(link)
      if (!colors) {
        const resolved = options.resolvePalette?.(link)
        if (!resolved) {
          throw new UtxError('texture', `Missing external palette: ${link.packageName}.${link.path}`)
        }
        checkColors(resolved)
        colors = new Uint8Array(resolved)
        imported.set(link, colors)
      }
      return { colors, masked: ref.masked }
    }
    return { changes, table }
  }

  return { paletteColors, plan }
}

export type PalettePlan = ReturnType<ReturnType<typeof bindPalettes>['plan']>
