import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { AlertTriangle, ImageOff, Star } from 'lucide-react'
import type { Images } from './images.ts'
import { dimensions, type Texture } from './workspace.ts'

export type Layout = 'tiles' | 'small' | 'details' | 'list'
export type Choice = { index: number; anchor: number; ids: Set<string> }
export const single = (row: Texture | undefined, index = 0): Choice =>
  ({ index, anchor: index, ids: new Set(row ? [row.id] : []) })

// Geometry belongs to the saved scope, not the last rendered package. Resizing
// another scope must not turn a saved position into a different texture.
export type ScrollState = { top: number; grid?: { cols: number; h: number; height: number } }

export interface View {
  images: Images
  revision: number
  rows: Texture[]
  choice: Choice
  select: (next: Choice) => void
  layout: Layout
  size: number
  packPath: string
  saved: Set<string>
  modified: Set<string>
  star: (rows: Texture[]) => void
  expand: () => void
  following: boolean
  reset: () => void
  scroll: ScrollState
  onSize: (size: number) => void
}

export function useBounds<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, set] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = ref.current!
    function read() {
      const width = node.clientWidth, height = node.clientHeight
      set(old => old.width === width && old.height === height ? old : { width, height })
    }
    const observer = new ResizeObserver(read)
    observer.observe(node)
    read()
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

const isSaved = (row: Texture, saved: Set<string>) => saved.has(row.file + '\0' + row.path)
function Thumbnail({ images, row, size, revision }: {
  images: Images; row: Texture; size: number; revision: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const el = ref.current!
    el.dataset.state = 'loading'
    setError('')
    return images.load(row, { size }, revision, (image, message) => {
      if (!image) {
        setError(message || 'Ошибка чтения')
        el.dataset.state = 'error'
        return
      }
      el.width = image.width
      el.height = image.height
      el.getContext('2d')!.drawImage(image, 0, 0)
      el.dataset.state = 'ready'
    })
  }, [images, row, size, revision])
  const scale = size / Math.max(row.width, row.height)
  return <span className="thumb" style={{ width: size, height: size }} title={error || undefined}>
    <canvas ref={ref} aria-hidden="true" style={{
      width: Math.max(1, Math.round(row.width * scale)), height: Math.max(1, Math.round(row.height * scale)),
      imageRendering: scale > 1 ? 'pixelated' : 'auto',
    }}/>
    {error && <AlertTriangle className="warning" size={18}/>}
  </span>
}

