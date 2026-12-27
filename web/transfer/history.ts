import type { Template } from '../../src/graphics/index.ts'
import type { Draft } from './edits.ts'

type State = Map<string, Draft>

// Shared images, templates and underlying typed-array storage are charged once.
// This is a retention budget for history, not a limit on the active document.
export function trimEdits(past: State[], limit = 384 * 1024 * 1024) {
  const seen = new Set<object | string>()
  let bytes = 0
  function add(value: object | string, size: number) {
    if (seen.has(value)) return
    seen.add(value)
    bytes += size
  }
  function template(t: Template) {
    if (seen.has(t)) return
    add(t, 64 + t.layers.length * 160)
    function binary(value?: ArrayBufferView) {
      if (value) add(value.buffer, value.buffer.byteLength)
    }
    for (const layer of t.layers) {
      if (layer.kind === 'image') add(layer.src, layer.src.length * 2)
      if (layer.kind === 'region') { binary(layer.rect.mask); template(layer.template) }
      if (layer.kind === 'raster') {
        const image = layer.patch?.image
        if (image) binary('rgba' in image ? image.rgba : image.values)
        binary(layer.patch?.mask)
        binary(layer.clear?.mask)
      }
      const strokes = layer.kind === 'raster' ? layer.strokes : layer.kind === 'stroke' ? [layer] : []
      for (const stroke of strokes) {
        binary(stroke.mask)
        add(stroke.points, 128 + stroke.points.length * 32)
      }
    }
  }
  for (let i = past.length - 1; i >= 0; i--) {
    if (past.length - i <= 12) {
      for (const { result } of past[i]!.values()) {
        add(result.file, result.file.size)
        for (const edit of result.edits) {
          add(edit, 128 + edit.path.length * 2)
          const picture = 'input' in edit ? edit : edit.under?.picture
          if (picture) add(picture.input, picture.input.size)
          if ('template' in edit) {
            for (const t of edit.under?.templates ?? []) template(t)
            template(edit.template)
          }
        }
      }
      if (bytes <= limit) continue
    }
    past.splice(0, i + 1)
    break
  }
}
