export interface Row {
  id: string
  file: string
  path: string
  name: string
  group: string
  format: string
  width: number
  height: number
  mips: number
  bytes: number
}

export type SortKey = 'original' | 'name' | 'file' | 'format' | 'area' | 'mips' | 'bytes'

type Predicate = (row: Row) => boolean

// Only '*' is special. Advance past each matched literal, without building a user-controlled regex.
function matcher(pattern: string) {
  if (!pattern.includes('*')) return (value: string) => value.toLowerCase().includes(pattern)
  const parts = pattern.split('*')
  const first = parts.shift()!
  const last = parts.pop()!
  const middle = parts.filter(Boolean)
  return (value: string) => {
    const text = value.toLowerCase()
    if (!text.startsWith(first) || !text.endsWith(last)) return false
    let start = first.length
    for (const part of middle) {
      const found = text.indexOf(part, start)
      if (found < 0) return false
      start = found + part.length
    }
    return start + last.length <= text.length
  }
}

function numberFilter(key: 'width' | 'height' | 'mips', value: string): Predicate {
  const match = /^(>=|<=|>|<|=)?(\d+)$/.exec(value)
  if (!match) return () => false
  const n = Number(match[2])
  if (!Number.isSafeInteger(n)) return () => false
  switch (match[1]) {
    case '>=': return row => row[key] >= n
    case '<=': return row => row[key] <= n
    case '>': return row => row[key] > n
    case '<': return row => row[key] < n
    default: return row => row[key] === n
  }
}

function condition(token: string): Predicate {
  const colon = token.indexOf(':')
  const field = colon < 0 ? '' : token.slice(0, colon)
  const value = token.slice(colon + 1)
  switch (field) {
    case 'format': return row => row.format.toLowerCase() === value
    case 'group': {
      const prefix = value + '.'
      return row => {
        const group = row.group.toLowerCase()
        return group === value || group.startsWith(prefix)
      }
    }
    case 'size': {
      const dimensions = /^(\d+)[x×](\d+)$/.exec(value)
      if (!dimensions) return () => false
      const width = Number(dimensions[1]), height = Number(dimensions[2])
      return row => row.width === width && row.height === height
    }
    case 'width': case 'height': case 'mips': return numberFilter(field, value)
    case 'file': {
      const matches = matcher(value)
      return row => matches(row.file)
    }
    default: {
      const matches = matcher(token)
      return row => matches(row.path) || matches(row.file) || matches(row.name)
    }
  }
}

const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'accent' })

export function query<T extends Row>(rows: readonly T[], text: string, sort: SortKey, descending: boolean): T[] {
  const filters = text.toLowerCase().split(/\s+/).filter(Boolean).map(condition)
  const results = filters.length ? rows.filter(row => filters.every(match => match(row))) : [...rows]
  if (sort === 'original') return results
  const direction = descending ? -1 : 1
  return results.sort((a, b) => {
    switch (sort) {
      case 'name': case 'file': case 'format': return direction * collator.compare(a[sort], b[sort])
      case 'area': return direction * (a.width * a.height - b.width * b.height)
      case 'mips': case 'bytes': return direction * (a[sort] - b[sort])
    }
  })
}
