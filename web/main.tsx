import { useState, useLayoutEffect, useSyncExternalStore, useRef, useMemo, useCallback, useEffect, type PointerEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AlertCircle, ArrowDownWideNarrow, ArrowUpWideNarrow, Check, ChevronRight, CircleHelp, FilePlus2,
  FolderClock, FolderOpen, FolderPlus, GalleryHorizontal, Github, Grid2X2, Grid3X3, Image, Layers, List, LoaderCircle,
  PanelLeft, PanelRight, Search, Settings2, Star, X, Undo2, Redo2, Save, Download, Replace, Pencil,
} from 'lucide-react'
import { Gallery, single, type Choice, type Layout, type ScrollState } from './gallery.tsx'
import { Images } from './images.ts'
import { Edits } from './transfer/edits.ts'
import { Projects } from './project/Projects.tsx'
import type { Pending, ProjectState } from './project/format.ts'
import { TransferDialog, isPicture, type Request } from './transfer/dialogs.tsx'
import { Author } from './Author.tsx'
import { MoonCat } from './MoonCat.tsx'
import { Inspector, Modal } from './inspector.tsx'
import { Sidebar, type Location } from './sidebar.tsx'
import { query, type SortKey } from './query.ts'
import { describe, dropped, fileInputs, number, Workspace, type Input, type Texture } from './workspace.ts'

const logo = document.querySelector<HTMLLinkElement>('link[rel=icon]')!.href
const workspace = new Workspace()
const images = new Images(workspace.library)
const edits = new Edits(workspace, images)
const formats = ['DXT1', 'DXT3', 'DXT5', 'RGBA8', 'P8', 'G16']
const sorts: Record<SortKey, string> = {
  original: 'В пакете', name: 'Название', area: 'Размер', format: 'Формат', file: 'Пакет', bytes: 'Объём', mips: 'MIP',
}
const layouts = [
  ['tiles', Grid2X2, 'Сетка с подписями'], ['small', Grid3X3, 'Компактно'],
  ['details', GalleryHorizontal, 'Подробно'], ['list', List, 'Таблица'],
] as const
const backgrounds = ['Шахматный', 'Тёмный', 'Светлый', 'Чёрный', 'Белый']
const limit = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const keyOf = (t: Texture) => t.file + '\0' + t.path
const save = (k: string, value: unknown) => {
  try { localStorage.setItem('utx.' + k, JSON.stringify(value)) } catch { /* Storage is optional on file:// */ }
}
function read<T>(k: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem('utx.' + k) ?? 'null') ?? fallback } catch { return fallback }
}

function Divider({ width, change, right = false }: { width: number; change: (n: number) => void; right?: boolean }) {
  const start = useRef(0)
  const sign = right ? -1 : 1
  const adjust = (v: number) => change(limit(v, right ? 238 : 190, 450))
  function down(e: PointerEvent) {
    start.current = e.clientX - sign * width
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  return <div className="split" tabIndex={0} role="separator" aria-orientation="vertical"
    aria-label={right ? 'Ширина просмотра' : 'Ширина проводника'} aria-valuenow={width}
    aria-valuemin={right ? 238 : 190} aria-valuemax={450} onPointerDown={down}
    onDoubleClick={() => change(right ? 290 : 244)}
    onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) adjust(sign * (e.clientX - start.current)) }}
    onKeyDown={e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') adjust(width + sign * (e.key === 'ArrowLeft' ? -10 : 10))
    }}/>
}
type Session = {
  term: string; format: string; dimension: string; choice: Choice | null; scroll: ScrollState; target?: string
}
const initial = (): Session => ({ term: '', format: '', dimension: '', choice: null, scroll: { top: 0 } })
const defaults = { layout: 'tiles' as Layout, size: 64, bg: 0, leftWidth: 244, rightWidth: 290 }

