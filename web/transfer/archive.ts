import { unzipSync } from 'fflate'

const limit = 512 * 1024 * 1024
export const pictureName = (name: string) => /\.(png|jpe?g|bmp|webp)$/i.test(name)
export class ArchiveError extends Error {}

/** Keep paths as virtual identifiers, not OS destinations. Reject collisions in
 * the central directory before unzipSync can collapse them to one property. */
export async function archiveImages(file: File) {
  if (file.size > limit) throw new ArchiveError('ZIP превышает 512 МиБ. Выберите папку.')
  let total = 0
  const files = new Map<string, number>()
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const entries = unzipSync(bytes, {
      filter({ name, originalSize, size, compression }) {
        if (!pictureName(name)) return false
        const key = name.normalize('NFC').toLowerCase()
        if (key.length > 4096 || /[:\\\0]/.test(key) || key.split('/').some(s => !s || s === '.' || s === '..')) {
          throw new ArchiveError('Недопустимый путь внутри ZIP: ' + name)
        }
        if (files.has(key)) throw new ArchiveError('Конфликт имён в ZIP: ' + name)
        if (!Number.isSafeInteger(originalSize) || originalSize < 1 || originalSize > 160 * 1024 * 1024 ||
            (total += originalSize) > limit || files.size >= 65534) {
          throw new ArchiveError('Недопустимый размер или слишком много изображений в ZIP. Выберите папку.')
        }
        if (compression === 0 && size !== originalSize) throw new ArchiveError('Ошибка размера записи ZIP.')
        files.set(key, originalSize)
        return true
      },
    })
    if (!files.size) throw new ArchiveError('В ZIP нет PNG, JPEG, BMP или WebP.')
    if (files.size !== Object.keys(entries).length) throw new ArchiveError('Неполный ZIP.')
    return Object.entries(entries).map(([path, data]) => {
      if (files.get(path.normalize('NFC').toLowerCase()) !== data.length) throw new ArchiveError('Неполная запись в ZIP: ' + path)
      return { path, file: new File([new Uint8Array(data)], path.split('/').pop()!) }
    })
  } catch (e) {
    if (e instanceof ArchiveError) throw e
    throw new ArchiveError('Не удалось прочитать ZIP. Используйте обычный ZIP без пароля или папку с изображениями.')
  }
}
