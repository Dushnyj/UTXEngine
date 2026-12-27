import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FileImage, FolderOpen, Trash2 } from 'lucide-react'
import type { TextureFormat } from '../src/sdk/index.ts'
import { objectParts } from '../src/utx/author-layout.ts'
import type { Entry, Job, Reply } from './author.ts'
import { Modal } from './inspector.tsx'
import { WindowList } from './transfer/shared.tsx'
import { download } from './transfer/output.ts'
import { describe, dimensions, number } from './workspace.ts'

declare const WORKER_CODE: string
const formats: TextureFormat[] = ['DXT1', 'DXT3', 'DXT5', 'RGBA8', 'G16', 'P8']
const help: Record<TextureFormat, string> = {
  DXT1: 'Для непрозрачных иконок или резкой границы прозрачности.',
  DXT3: 'Для резких переходов с несколькими уровнями прозрачности.',
  DXT5: 'Для плавной прозрачности и мягких краёв.',
  RGBA8: 'Без сжатия, с полным альфа-каналом.',
  G16: 'Для непрозрачных серых изображений, в том числе 16-битных.',
  P8: 'Для индексированных PNG. Сохраняет палитру исходника.',
}

function issue(rows: Entry[]) {
  const paths = new Set(rows.map(row => row.path.toLowerCase()))
  if (paths.size !== rows.length) return 'Пути текстур не должны повторяться, даже в разном регистре.'
  for (const [i, row] of rows.entries()) {
    let parts: string[]
    try { parts = objectParts(row.path) }
    catch { return `Строка ${i + 1}: используйте A–Z, a–z, 0–9 и _ (до 63 знаков в имени). Запрещены None и префикс __utx_.` }
    if (parts.slice(0, -1).some((_, j) => paths.has(parts.slice(0, j + 1).join('.').toLowerCase()))) {
      return 'Имя текстуры совпадает с путём группы: ' + row.path
    }
  }
  return ''
}

