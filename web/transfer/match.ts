import type { Input, Texture } from '../workspace.ts'
import { matchImages } from '../../src/transfer/index.ts'

export interface Pair {
  input: Input; row?: Texture; level: number; issue?: string
}

export function assign(sources: Input[], target: Texture[], byPath: boolean, level: number, stripRoot: boolean): Pair[] {
  if (!sources.length) return []
  if (!byPath) {
    if (sources.length !== 1) return []
    return target.map(row => ({ input: sources[0]!, row, level,
      ...(!row.item.levels[level] && { issue: 'Нет уровня MIP ' + level }) }))
  }
  const names = sources.map(s => stripRoot ? s.path.replace(/^[^/]+\//, '') : s.path)
  try {
    return matchImages(names, target).map(({ target: row, level, problem }, i) => {
      const input = sources[i]!
      if (!row) return { input, level, issue: problem ?? 'Нет совпадения' }
      if (!row.item.levels[level]) return { input, level, issue: 'В текстуре нет MIP ' + level }
      return { input, row, level }
    })
  } catch (error) {
    return [{ input: sources[0]!, level: 0, issue: String(error) }]
  }
}
