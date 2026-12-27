import {
  createUtx, inspectAuthoredUtx, rebuildUtx, textureFromPng, type TextureFormat, type TextureSource,
} from '../src/sdk/index.ts'
import { MAX_FILE_BYTES, UtxError } from '../src/utx/index.ts'
import { readFragment } from '../src/transfer/index.ts'
import { maxWaveBytes } from './transfer/waves.ts'

export interface Entry {
  path: string
  width: number
  height: number
  format: TextureFormat
  mips: number | 'full'
  source: { file: File } | { original: string }
}

export type Job = { kind: 'inspect'; file: File } | { kind: 'import'; files: File[] }
  | { kind: 'build'; filename: string; entries: Entry[]; base: File | null; originals: string[] }

export type Reply = { kind: 'list'; entries: Entry[] } | { kind: 'file'; file: File } | { kind: 'error'; message: string }

async function read(file: File, max: number) {
  if (file.size > max) throw new Error('Файл слишком большой: ' + file.name)
  return new Uint8Array(await file.arrayBuffer())
}

// This runs in an isolated instance of the embedded worker. Don't mutate the gallery's library.
export async function author(job: Job): Promise<Reply> {
  if (job.kind === 'inspect') {
    const bytes = await read(job.file, MAX_FILE_BYTES)
    try {
      const entries = inspectAuthoredUtx(job.file.name, bytes).map(({ path, format, width, height, levels }) =>
        ({ path, format, width, height, mips: levels.length, source: { original: path } }))
      return { kind: 'list', entries }
    } catch {
      throw new Error('Выберите самостоятельный пакет, созданный в UTX Engine. Для обычного игрового UTX используйте «Открыть UTX».')
    }
  }
  if (job.kind === 'import') {
    const entries: Entry[] = []
    for (const file of job.files) {
      try {
        const { width, height } = readFragment(await read(file, 160 * 1024 * 1024))
        if ((width & (width - 1)) || (height & (height - 1))) {
          throw new Error('Каждая сторона должна быть степенью двойки от 1 до 4096 пикселей.')
        }
        entries.push({ path: file.name.replace(/\.png$/i, ''), width, height, format: 'DXT1', mips: 1, source: { file } })
      } catch (e) {
        throw new Error(file.name + ': ' + (e instanceof Error ? e.message : 'Не удалось прочитать PNG.'))
      }
    }
    return { kind: 'list', entries }
  }
  const add: TextureSource[] = []
  const rename: { from: string; to: string }[] = []
  const remove = new Set(job.originals)
  // PNGs stay as files in the dialog, but the SDK needs all decoded inputs simultaneously.
  let budget = maxWaveBytes
  for (const { source, path, width, height, format, mips } of job.entries) {
    if ('original' in source) {
      remove.delete(source.original)
      if (source.original !== path) rename.push({ from: source.original, to: path })
      continue
    }
    budget -= width * height * 4 + (format === 'P8' ? 1024 : 0)
    if (budget < 0) throw new Error('Новые текстуры превышают 128 МиБ в памяти. Разделите импорт на несколько сборок.')
    try {
      const texture = textureFromPng(path, await read(source.file, 160 * 1024 * 1024), { format, mips })
      if (texture.image.width !== width || texture.image.height !== height) throw new Error('Файл изменился. Добавьте PNG заново.')
      add.push(texture)
    } catch (e) {
      throw new Error(source.file.name + ': ' + (e instanceof Error ? e.message : 'Не удалось преобразовать PNG.'))
    }
  }
  try {
    const result = job.base
      ? rebuildUtx(job.filename, await read(job.base, MAX_FILE_BYTES), { add, rename, remove: [...remove] })
      : createUtx(job.filename, add)
    return { kind: 'file', file: new File([result.bytes as Uint8Array<ArrayBuffer>], result.filename, { type: 'application/octet-stream' }) }
  } catch (e) {
    if (e instanceof UtxError) {
      if (e.code === 'bounds') throw new Error('Превышен размер пакета или количество объектов.')
      if (e.code === 'profile') throw new Error('Исходная структура изменилась. Выберите пакет заново.')
      if (e.code === 'edit') throw new Error('Проверьте пути текстур и форматы PNG: ' + e.message)
    }
    throw new Error('Не удалось собрать и проверить пакет. Исходные файлы не изменены.')
  }
}
