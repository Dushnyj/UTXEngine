import type { Replacement } from './protocol.ts'

type Layout = { path: string; levels: readonly { width: number; height: number }[] }
export const maxWaveBytes = 128 * 1024 * 1024
const maxObjects = 1024

// Distinct texture payloads never overlap. Keep explicit child levels with
// their parent so the mip generator sees every override in the same build.
export function waves(layouts: readonly Layout[], edits: Replacement[]) {
  const textures = new Map(layouts.map(t => [t.path, t.levels]))
  const groups = new Map<string, { bytes: number; edits: Replacement[] }>()
  for (const edit of edits) {
    const mip = textures.get(edit.path)?.[edit.level]
    if (!mip) throw new Error('В пакете не найден уровень: ' + edit.path + ' · MIP ' + edit.level)
    let group = groups.get(edit.path)
    if (!group) {
      group = { bytes: 0, edits: [] }
      groups.set(edit.path, group)
    }
    group.bytes += mip.width * mip.height * 4
    group.edits.push(edit)
  }
  const parts: Replacement[][] = []
  let part: Replacement[] = [], bytes = 0, count = 0
  for (const group of groups.values()) {
    if (count && (bytes + group.bytes > maxWaveBytes || count >= maxObjects)) {
      parts.push(part)
      part = []; bytes = 0; count = 0
    }
    part.push(...group.edits)
    bytes += group.bytes
    count++
  }
  if (part.length) parts.push(part)
  return parts
}
