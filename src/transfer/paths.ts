import { strToU8 } from 'fflate'

export interface Target {
  id: string
  file: string
  path: string
}

export type Match<T> = { name: string; level: number; target?: T; problem?: string }

const device = /^(?:aux|con|prn|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i
const unsafe = /[\x00-\x1f<>:"/\\|?*\x7f\u202a-\u202e\u2066-\u2069]/
const duplicate = /\.utx \(\d+\)$/i
const key = (s: string) => s.normalize('NFC').toLowerCase()
const ambiguous = 'Неоднозначное имя. Укажите полный путь с пакетом и группой.'

function check(part: string) {
  // ZIP exports must unpack as regular files on Windows and UTF-8 filesystems.
  if (!part || part.length > 255 || /[ .]$/.test(part) || device.test(part) ||
      unsafe.test(part) || /[\ud800-\udfff]/u.test(part) || (part.length > 85 && strToU8(part).length > 255)) {
    throw new Error('Недопустимое имя файла или каталога: ' + part)
  }
}

function relative(value: string) {
  if (value.length > 4096) throw new Error('Слишком длинный относительный путь.')
  const parts = value.replaceAll('\\', '/').split('/')
  for (const part of parts) check(part)
  return parts
}

/** Do not remove Workspace disambiguation suffixes: the original basename is mandatory. */
export function packagePath(file: string): string {
  const parts = relative(file)
  const name = parts.at(-1)!
  if (duplicate.test(name)) throw new Error('Повторное имя пакета. Откройте пакеты с различными путями.')
  if (!/^[\w-]+\.utx$/i.test(name)) throw new Error('Требуется исходное имя .utx без переименования.')
  return parts.join('/')
}

// Object names are data, not paths. Escaping (rather than trimming/replacing)
// keeps literal slashes, trailing spaces and '~' distinct on round trip.
function component(name: string) {
  if (!name) throw new Error('Пустой компонент имени текстуры.')
  let result = ''
  for (let i = 0; i < name.length; i++) {
    const ch = name[i]!
    result += unsafe.test(ch) || ch === '~' || (i === 0 && device.test(name)) ||
      (ch === ' ' && i === name.length - 1) ? '~' + name.charCodeAt(i).toString(16).padStart(4, '0') : ch
  }
  check(result)
  return result
}

export function imagePath(row: Target, level = 0): string {
  if (!Number.isSafeInteger(level) || level < 0) throw new Error('Недопустимый MIP-уровень.')
  const parts = row.path.split('.').map(component)
  const name = parts.pop()! + (level ? '.mip' + level : '') + '.png'
  check(name)
  return [packagePath(row.file), ...parts, name].join('/')
}

// null is a known collision, not a miss. Never resolve a collision by insertion order.
type Index<T> = Map<string, T | null>
function record<T>(map: Index<T>, alias: string, value: T | null) {
  if (!map.has(alias)) map.set(alias, value)
  else if (map.get(alias) !== value) map.set(alias, null)
}

function makeIndex<T extends Target>(targets: readonly T[]) {
  const short: Index<T> = new Map()
  const byFile: Index<string> = new Map()
  const objects: Index<T> = new Map()
  const packages = new Map<string, string>()
  for (const row of targets) {
    // A duplicate display name is still a potential *conflict*, never a candidate.
    const extra = duplicate.test(row.file)
    let file = packages.get(row.file)
    if (!file) {
      file = key(packagePath(extra ? row.file.replace(/ \(\d+\)$/, '') : row.file))
      packages.set(row.file, file)
      const folders = file.slice(0, -4).split('/')
      for (let i = 0; i < folders.length; i++) record(byFile, folders.slice(i).join('/'), extra ? null : file)
    }
    const name = key(row.path.split('.').map(component).join('.'))
    const leaf = name.slice(name.lastIndexOf('.') + 1)
    const value = extra ? null : row
    record(short, name, value)
    record(short, leaf, value)
    record(objects, file + '/' + name, value)
  }

  function scoped(parts: string[], at: number) {
    // Prefer the longest matching package directory suffix, not an arbitrary basename.
    let suffix = parts[at]!.replace(/\.utx$/, '')
    let file = byFile.get(suffix)
    if (file === undefined) return
    for (let i = at - 1; i >= 0 && file === null; i--) {
      suffix = parts[i]! + '/' + suffix
      if (byFile.has(suffix)) file = byFile.get(suffix)
    }
    if (file === null) return null
    return objects.get(file + '/' + parts.slice(at + 1).join('.'))
  }

  function lookup(parts: string[]) {
    // An explicit UTX folder fixes the scope, even when its name is unknown.
    const explicit = parts.findLastIndex((part, i) => i < parts.length - 1 && part.endsWith('.utx'))
    if (explicit >= 0) return scoped(parts, explicit)
    // A package stem may also be a group. Do not retry a later group as a
    // package after failing to match inside the first recognized package.
    const object = parts.join('.')
    const unqualified = short.get(object)
    const tokens = object.split('.')
    const index = tokens.findIndex((part, i) => i < tokens.length - 1 && byFile.has(part))
    if (index < 0) return unqualified
    const qualified = scoped(tokens, index)
    if (qualified === undefined) return unqualified
    if (unqualified !== undefined && unqualified !== qualified) return null
    return qualified
  }
  return lookup
}

function find<T extends Target>(name: string, lookup: (parts: string[]) => T | null | undefined): Match<T> {
  const parts = relative(key(name))
  const file = parts.pop()!
  const ext = /\.(?:png|bmp|jpe?g|webp)$/.exec(file)
  if (!ext) return { name, level: 0, problem: 'Неизвестный формат изображения.' }
  let stem = file.slice(0, ext.index)
  const mip = /\.mip(\d+)$/.exec(stem)
  const level = mip ? Number(mip[1]) : 0
  if (mip) stem = stem.slice(0, mip.index)
  if (!Number.isSafeInteger(level) || !stem || /^\./.test(stem) || /\.\.|[. ]$/.test(stem)) {
    return { name, level: 0, problem: 'Некорректное имя или MIP-уровень.' }
  }
  const dot = stem.indexOf('.utx.')
  if (dot >= 0 && !parts.some(p => p.endsWith('.utx'))) {
    parts.push(stem.slice(0, dot + 4))
    stem = stem.slice(dot + 5)
  }
  // A flattened object 'Group.mip2' is also valid syntax for level 2 of
  // 'Group'. A structured export always places the literal group in its own folder.
  if (mip && !parts.some(p => p.endsWith('.utx')) && lookup([...parts, stem + mip[0]]) !== undefined) {
    return { name, level, problem: ambiguous }
  }
  const target = lookup([...parts, stem])
  if (!target) return { name, level, problem: target === null ? ambiguous : 'Текстура не найдена.' }
  return { name, level, target }
}

/** Match once per batch. Duplicate inputs invalidate the entire collision set, not just later files. */
export function matchImages<T extends Target>(names: readonly string[], targets: readonly T[]): Match<T>[] {
  const lookup = makeIndex(targets)
  const results: Match<T>[] = []
  const claimed = new Map<string, Match<T>>()
  for (const name of names) {
    let entry: Match<T>
    try { entry = find(name, lookup) }
    catch (e) { entry = { name, level: 0, problem: e instanceof Error ? e.message : 'Некорректный путь.' } }
    results.push(entry)
    if (!entry.target) continue
    const key = entry.level + ':' + entry.target.id
    const previous = claimed.get(key)
    if (!previous) claimed.set(key, entry)
    else {
      delete entry.target
      delete previous.target
      previous.problem = entry.problem = 'Конфликт: несколько изображений для одной текстуры и MIP-уровня.'
    }
  }
  return results
}
