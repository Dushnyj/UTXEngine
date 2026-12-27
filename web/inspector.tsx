import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Check, Copy, Download, Expand, FolderSearch, Maximize, Star, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useBounds } from './gallery.tsx'
import type { Images } from './images.ts'
import type { Channel } from './library.ts'
import type { Request } from './transfer/dialogs.tsx'
import { dimensions, number, type Texture } from './workspace.ts'

export function Modal({ children, close, title, large = false, transfer = false, actions }: {
  children: ReactNode; close: () => void; title: string; large?: boolean; transfer?: boolean
  actions?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={ref} aria-label={title} className={actions ? 'editor' : large ? 'large' : transfer ? 'transfer' : ''}
    onCancel={e => { e.preventDefault(); close() }} onClick={e => { if (e.target === e.currentTarget) close() }}>
    <article>
      <header className="dialog-head"><strong>{title}</strong>{actions}
        <button className="icon" title="Закрыть" aria-label="Закрыть" onClick={close}><X/></button></header>
      {children}
    </article>
  </dialog>
}

const channels = ['RGBA', 'RGB', 'R', 'G', 'B', 'A'] as const

export interface InspectProps {
  transfer?: (action: Request) => void
  row: Texture; revision: number; images: Images; starred: boolean; toggle: () => void
  expand?: () => void; next?: (d: number) => void; locate?: (row: Texture) => void; index: number; count: number
}

export function Inspector(p: InspectProps) {
  const { images, row, revision } = p
  const [frame, bounds] = useBounds<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [level, setLevel] = useState(0)
  const [channel, setChannel] = useState<Channel>('RGBA')
  const [zoom, setZoom] = useState(0)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [copy, setCopy] = useState('')
  const mip = row.item.levels[level]!
  const fit = Math.min((bounds.width - 12) / mip.width, (bounds.height - 12) / mip.height)
  const scale = zoom || (fit >= 1 ? Math.floor(fit) : Math.max(0.001, fit))
  const large = !!p.next
  function adjust(direction: number) {
    setZoom(Math.min(64, Math.max(1 / 64, direction > 0 ? scale * 2 : scale / 2)))
  }
  useLayoutEffect(() => {
    const el = canvas.current!
    el.dataset.state = 'loading'
    setReady(false)
    setError('')
    return images.load(row, { level, channel }, revision, (img, msg) => {
      if (!img) {
        setError(msg || 'Ошибка чтения')
        el.dataset.state = 'error'
        return
      }
      el.width = img.width
      el.height = img.height
      el.getContext('2d')!.drawImage(img, 0, 0)
      el.dataset.state = 'ready'
      setReady(true)
    })
  }, [row, level, images, channel, revision])

  useLayoutEffect(() => {
    const el = frame.current!
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2
  }, [frame, scale, level])

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(row.path)
      setCopy('Скопировано')
    } catch { setCopy('Выделите путь мышью') }
    window.setTimeout(() => setCopy(''), 1500)
  }

  function download() {
    canvas.current!.toBlob(blob => {
      if (!blob) return
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = row.path.replace(/[^\p{L}\d._-]/gu, '_') + (level ? '.mip' + level : '') +
        (channel !== 'RGBA' ? '.' + channel : '') + '.png'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
    })
  }
  return <div className={'inspect' + (large ? ' expanded' : '')} data-testid={large ? 'quick' : 'inspector'}>
    {!large && <div className="head"><strong>Просмотр</strong><span className="grow"/>
      {p.locate && <button className="icon" title="Показать в пакете" onClick={() => p.locate?.(row)}><FolderSearch/></button>}
      <button className={'icon' + (p.starred ? ' starred' : '')} aria-pressed={p.starred}
        title={p.starred ? 'Убрать из избранного' : 'В избранное'} onClick={p.toggle}><Star/></button>
      <button className="icon" title="Развернуть (Пробел)" onClick={p.expand}><Expand/></button>
    </div>}
    <div className="frame" ref={frame} onDoubleClick={p.expand}
      onPointerDown={e => { if (e.pointerType === 'mouse') e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.scrollBy(-e.movementX, -e.movementY)
        }
      }}>
      <canvas ref={canvas} data-package={row.file} data-path={row.path} data-level={level} data-channel={channel} aria-label={row.path}
        style={{ width: Math.max(1, mip.width * scale), height: Math.max(1, mip.height * scale),
          imageRendering: scale > 1 ? 'pixelated' : 'auto' }}/>
      {error && <span className="warning">{error}</span>}
    </div>
    <div className="adjust">
      <button className="icon" title="Вписать" aria-pressed={zoom === 0} onClick={() => setZoom(0)}><Maximize/></button>
      <button title="Исходный размер" onClick={() => setZoom(1)} aria-pressed={zoom === 1}>1:1</button>
      <button className="icon" title="Уменьшить" onClick={() => adjust(-1)}><ZoomOut/></button>
      <span>{bounds.width ? Math.round(scale * 100) + '%' : '…'}</span>
      <button className="icon" title="Увеличить" onClick={() => adjust(1)}><ZoomIn/></button>
    </div>
    <div className="channels">{channels.map(c =>
      <button key={c} aria-pressed={channel === c} title={c === 'A' ? 'Альфа-канал' : c}
        onClick={() => setChannel(c)}>{c}</button>)}</div>
    {large ? <div className="pager">
      <button className="icon" title="Назад" disabled={!p.index} onClick={() => p.next!(-1)}><ArrowLeft/></button>
      <span>{number.format(p.index + 1)} / {number.format(p.count)}</span>
      <button className="icon" title="Далее" disabled={p.index + 1 === p.count} onClick={() => p.next!(1)}><ArrowRight/></button>
      <span>{dimensions(mip)} · {row.format}</span>
    </div> : <div className="properties">
      <div className="object-name"><strong>{row.name}</strong>
        <button className="icon" title="Копировать путь" onClick={copyPath}>{copy ? <Check/> : <Copy/>}</button></div>
      <div className="object-path">{copy || row.path}</div>
      <dl>
        <dt>Пакет</dt><dd title={row.file}>{row.file.split('/').pop()}</dd>
        <dt>Размер</dt><dd>{dimensions(mip)}</dd>
        <dt>Формат</dt><dd>{row.format}</dd>
        <dt>Данные</dt><dd>{number.format(mip.length)} Б</dd>
        {row.item.palette && <><dt>Палитра</dt><dd>{'external' in row.item.palette
          ? row.item.palette.external.packageName + '.utx' : 'Локальная'}</dd></>}
      </dl>
    </div>}
    <div className="mip">
      <label>MIP
        <select value={level} onChange={e => { setLevel(Number(e.target.value)); setZoom(0) }} disabled={row.mips === 1}>
          {row.item.levels.map((m, n) => <option key={n} value={n}>{n} · {dimensions(m)}</option>)}
        </select>
      </label>
      {p.transfer && <button className="outline edit-one" onClick={() => p.transfer?.({ kind: 'editor', target: row, level })}>
        Редактировать
      </button>}
      {p.transfer && <div className="object-actions">
        <button onClick={() => p.transfer?.({ kind: 'replace', target: row, level })}>Заменить</button>
        <button onClick={() => p.transfer?.({ kind: 'export', target: row, level })}>Экспорт PNG</button>
      </div>}
      <button className="outline" onClick={download} disabled={!ready} title="Скачать видимый канал текущего MIP в PNG (8 бит на канал)">
        <Download/>{large ? 'PNG' : 'Скачать превью PNG'}</button>
    </div>
  </div>
}
