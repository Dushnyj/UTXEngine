export { decodeBase64, encodeBase64 } from './base64.ts'
export {
  defaults, maxLayers, maxPoints, maxStrokes, maxTemplate, parseTemplate, serialize, validate,
  type Common, type Layer, type MaskedRect, type Patch, type Point, type Raster, type Stroke, type Template,
} from './model.ts'
export {
  beginRaster, cloneSurface, compose, projectRaster, startStroke, transparent, type RasterState, type Rasterize,
} from './compose.ts'
export { assertRect, crop, fillRegion, gradient, polygonMask, transform, type Rect, type Surface } from './regions.ts'
export { strokePath, type Span } from './stroke.ts'
export { appendStroke, blank, budget, paintTarget } from './paintLayer.ts'
export { liveStroke, type Region } from './live.ts'
export { baked, bounds, encodeFragment, extent, geometry, identity, pixelsIn, reshape, tight, type Transform } from './fragments.ts'
