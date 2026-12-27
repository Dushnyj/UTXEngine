import type { Template } from '../../src/graphics/index.ts'
import type { Asset, Operation, Recipe } from '../../src/sdk/index.ts'
import type { Picture, Replacement } from './protocol.ts'

export interface DocumentTarget {
  file: string
  edit: Replacement
}

// Only the browser deals in File objects and editing sessions. Everything past this
// boundary, including the order of stacked templates, is a normal SDK recipe.
export async function toRecipe(targets: readonly DocumentTarget[]) {
  const assets: Asset[] = [], operations: Operation[] = []
  const pictures = new Map<File, Map<string, Asset>>()
  const templates = new Map<Template, Asset>()
  const sessions: Record<string, string> = {}
  const names: Record<string, string> = {}
  const register = (asset: Asset) => {
    assets.push(asset)
    return asset
  }
  async function picture(p: Picture) {
    const variants = pictures.get(p.input) ?? new Map<string, Asset>()
    pictures.set(p.input, variants)
    const key = p.fit + ':' + p.smooth
    const cached = variants.get(key)
    if (cached) return cached
    const id = 'a' + assets.length
    const asset = register({ id, kind: 'png', fit: p.fit, smooth: p.smooth,
      png: new Uint8Array(await p.input.arrayBuffer()) })
    names[id] = p.input.name
    variants.set(key, asset)
    return asset
  }
  function template(t: Template) {
    let a = templates.get(t)
    if (!a) {
      a = register({ id: 'a' + assets.length, kind: 'template', template: t })
      templates.set(t, a)
    }
    return a
  }
  for (const { file, edit } of targets) {
    const append = (asset: Asset) => {
      const id = 'op' + operations.length
      operations.push({ file, texture: edit.path, level: edit.level, asset: asset.id, id })
      return id
    }
    if ('input' in edit) append(await picture(edit))
    else {
      if (edit.base !== 'original') throw new Error('Для проекта нужна исходная основа слоя.')
      if (edit.under?.picture) append(await picture(edit.under.picture))
      for (const t of edit.under?.templates ?? []) append(template(t))
      sessions[append(template(edit.template))] = edit.session
    }
  }
  const recipe: Recipe = { version: 1, assets, operations }
  return { recipe, sessions, names }
}

export function asTemplates(assets: readonly Asset[]) {
  return assets.flatMap(a => a.kind === 'template' ? [a.template] : [])
}