function Thumb({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    ref.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img ref={ref} alt="" title={file.name}/>
}

export function Author({ close, open }: { close: () => void; open: (file: File) => void }) {
  const [name, setName] = useState('MyPackage')
  const [base, setBase] = useState<{ file: File; originals: string[] } | null>(null)
  const [rows, setRows] = useState<Entry[]>([])
  const [format, setFormat] = useState<TextureFormat>('DXT1')
  const [mips, setMips] = useState<1 | 'full'>(1)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [gallery, setGallery] = useState(true)
  const png = useRef<HTMLInputElement>(null)
  const utx = useRef<HTMLInputElement>(null)
  const worker = useRef<Worker | null>(null)
  useEffect(() => () => worker.current?.terminate(), [])
  const filename = name + '.utx'
  const invalid = useMemo(() => issue(rows), [rows])
  const warning = !/^[\w-]{1,251}$/.test(name) ? 'Имя пакета: латиница, цифры, дефис или подчёркивание, без расширения.' : invalid
  function cancel() {
    worker.current?.terminate()
    worker.current = null
    setBusy('')
  }
  function run(job: Job) {
    if (worker.current) return
    const url = URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' }))
    setError('')
    try {
      const current = new Worker(url)
      worker.current = current
      setBusy(job.kind === 'build' ? 'Сборка и проверка UTX…' : 'Проверка файлов…')
      current.onerror = current.onmessageerror = () => {
        if (worker.current !== current) return
        cancel()
        setError('Не удалось обработать файлы. Попробуйте меньшую партию.')
      }
      current.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (worker.current !== current) return
        cancel()
        if (data.kind === 'error') { setError(data.message); return }
        if (data.kind === 'file') {
          download(data.file.name, data.file)
          if (gallery) open(data.file)
          close()
        } else if (job.kind === 'inspect') {
          setBase({ file: job.file, originals: data.entries.map(r => r.path) })
          setName(job.file.name.replace(/\.utx$/i, '').slice(0, 246) + '_copy')
          setRows([...data.entries, ...rows])
        } else {
          setRows([...rows, ...data.entries.map(r => ({ ...r, format, mips }))])
        }
      }
      current.postMessage({ kind: 'author', job })
    } catch (e) { cancel(); setError(describe(e)) }
    finally { URL.revokeObjectURL(url) }
  }
  function importImages(files: File[]) {
    if (!files.length || busy) return
    if (files.some(f => !/\.png$/i.test(f.name))) { setError('Добавляйте изображения в формате PNG.'); return }
    run({ kind: 'import', files })
  }
  function update(i: number, patch: Partial<Entry>) {
    setError('')
    setRows(rows.map((row, j) => j === i ? { ...row, ...patch } : row))
  }
  function batch(patch: Partial<Entry>) {
    setError('')
    setRows(rows.map(row => 'file' in row.source ? { ...row, ...patch } : row))
  }
  const options = formats.map(f => <option key={f} value={f}>{f}</option>)
  const levels = <><option value="1">Один</option><option value="full">Все</option></>
  return <Modal title="Создать UTX" transfer close={busy ? cancel : close}>
    <div inert={!!busy} className="transfer-body author-body"
      onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); importImages(Array.from(e.dataTransfer.files)) }}>
      <input hidden ref={png} id="author-png" type="file" accept=".png" multiple onChange={e => {
        importImages(Array.from(e.currentTarget.files ?? []))
        e.currentTarget.value = ''
      }}/>
      <input hidden ref={utx} id="author-utx" type="file" accept=".utx" onChange={e => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) run({ kind: 'inspect', file })
      }}/>
      <div className="author-file">
        <label>Имя пакета<span><input aria-label="Имя пакета" value={name} maxLength={255} spellCheck={false}
          onChange={e => { setName(e.target.value.replace(/\.utx$/i, '')); setError('') }}/>.utx</span></label>
        {!base && <button className="outline" onClick={() => utx.current?.click()}><FolderOpen/>Пересобрать UTX</button>}
      </div>
      {base ? <small>Копия <strong>{base.file.name}</strong> · Существующие текстуры можно переименовать или удалить.
        Переименование не обновит ссылки в других файлах.</small> :
        <small>Создайте новый пакет из PNG или выберите UTX, созданный в UTX Engine. Исходные файлы не изменятся.</small>}
      <div className="form-line">
        <button className="outline" onClick={() => png.current?.click()}><FileImage/>Добавить PNG</button>
        <span className="grow"/>
        <label>Формат текстур<select aria-label="Формат текстур" value={format} onChange={e => {
          const value = e.target.value as TextureFormat
          setFormat(value); batch({ format: value })
        }}>{options}</select></label>
        <label>MIP<select aria-label="MIP всех PNG" value={mips} onChange={e => {
          const value = e.target.value === 'full' ? 'full' : 1
          setMips(value); batch({ mips: value })
        }}>{levels}</select></label>
      </div>
      {!rows.length ? <div className="picture-choice blank">
        <strong>Перетащите PNG сюда</strong>
        <small>Размеры: 16, 32, 64, 128 или другая степень двойки до 4096 пикселей по каждой стороне.</small>
      </div> : <div className="author-table">
        <div className="author-row author-label"><span>Источник</span><span>Путь текстуры</span><span>Формат</span><span>MIP</span></div>
        <WindowList list={rows.map((entry, i) => ({ entry, i }))} height={64} visible={6}>
          {({ entry, i }) => {
            const { source, path, format, mips } = entry
            const label = 'file' in source ? source.file.name : source.original
            return <div className="author-row" key={i}>
              <div title={label}>{'file' in source && <Thumb file={source.file}/>}
                <span>{label}<small>{dimensions(entry)}</small></span></div>
              <input aria-label={'Путь текстуры ' + (i + 1)} value={path} placeholder="Skills.Buffs.Haste" spellCheck={false}
                onChange={e => update(i, { path: e.target.value })}/>
              {'file' in source ? <>
                <select aria-label={'Формат ' + (i + 1)} value={format} title={help[format]}
                  onChange={e => update(i, { format: e.target.value as TextureFormat })}>{options}</select>
                <select aria-label={'MIP ' + (i + 1)} value={mips} onChange={e => update(i, {
                  mips: e.target.value === 'full' ? 'full' : 1,
                })}>{levels}</select>
              </> : <><span>{format}</span><span>{mips}</span></>}
              <button className="icon" title="Удалить из пакета" aria-label={'Удалить ' + path} onClick={() => {
                setRows(rows.filter(r => r !== entry)); setError('')
              }}><Trash2/></button>
            </div>
          }}
        </WindowList>
      </div>}
      <small>Группы разделяйте точкой: <code>Skills.Buffs.Haste</code>. {format} · {help[format]}</small>
      <label><input type="checkbox" checked={gallery} onChange={e => setGallery(e.target.checked)}/>Открыть копию в галерее после скачивания</label>
    </div>
    {busy ? <div className="transfer-progress" role="status">{busy}<button className="outline" onClick={cancel}>Остановить</button></div>
      : <>
        {(error || warning) && <div className="transfer-error" role="alert">{error || warning}</div>}
        <div className="transfer-actions author-actions">
          <small>Текстур: {number.format(rows.length)}</small>
          <button className="outline" onClick={close}>Отмена</button>
          <button className="primary" disabled={!rows.length || !!warning}
            onClick={() => run({ kind: 'build', filename, entries: rows, base: base?.file ?? null, originals: base?.originals ?? [] })}>
            <Download/>Скачать UTX</button>
        </div>
      </>}
  </Modal>
}