function App() {
  const { packages, revision } = useSyncExternalStore(workspace.subscribe, workspace.get)
  const [where, setWhere] = useState<Location>({ pack: 'all', group: '' })
  const tabs = useRef(new Map<string, Session>())
  const [session, setSession] = useState(initial)
  const { choice: picked, term, format, dimension, scroll } = session
  const [settings, configure] = useState(() => ({ ...defaults, ...read('view', defaults) }))
  const { size, layout, bg, leftWidth, rightWidth } = settings
  const change = (patch: Partial<typeof settings>) => configure(old => ({ ...old, ...patch }))
  const [sort, setSort] = useState<SortKey>('original')
  const [desc, setDesc] = useState(false)
  const [saved, setSaved] = useState(() => new Set(read<string[]>('stars', [])))
  const [modal, setModal] = useState<'view'|'keys'|'clear'|'projects'|'author'|null>(null)
  const [filters, setFilters] = useState(false)
  const [drag, setDrag] = useState(false)
  const [notice, setNotice] = useState<string | { success: string }>('')
  const [dialog, setDialog] = useState<Request | null>(null)
  // Tie a draft to the editor's lifetime. A delayed snapshot can never attach to a closed dialog.
  const work = dialog?.kind === 'editor' ? dialog.work : undefined
  const snapshot = useCallback((work?: Pending) => {
    setDialog(d => d?.kind === 'editor' && d.work !== work ? { ...d, work } : d)
  }, [])
  const dirty = edits.drafts.size
  const documents = edits.documents.size
  const [narrow, setNarrow] = useState(innerWidth < 960)
  const [left, setLeft] = useState(true)
  const [right, setRight] = useState(true)
  const [drawer, setDrawer] = useState<'left'|'right'|null>(null)
  const main = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const active = packages.find(p => p.id === where.pack)
  const opened = packages.length > 0
  const errors = packages.filter(p => p.error).length
  const pending = packages.filter(p => !p.catalog && !p.error).length
  const all = useMemo(() => packages.flatMap(p => p.rows), [packages])
  const favorites = useMemo(() => saved.size ? all.filter(t => saved.has(keyOf(t))) : [], [saved, all])
  const source = where.pack === 'stars' ? favorites : active ? active.rows : all
  const scoped = useMemo(() => where.group ? source.filter(r =>
    r.group === where.group || r.group.startsWith(where.group + '.')) : source, [source, where.group])
  const sizes = useMemo(() => [...new Set(scoped.map(r => r.width + 'x' + r.height))].sort(
    (a,b) => a.localeCompare(b, 'ru', { numeric: true })), [scoped])
  const rows = useMemo(() => query(scoped, [term, format && 'format:' + format, dimension && 'size:' + dimension]
    .join(' '), sort, desc), [scoped, term, format, dimension, sort, desc])
  // A package can finish indexing ahead of the selected object in a sorted search.
  // Keep the object identity rather than applying the stale visual index to a new row.
  const choice = useMemo(() => {
    if (!picked) return single(rows[0])
    if (rows[picked.index]?.id === session.target) return picked
    const index = rows.findIndex(t => t.id === session.target)
    return index < 0 ? single(rows[0]) : { ...picked, index, anchor: index }
  }, [picked, session.target, rows])
  const row = rows[choice.index]
  const selection = useMemo(() => rows.filter(t => choice.ids.has(t.id)), [rows, choice])
  const inspector = row && { row, images, revision, index: choice.index, count: rows.length,
    starred: saved.has(keyOf(row)), toggle: () => star([row]) }
  const leftVisible = narrow ? drawer === 'left' : left
  const rightVisible = narrow ? drawer === 'right' : right
  const title = active?.name ?? (where.pack === 'stars' ? 'Избранное' : 'Все текстуры')
  const reset = () => setSession(initial())
  const patch = (p: Partial<Session>) => setSession(o => ({ ...o, ...p, choice: null, scroll: { top: 0 } }))
  const select = (choice: Choice) => setSession(o => ({ ...o, choice, target: rows[choice.index]!.id }))
  const onSize = useCallback((v: number) => configure(s => ({ ...s, size: limit(v, 32, 256) })), [])
  const here = useRef({ where, session })
  here.current = { where, session }
  const go = useCallback((pack: string, group = '') => {
    const current = here.current
    tabs.current.set(JSON.stringify(current.where), current.session)
    const target = { pack, group }
    setSession(tabs.current.get(JSON.stringify(target)) ?? initial())
    setWhere(target)
    setDrawer(null)
    setModal(null)
    workspace.prioritize(pack)
  }, [])
  function locate(target: Texture) {
    const pack = packages.find(p => p.id === target.pack)!
    const index = query(pack.rows, '', sort, desc).indexOf(target)
    go(target.pack)
    setSession({ ...initial(), choice: single(target, index), target: target.id })
  }
  const close = useCallback((id: string) => {
    if (edits.documents.has(id) && !confirm('Закрыть пакет и отбросить его изменения?')) return
    edits.forget([id])
    setNotice('')
    images.clear()
    if (here.current.where.pack === id) { go('all'); setSession(initial()) }
    workspace.remove([id])
    tabs.current.clear()
    if (here.current.where.pack === 'all' || here.current.where.pack === 'stars') setSession(old => ({ ...old, choice: null }))
    setDrawer(null)
  }, [go])
  function star(items: Texture[]) {
    const next = new Set(saved)
    const remove = items.every(t => next.has(keyOf(t)))
    for (const t of items) {
      if (remove) next.delete(keyOf(t))
      else next.add(keyOf(t))
    }
    setSaved(next)
    if (where.pack === 'stars') setSession(o => ({ ...o, choice: null }))
  }
  function add(items: Input[]) {
    try {
      const ids = workspace.add(items)
      setNotice('')
      if (ids.length === 1) go(ids[0]!)
      else { go('all'); reset() }
      setDrawer(null)
    } catch (e) { setNotice(describe(e)) }
  }
  function pick(input: HTMLInputElement) {
    const items = fileInputs(input.files ?? [])
    input.value = ''
    if (items.length) add(items)
  }
  function transfer(action: Request) {
    setNotice('')
    setDrawer(null)
    setDialog(action)
  }
  function restored({ view, pending }: ProjectState) {
    const addresses = pending?.targets ?? view.selection
    const keys = new Set(addresses.map(a => a.file + '\0' + a.texture))
    const members = all.filter(t => keys.has(keyOf(t)))
    const first = members[0]
    go('all'); setSort('original'); setDesc(false)
    if (first) {
      const index = all.indexOf(first)
      setSession({ ...initial(), target: first.id, choice: { index, anchor: index, ids: new Set(members.map(t => t.id)) } })
    } else reset()
    change({ layout: view.layout, size: view.size, bg: view.bg })
    if (pending) {
      transfer({ kind: 'editor', level: pending.level, restore: pending, work: pending })
    }
  }
  function receive(items: Input[], target?: Texture) {
    if (items.some(i => /\.utx$/i.test(i.file.name))) { add(items); return }
    if (opened && !pending && items.length === 1 && /\.zip$/i.test(items[0]!.file.name)) {
      void workspace.library.transfer('zip', { kind: 'unpack', file: items[0]!.file }).then(
        ({inputs}) => transfer({kind: 'replace', inputs, names: true}), e => setNotice(describe(e)))
      return
    }
    const pictures = items.filter(isPicture)
    if (!pictures.length || !opened) { setNotice('Сначала откройте пакет UTX. Для замены используйте PNG, JPEG, BMP или WebP.'); return }
    if (pending) { setNotice('Для точного сопоставления дождитесь завершения индексации.'); return }
    const names = pictures.length > 1 || pictures[0]!.path.includes('/')
    transfer({ kind: 'replace', inputs: pictures, names, ...(!names && target && { target }) })
  }
  useEffect(() => {
    if (!documents) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [documents])
  function next(d: number) {
    const i = choice.index + d
    if (rows[i]) select(single(rows[i], i))
  }
  function expand() { if (row) setModal('view') }
  function dismiss() {
    setModal(null)
  }
  useEffect(() => { save('view', settings) }, [settings])
  useEffect(() => { save('stars', [...saved]) }, [saved])
  useLayoutEffect(() => {
    folder.current!.setAttribute('webkitdirectory', '')
    const resize = () => setNarrow(innerWidth < 960)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || dialog) return
      if (modal) {
        if (modal === 'view' && !(e.target instanceof HTMLSelectElement)) {
          if (e.key === 'ArrowRight') next(1)
          else if (e.key === 'ArrowLeft') next(-1)
          else if (e.key === ' ') dismiss()
          else return
          e.preventDefault()
        }
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyO') files.current?.click()
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF' && opened) {
        setDrawer(null)
        search.current?.select()
      } else if (e.key === 'Escape') {
        if (drawer) setDrawer(null)
        else if (filters) setFilters(false)
        else if (term) patch({ term: '' })
        else setNotice('')
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS' && dirty) transfer({ kind: 'changes' })
      else if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      else if (e.code === 'KeyE' && !e.ctrlKey && !e.metaKey && !e.altKey && selection.length && !pending) transfer({ kind: 'editor' })
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        setNotice('')
        if (e.shiftKey) edits.redo()
        else edits.undo()
      }
      else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { setNotice(''); edits.redo() }
      else if (e.key === '?') setModal('keys')
      else if (e.key === ' ' && row && !(e.target instanceof HTMLButtonElement)) expand()
      else return
      e.preventDefault()
    }
    function paste(e: ClipboardEvent) {
      if (!opened || modal || dialog || e.target instanceof HTMLInputElement || !e.clipboardData?.files.length) return
      e.preventDefault()
      receive(fileInputs(e.clipboardData.files))
    }
    window.addEventListener('keydown', key)
    window.addEventListener('paste', paste)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('paste', paste) }
  })
  const openButton = <button className="primary" aria-label="Открыть UTX" aria-keyshortcuts="Control+O Meta+O"
    onClick={() => files.current?.click()} title="Открыть файл (Ctrl+O)">
    <FolderOpen/><span>Открыть UTX</span></button>
  const directoryButton = <button className="outline" aria-label="Открыть папку" onClick={() => folder.current?.click()} title="Открыть папку">
    <FolderPlus/><span>Открыть папку</span></button>
  const createButton = <button className="outline" aria-label="Создать UTX" title="Создать UTX" onClick={() => setModal('author')}>
    <FilePlus2/><span>Создать UTX</span></button>
  return <div className={'app bg-' + bg} data-testid="workspace" data-packages={packages.length} data-pending={pending}
    onDragOver={e => { e.preventDefault(); if (!modal && !dialog && e.dataTransfer.types.includes('Files')) setDrag(true) }}
    onDragLeave={e => { if (!e.relatedTarget) setDrag(false) }}
    onDrop={e => {
      e.preventDefault(); setDrag(false)
      if (modal || dialog) return
      const id = (e.target as Element).closest<HTMLElement>('[data-texture]')?.dataset.texture
      const target = id ? rows.find(t => t.id === id) : undefined
      dropped(e.dataTransfer).then(items => receive(items, target), () => setNotice('Не удалось прочитать папку.'))
    }}>
    <input id="files" type="file" accept=".utx" multiple hidden ref={files} onChange={e => pick(e.currentTarget)}/>
    <input id="folder" type="file" multiple hidden ref={folder} onChange={e => pick(e.currentTarget)}/>
    <header className="top" aria-label="UTX Engine">
      <div className="brand"><img src={logo} alt=""/><span>UTX <b>Engine</b></span></div>
      <span className="divider"/>
      {opened ? <div className="opens">{openButton}{directoryButton}{createButton}</div> : <span className="subtitle">Редактор текстур</span>}
      {opened && <div className="transfer-bar">
        <span className="divider"/>
        <button aria-label="Редактор текстур" title="Редактор текстур (E)" disabled={!selection.length || !!pending}
          onClick={() => transfer({kind:'editor'})}><Pencil/><span>Редактор</span></button>
        <button aria-label="Заменить текстуры" title="Одиночная и пакетная замена" disabled={!all.length || !!pending}
          onClick={() => transfer({kind:'replace'})}><Replace/><span>Заменить</span></button>
        <button aria-label="Экспорт текстур" title="Экспорт текстур" disabled={!all.length || !!pending}
          onClick={() => transfer({kind:'export'})}><Download/><span>Экспорт</span></button>
        {(edits.canUndo || edits.canRedo) && <>
          <button className="icon" aria-label="Отменить" title="Отменить (Ctrl+Z)" disabled={!edits.canUndo} onClick={() => { setNotice(''); edits.undo() }}><Undo2/></button>
          <button className="icon" aria-label="Повторить" title="Повторить (Ctrl+Y)" disabled={!edits.canRedo} onClick={() => { setNotice(''); edits.redo() }}><Redo2/></button>
        </>}
        {!!dirty && <button className="primary" aria-label="Сохранить UTX" title="Список правок и готовые копии (Ctrl+S)"
          onClick={() => transfer({ kind: 'changes' })}><Save/><span>Сохранить UTX</span> · {edits.modified.size}</button>}
      </div>}
      <span className="grow"/>
      {opened && <>
        <button className="icon" title="Пакеты" aria-label="Пакеты" aria-pressed={leftVisible}
          onClick={() => narrow ? setDrawer(leftVisible ? null : 'left') : setLeft(!left)}><PanelLeft/></button>
        <button className="icon" title="Просмотр" aria-label="Просмотр" aria-pressed={rightVisible}
          onClick={() => narrow ? setDrawer(rightVisible ? null : 'right') : setRight(!right)}><PanelRight/></button>
        <span className="divider"/>
      </>}
      <button className="icon" title="Проекты" aria-label="Проекты" onClick={() => setModal('projects')}><FolderClock/></button>
      <a className="repo" href="https://github.com/Dushnyj/UTXEngine" target="_blank" rel="noopener noreferrer"
        aria-label="UTX Engine на GitHub (новая вкладка)" title="UTX Engine на GitHub"><Github/><span>GitHub</span></a>
      <button className="icon" title="Справка и клавиши" aria-label="Справка" onClick={() => setModal('keys')}><CircleHelp/></button>
    </header>
    {notice && <div role="status" className={typeof notice === 'string' ? 'notice' : 'notice success'}>
      {typeof notice === 'string' ? <><AlertCircle/>{notice}</> : <><Check/>{notice.success}</>}<span className="grow"/>
      <button className="icon" title="Закрыть" aria-label="Закрыть уведомление" onClick={() => setNotice('')}><X/></button></div>}
    {!opened ? <main className="start">
      <section aria-labelledby="start-title">
        <MoonCat/>
        <h1 id="start-title">Перетащите сюда файлы UTX</h1>
        <p>Можно открыть сразу несколько пакетов или целую папку.</p>
        <div className="opens">{openButton}{directoryButton}{createButton}</div>
      </section>
    </main> : <main className="work" ref={main}>
      {drawer && narrow && <div className="shade" onClick={() => setDrawer(null)}/>}
      {leftVisible && <><aside className="sidebar" style={{ width: leftWidth }}>
        <Sidebar packages={packages} where={where} go={go} close={close} stars={favorites.length} errors={errors} total={all.length}/>
        <button className="close-all" onClick={() => setModal('clear')}><X/>Закрыть все пакеты</button>
      </aside><Divider width={leftWidth} change={leftWidth => change({ leftWidth })}/></>}
      <section className="center">
        <div className="head crumb">
          <Layers/><button title={active?.path ?? title} onClick={() => go(where.pack)}>{title}</button>
          {where.group && <><ChevronRight/><strong title={where.group}>{where.group}</strong></>}
          <small>{number.format(rows.length)}</small>
          <span className="grow"/>
          <div className="modes">
            {layouts.map(([key, Icon, text]) => <button key={key} className="icon" title={text} aria-label={text}
              aria-pressed={layout === key} onClick={() => change({ layout: key })}><Icon/></button>)}
          </div>
        </div>
        <div className="toolbar">
          <label className="search"><Search/>
            <input ref={search} type="text" aria-label="Поиск текстур" placeholder="Поиск по имени или пути" value={term}
              onChange={e => patch({ term: e.target.value })} onKeyDown={e => {
                if (e.key === 'Enter') main.current?.querySelector<HTMLElement>('.gallery')?.focus()
              }}/>
            {term ? <button className="icon" title="Очистить поиск" onClick={() => patch({ term: '' })}><X/></button> :
              <kbd>Ctrl F</kbd>}
          </label>
          <select aria-label="Формат" value={format} onChange={e => patch({ format: e.target.value })}>
            <option value="">Все форматы</option>{formats.map(f => <option key={f}>{f}</option>)}
          </select>
          <button className="icon outline" aria-label="Фильтры и вид" title="Фильтры и вид"
            aria-pressed={filters || !!dimension || sort !== 'original'} onClick={() => setFilters(!filters)}><Settings2/></button>
        </div>
        {filters && <div className="filters">
          <label>Размер<select value={dimension} onChange={e => patch({ dimension: e.target.value })}>
            <option value="">Все</option>{sizes.map(s => <option value={s} key={s}>{s.replace('x', ' × ')}</option>)}
          </select></label>
          <label>Порядок<select value={sort} onChange={e => {
            setSort(e.target.value as SortKey); patch({}); tabs.current.clear()
          }}>{Object.entries(sorts).map(([v, s]) => <option key={v} value={v}>{s}</option>)}</select></label>
          <button className="icon" disabled={sort === 'original'} title="Направление сортировки"
            onClick={() => { setDesc(!desc); patch({}); tabs.current.clear() }}>
            {desc ? <ArrowDownWideNarrow/> : <ArrowUpWideNarrow/>}</button>
          <label>Фон<select value={bg} onChange={e => change({ bg: +e.target.value })}>
            {backgrounds.map((s, i) => <option key={s} value={i}>{s}</option>)}</select></label>
          <button className="link" onClick={() => { reset(); setSort('original'); setDesc(false); tabs.current.clear() }}>Сбросить</button>
        </div>}
        {active?.error ? <div className="empty"><AlertCircle className="warning"/><strong>{active.name}</strong>{active.error}</div>
          : (active && !active.catalog) || (!scoped.length && pending && where.pack === 'all') ?
            <div className="empty"><LoaderCircle className="spin"/>Чтение каталога…</div>
          : where.pack === 'stars' && !favorites.length ?
            <div className="empty"><Star/>Отметьте текстуру звёздочкой</div> :
          <Gallery {...{ rows, choice, select, images, revision, layout, size, saved, star, expand, reset, scroll, onSize }}
            modified={edits.modified} following={modal === 'view'} packPath={active?.path ?? ''}/>}
        <div className="bottom">
          <span>Текстур: <b>{number.format(rows.length)}</b></span>
          {choice.ids.size > 1 && <button className="selection" title="Добавить или убрать выделенное из избранного"
            onClick={() => star(rows.filter(t => choice.ids.has(t.id)))}><Star/>Выбрано: {number.format(choice.ids.size)}</button>}
          <span className="grow"/>
          {layout !== 'list' && <label className="slider"><Image/><input type="range" min={32} max={256}
            value={size} step={16} aria-label="Размер миниатюр" onChange={e => onSize(+e.target.value)}/>{size} px</label>}
        </div>
      </section>
      {rightVisible && <><Divider right width={rightWidth} change={rightWidth => change({ rightWidth })}/>
        <aside className="inspector" style={{ width: rightWidth }}>
          {inspector ? <Inspector key={inspector.row.id} {...inspector} expand={expand} locate={locate} {...(!pending && { transfer })}/> :
            <div className="empty"><Image/>Нет выбранной текстуры</div>}
        </aside></>}
    </main>}
    <footer><span className="status">{pending ? <LoaderCircle className="spin"/> : <Check/>}
      {pending ? `Индексация: ${packages.length - pending} / ${packages.length}` : opened ?
        `Открыто пакетов: ${packages.length - errors} из ${packages.length}` : 'Готово'}</span>
      {active?.catalog && <span className="tech">{active.catalog.container} · {active.catalog.version}/{active.catalog.licensee}</span>}
      <span className="grow"/>
      {!opened && <span className="privacy">Файлы обрабатываются локально</span>}
      {row && <span className="footpath">{row.path}　{row.width} × {row.height}　{row.format}</span>}
    </footer>
    {drag && <div className="drop"><FilePlus2/>{opened ? 'Добавить UTX или заменить текстуру' : 'Добавить UTX'}</div>}
    <Projects {...{ edits, packages, revision, selection, work, restored }} view={{ layout, size, bg }}
      open={modal === 'projects'} close={dismiss} notify={success => setNotice({ success })}/>
    {dialog && <TransferDialog request={dialog} selection={selection} rows={rows} all={all} workspace={workspace}
      edits={edits} snapshot={snapshot} close={() => setDialog(null)}
      notify={success => setNotice({ success })}/>}
    {modal === 'author' && <Author close={dismiss} open={file => add([{ path: file.name, file }])}/>}
    {modal === 'view' && inspector && <Modal title={inspector.row.path} close={dismiss} large>
      <Inspector key={inspector.row.id} {...inspector} next={next}/></Modal>}
    {modal === 'clear' && <Modal title="Закрыть все пакеты?" close={dismiss}><div className="dialog-content">
      <p>Каталог будет очищен. {documents > 0 && 'Все правки в памяти будут потеряны. '}Файлы на диске и избранное останутся без изменений.</p>
      <div className="opens"><button className="outline" onClick={dismiss}>Отмена</button>
        <button className="primary" onClick={() => {
          images.clear()
          edits.forget(packages.map(p => p.id))
          workspace.remove(packages.map(p => p.id))
          setNotice('')
          go('all'); tabs.current.clear(); reset(); setFilters(false)
        }}>Закрыть все</button></div>
    </div></Modal>}
    {modal === 'keys' && <Modal title="Обозреватель текстур" close={dismiss}><div className="dialog-content">
      <p>Пакеты читаются локально. Для текстур с внешними палитрами откройте также UTX с нужной палитрой.</p>
      <h3>Поиск</h3>
      <p>Разделяйте условия пробелом. Например, <code>skill* size:32x32</code>, <code>group:weapon_i</code>, <code>format:dxt5 width:&gt;=512</code>, <code>file:Icon.utx mips:&gt;1</code>.</p>
      <h3>Клавиши</h3>
      <p>E — открыть редактор для выделения. В нём можно сохранить слои в шаблон и применить его к нескольким текстурам.</p>
      <p>Ctrl+V — вставить изображение, Ctrl+Z и Ctrl+Y — отменить и повторить правки, Ctrl+S — сохранить копии UTX.</p>
      <dl>{[['Ctrl + O','Открыть пакеты'],['Ctrl + F','Поиск текстур'],['Enter в поиске','Перейти в галерею'],
        ['Стрелки','Перейти к соседней текстуре'],['Пробел / Enter','Быстрый просмотр'],['Ctrl + колесо','Размер миниатюр'],
        ['Ctrl / Shift + клик','Добавить / выделить диапазон'],['Ctrl + A','Выбрать всё в галерее'],['Esc','Закрыть окно / снять выделение']]
        .map(([k,v]) => <div key={k}><dt>{v}</dt><dd><kbd>{k}</kbd></dd></div>)}</dl>
    </div></Modal>}
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
