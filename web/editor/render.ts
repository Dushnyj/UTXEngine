import { createBrowserRasterizer } from '../../src/browser/index.ts'
import { compose, transparent, type RasterState, type Surface } from '../../src/graphics/index.ts'
import { renderTarget } from '../../src/sdk/operations.ts'
import { toPixels } from '../../src/transfer/index.ts'
import type { TextureEdit, UtxPackage } from '../../src/utx/index.ts'
import type { Drawing, Plane } from '../transfer/protocol.ts'
import { asTemplates, toRecipe } from '../transfer/recipe.ts'

type Painted = { image: TextureEdit['image']; raster?: RasterState }

export async function paint(edit: Drawing, source: UtxPackage, plane: Plane, thumbnail: boolean): Promise<Painted> {
  const { path, level, template } = edit
  const { recipe } = await toRecipe([{ file: source.filename, edit }])
  const adapter = await createBrowserRasterizer(asTemplates(recipe.assets))
  try {
    const byId = new Map(recipe.assets.map(a => [a.id, a]))
    const stack = recipe.operations.map(op => byId.get(op.asset)!)
    const render = () => renderTarget(source, path, level, stack, adapter.rasterize)
    if (plane === 'encoded') return { image: render() }
    // Live tools need the editable, pre-quantization surface and state of the last raster.
    // The lower operations are replayed from the same original as the final SDK build.
    stack.pop()
    const base = render()
    if (plane === 'base') return { image: base }
    const input: Surface = plane === 'isolated' ? transparent(base.width, base.height)
      : 'values' in base ? base : toPixels(source, path, base)
    let raster: RasterState | undefined
    const image = compose(input, template, adapter.rasterize,
      plane === 'layers' && !thumbnail ? state => { raster = state } : undefined)
    return { image, ...(raster && { raster }) }
  } finally { adapter.close() }
}