export function Gallery(p: View) {
  const { rows, choice, layout, size, scroll } = p
  const [viewport, bounds] = useBounds<HTMLDivElement>()
  const [top, setTop] = useState(scroll.top)
  const list = layout === 'list'
  const compact = layout === 'small'
  const width = Math.max(1, bounds.width - (list ? 0 : 20))
  const side = list ? 30 : Math.min(size, width)
  const cols = list ? 1 : Math.max(1, Math.floor(width / (compact ? side + 5 : Math.max(side + 16, 86))))
  const h = list ? 40 : compact ? side + 5 : side + (layout === 'details' ? 56 : 36)
  const count = Math.ceil(rows.length / cols)
  const first = Math.max(0, Math.floor(top / h) - 1) * cols
  const last = Math.min(rows.length, Math.ceil((top + bounds.height) / h + 1) * cols)
  useLayoutEffect(() => {
    if (!bounds.width) return
    const node = viewport.current!
    const prev = scroll.grid
    let pos = scroll.top
    if (!prev && !pos && choice.index > 0) {
      pos = Math.max(0, Math.floor(choice.index / cols) * h - (bounds.height - h) / 2)
    } else if (prev && (cols !== prev.cols || h !== prev.h || bounds.height !== prev.height)) {
      const selectedY = Math.floor(choice.index / prev.cols) * prev.h
      if (selectedY >= pos && selectedY < pos + prev.height) {
        const offset = (selectedY - pos) / Math.max(1, prev.height - prev.h)
        pos = Math.floor(choice.index / cols) * h - Math.min(1, offset) * (bounds.height - h)
      } else {
        const anchor = Math.floor(pos / prev.h) * prev.cols
        pos = Math.floor(anchor / cols) * h + (pos % prev.h) * h / prev.h
      }
    }
    node.scrollTop = pos
    scroll.top = node.scrollTop
    scroll.grid = { cols, h, height: bounds.height }
    setTop(scroll.top)
  }, [scroll, cols, h, bounds.width, bounds.height, viewport])

  // The dialog can navigate much further than the mounted overscan rows.
  useLayoutEffect(() => {
    if (!p.following || !bounds.height) return
    const node = viewport.current!
    const y = Math.floor(choice.index / cols) * h
    if (y < node.scrollTop) node.scrollTop = y
    else if (y + h + 16 > node.scrollTop + bounds.height) node.scrollTop = y + h + 16 - bounds.height
  }, [p.following, choice.index, bounds.height, cols, h, viewport])

  useLayoutEffect(() => {
    const node = viewport.current!
    function resize(e: WheelEvent) {
      if (e.ctrlKey && !list) {
        e.preventDefault()
        p.onSize(size + (e.deltaY > 0 ? -16 : 16))
      }
    }
    node.addEventListener('wheel', resize, { passive: false })
    return () => node.removeEventListener('wheel', resize)
  }, [viewport, p.onSize, size, list])

  function pick(index: number, e: MouseEvent | KeyboardEvent) {
    const row = rows[index]
    if (!row) return
    if (e.shiftKey) {
      const from = Math.min(choice.anchor, index), to = Math.max(choice.anchor, index)
      const ids = new Set(rows.slice(from, to + 1).map(t => t.id))
      p.select({ index, ids, anchor: choice.anchor })
    } else if (e.ctrlKey || e.metaKey) {
      const ids = new Set(choice.ids)
      if (!ids.delete(row.id)) ids.add(row.id)
      p.select({ index, ids, anchor: index })
    } else p.select(single(row, index))
  }

  function key(e: KeyboardEvent) {
    if (!rows.length) return
    const i = choice.index
    const page = Math.max(1, Math.floor(bounds.height / h)) * cols
    const moves: Record<string, number> = {
      ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols,
      Home: 0, End: rows.length - 1, PageUp: i - page, PageDown: i + page,
    }
    if (e.key === 'Enter' || e.key === ' ') p.expand()
    else if (e.key === 'Escape') p.select({ ...choice, ids: new Set() })
    else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA') p.select({ ...choice, ids: new Set(rows.map(r => r.id)) })
    else if (Object.hasOwn(moves, e.key)) {
      const j = Math.min(rows.length - 1, Math.max(0, moves[e.key]!))
      pick(j, e)
      const node = viewport.current!
      const start = Math.floor(j / cols) * h
      if (start < top) node.scrollTop = start
      else if (start + h + 16 > top + bounds.height) node.scrollTop = start + h + 16 - bounds.height
    } else return
    e.preventDefault()
  }
  return <div className={'gallery-wrap ' + layout}>
    {list && <div className="list-heading"><span>Текстура</span><span>Группа</span><span>Размер</span><span>Формат</span><span>MIP</span></div>}
    <div className="gallery" ref={viewport} tabIndex={0} role="listbox" aria-label="Текстуры"
      data-testid="gallery" data-total={rows.length} data-package={p.packPath}
      aria-multiselectable="true" aria-activedescendant={choice.index >= first && choice.index < last ? 'tex-' + choice.index : undefined}
      onKeyDown={key} onScroll={e => { scroll.top = e.currentTarget.scrollTop; setTop(scroll.top) }}>
      {!rows.length ? <div className="empty"><ImageOff/><strong>Ничего не найдено</strong>
        <button className="link" onClick={p.reset}>Сбросить фильтры</button></div> :
        <div className="scroll-area" style={{ height: count * h + (list ? 0 : 16) }}>
          {rows.slice(first, last).map((row, k) => {
            const i = k + first
            const starred = isSaved(row, p.saved)
            return <div key={row.id} id={'tex-' + i} role="option" data-texture={row.id} data-changed={p.modified.has(row.id) || undefined} aria-selected={choice.ids.has(row.id)}
              aria-setsize={rows.length} aria-posinset={i + 1} aria-label={row.path}
              title={row.file + '\n' + row.path + '\n' + dimensions(row) + ' · ' + row.format}
              className={'cell' + (i === choice.index ? ' lead' : '')}
              style={{ left: (i % cols * 100 / cols) + '%', width: (100 / cols) + '%',
                top: Math.floor(i / cols) * h + (list ? 0 : 8), height: h }}
              onClick={e => { viewport.current!.focus({ preventScroll: true }); pick(i, e) }}
              onDoubleClick={() => p.expand()}>
              <Thumbnail images={p.images} row={row} size={side} revision={p.revision}/>
              {!compact && <span className="texname">{row.name}</span>}
              {layout === 'details' && <small>{dimensions(row)} · {row.format}</small>}
              {list && <><span>{row.group || '—'}</span><span>{dimensions(row)}</span><span>{row.format}</span><span>{row.mips}</span></>}
              {!compact && <span className={'tile-star' + (starred ? ' starred' : '')}
                onDoubleClick={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); p.star([row]) }}
                title={starred ? 'Убрать из избранного' : 'В избранное'}><Star size={14}/></span>}
            </div>
          })}
        </div>}
    </div>
  </div>
}
