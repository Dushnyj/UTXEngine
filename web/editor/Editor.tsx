import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Download, FolderOpen, Redo2, Undo2 } from 'lucide-react'
import { Modal } from '../inspector.tsx'
import { describe, number, type Texture } from '../workspace.ts'
import type { Edits } from '../transfer/edits.ts'
import type { Drawing } from '../transfer/protocol.ts'
import { download } from '../transfer/output.ts'
import { ScopeSelect, WindowList, useTask, type Scope } from '../transfer/shared.tsx'
import { defaults, maxTemplate, parseTemplate, serialize, type Template } from '../../src/graphics/index.ts'
import { Properties, Tools, type BrushSettings } from './controls.tsx'
import { Stage } from './Stage.tsx'
import { Thumbnail } from './Thumbnail.tsx'
import { useLayers } from './useLayers.ts'
import { useArtwork } from './useArtwork.ts'
import { AtlasPanel } from './AtlasPanel.tsx'
import type { Pending } from '../project/format.ts'
import { address } from '../project/controller.ts'

type Props = {
  restore: Pending | undefined; snapshot: (work?: Pending) => void
  selection: Texture[]; scopes: Record<Scope, Texture[]>; level: number
  edits: Edits; notify: (message: string) => void; close: () => void
}

async function embed(file: File) {
  if (!/\.(png|jpe?g|bmp|webp)$/i.test(file.name) || file.size > 64 * 1024 * 1024) {
    throw new Error('Для слоя выберите PNG, JPEG, BMP или WebP до 64 МиБ.')
  }
  const image = await createImageBitmap(file)
  try {
    const { width, height } = image
    if (width > 4096 || height > 4096) throw new Error('Максимальный размер слоя — 4096 × 4096.')
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Не удалось создать холст.')
    ctx.drawImage(image, 0, 0)
    const png = await canvas.convertToBlob()
    if (png.size * 4 / 3 >= maxTemplate) throw new Error('Слишком большое изображение для шаблона.')
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string)
      reader.onerror = () => reject(new Error('Ошибка чтения изображения.'))
      reader.readAsDataURL(png)
    })
  } finally { image.close() }
}

// Resume a single saved stack or a selection previously edited together.
// New batch members start at their own visible texture, not the first one's pixels.
function begin({ edits, level, selection, restore }: Props) {
  const saved = new Map<string, Drawing>()
  const changed = new Set<string>()
  for (const [pack, draft] of edits.documents) {
    for (const edit of draft.result.edits) {
      const id = pack + ':' + edit.path
      if (edit.level <= level) changed.add(id)
      if (edit.level === level && 'template' in edit) saved.set(id, edit)
    }
  }
  const first = saved.get(selection[0]!.id)
  const resume = restore ? restore.resume :
    first && selection.every(t => saved.get(t.id)?.session === first.session) ? first.session : undefined
  const session = crypto.randomUUID()
  const initial: Template = restore?.template ?? (resume ? first?.template : undefined) ?? { version: 1, layers: [] }
  return {
    initial, resume,
    spec(row: Texture, template: Template): Drawing {
      const old = saved.get(row.id)
      if (old && old.session === resume) return { ...old, template, session }
      return { path: row.path, level, base: changed.has(row.id) ? 'current' : 'original', template, session }
    },
  }
}

export function Editor(p: Props) {
  const task = useTask(p)
  const [session] = useState(() => begin(p))
  const [error, setError] = useState('')
  const stack = useLayers(session.initial, message => { setError(message); task.clear() })
  const [brush, setBrush] = useState<BrushSettings | null>(null)
  const [loading, setLoading] = useState(false)
  const locked = task.busy || loading
  const [scope, setScope] = useState<Scope>('selection')
  const [index, setIndex] = useState(0)
  const [excluded, exclude] = useState(new Set<string>())
  // The target list must not shift during the workspace revision published by Apply.
  const [scopes] = useState(p.scopes)
  const targets = scopes[scope]
  const row = targets[index]!
  const spec = useMemo(() => session.spec(row, stack.template), [session, row, stack.template])
  const art = useArtwork({ edits: p.edits, row, spec, stack, brush, setBrush, setLoading,
    error(message) { setError(message); task.clear() } })
  const mip = row.item.levels[p.level]!
  const side = Math.min(mip.width, mip.height)
  const selected = useMemo(() => targets.filter(t => !excluded.has(t.id)), [targets, excluded])
  const unsaved = stack.dirty || !!p.restore
  const { snapshot, level } = p
  useEffect(() => {
    if (!unsaved || !selected.length) { snapshot(); return }
    const timer = setTimeout(() => snapshot({
      targets: selected.map(address), level, template: stack.template, ...(session.resume && { resume: session.resume }),
    }), 200)
    return () => clearTimeout(timer)
  }, [selected, level, stack.template, session, unsaved, snapshot])
  const packs = useMemo(() => new Set(selected.map(t => t.pack)), [selected])
  const template = useRef<HTMLInputElement>(null)
  const image = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const thumbnails = useRef(Promise.resolve())
  const [mobile, setMobile] = useState<'tools' | 'settings'>('tools')
  const [filter, setFilter] = useState('')
  const matches = useMemo(() => {
    const term = filter.trim().toLowerCase()
    return targets.map((t, i) => ({ t, i })).filter(({ t }) => !term || (t.file + ' ' + t.path).toLowerCase().includes(term))
  }, [filter, targets])
  function chooseScope(key: Scope) {
    setScope(key)
    setIndex(0)
    setFilter('')
    exclude(new Set())
    task.clear()
  }
  function toggle(id: string) {
    const next = new Set(excluded)
    if (!next.delete(id)) next.add(id)
    exclude(next)
    task.clear()
  }
  function close() {
    if (task.busy) task.cancel()
    else if (!loading && (!unsaved || confirm('Закрыть редактор без применения изменений?'))) p.close()
  }
  function save() {
    try {
      const json = serialize(stack.template)
      download('UTXEngine.utxe.json', new Blob([json], { type: 'application/json' }))
    } catch (e) { setError(describe(e)) }
  }
  async function load(file: File, json: boolean) {
    if (locked) return
    setLoading(true)
    setError(''); task.clear()
    try {
      if (json) {
        if (file.size > maxTemplate) throw new Error('Максимальный размер шаблона — 24 МиБ.')
        const { layers } = parseTemplate(await file.text())
        stack.change(layers, layers.length - 1)
      } else {
        const src = await embed(file)
        stack.append({ kind: 'image', ...defaults, src, width: 40, x: 50, y: 50, smooth: true })
      }
      art.choose(null)
      art.select(null)
    } catch (e) {
      setError(e instanceof DOMException ? 'Не удалось прочитать изображение.' : describe(e))
    } finally { setLoading(false) }
  }
  function pick(input: HTMLInputElement, json: boolean) {
    const file = input.files?.[0]
    input.value = ''
    if (file) void load(file, json)
  }
  function apply() {
    void task.run(async (signal, progress) => {
      const changes = selected.map(row => ({ row, edit: session.spec(row, stack.template) }))
      await p.edits.apply(changes, signal, progress)
      if (!p.edits.drafts.size) return 'Слои сохранены в редакторе. После кодирования UTX не изменился.'
      return 'Слои применены. Выберите «Сохранить UTX», чтобы записать копии.'
    })
  }
  useEffect(() => {
    const block = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    if (unsaved) window.addEventListener('beforeunload', block)
    return () => window.removeEventListener('beforeunload', block)
  }, [unsaved])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (locked || e.defaultPrevented) return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.code === 'KeyS') { e.preventDefault(); if (stack.layers.length) save(); return }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      if (mod && (e.code === 'KeyZ' || e.code === 'KeyY')) stack.travel(e.code === 'KeyY' || e.shiftKey)
      else if (mod && e.code === 'KeyA') { art.choose('select'); art.select(art.full) }
      else if (mod && e.code === 'KeyD') art.select(null)
      else if (mod && (e.code === 'KeyC' || e.code === 'KeyX')) art.copy(e.code === 'KeyX')
      else if (mod && e.code === 'KeyV' && art.clipboard && !e.shiftKey) art.paste()
      else if (e.key === 'Delete') { if (art.area) art.clear(); else stack.remove() }
      else if (mod || e.altKey) return
      else if (e.code === 'KeyX') art.swap()
      else if (e.code === 'KeyB') art.draw('brush', false)
      else if (e.code === 'KeyE') art.draw('erase', false)
      else if (e.code === 'KeyP') art.draw('pencil', false)
      else if (e.code === 'KeyM') art.choose('select')
      else if (brush && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
        const px = Math.max(1, Math.round(brush.size * side / 100)) + (e.code === 'BracketLeft' ? -1 : 1)
        art.setPencil(false)
        art.changeBrush({ ...brush, size: Math.min(100, Math.max(1, px) * 100 / side) })
      }
      else return
      e.preventDefault()
    }
    const paste = (e: ClipboardEvent) => {
      const file = e.clipboardData?.files[0]
      if (locked || !file || e.target instanceof HTMLInputElement) return
      e.preventDefault()
      void load(file, false)
    }
    window.addEventListener('keydown', key); window.addEventListener('paste', paste)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('paste', paste) }
  })
  useEffect(() => {
    if (stack.active || brush || art.tool) setMobile('settings')
  }, [stack.index, !!brush, art.tool])
  useEffect(() => {
    const target = list.current?.querySelector('.window-list')
    if (target && !filter) {
      if (index * 42 < target.scrollTop) target.scrollTop = index * 42
      if ((index + 1) * 42 > target.scrollTop + target.clientHeight) target.scrollTop = (index + 1) * 42 - target.clientHeight
    }
  }, [index, filter])
  const actions = <div className="art-actions" inert={locked}>
    <button className="icon" title="Отменить действие" disabled={!stack.canUndo} onClick={() => stack.travel(false)}><Undo2/></button>
    <button className="icon" title="Повторить действие" disabled={!stack.canRedo} onClick={() => stack.travel(true)}><Redo2/></button>
    <span className="grow"/>
    <input id="art-template" hidden type="file" ref={template} accept=".json" onChange={e => pick(e.currentTarget, true)}/>
    <input id="art-image" hidden type="file" ref={image} accept=".png,.webp,.bmp,.jpg,.jpeg" onChange={e => pick(e.currentTarget, false)}/>
    <button className="outline" aria-label="Открыть шаблон" title="Открыть шаблон из файла" onClick={() => template.current?.click()}><FolderOpen/><span>Открыть шаблон</span></button>
    <button className="outline" aria-label="Сохранить шаблон" title="Сохранить шаблон (Ctrl+S)" onClick={save} disabled={!stack.layers.length}><Download/><span>Сохранить шаблон</span></button>
  </div>
  return <Modal title="Редактор текстур" close={close} actions={actions}>
    <div className={'art-layout show-' + mobile} inert={locked}
      onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
      onDrop={e => {
        e.preventDefault(); e.stopPropagation()
        const files = e.dataTransfer.files
        if (files.length === 1) void load(files[0]!, /\.json$/i.test(files[0]!.name))
        else setError('Добавляйте по одному изображению или шаблону.')
      }}>
      <div className="art-mobile">
        <button aria-pressed={mobile === 'tools'} onClick={() => setMobile('tools')}>Слои</button>
        <button aria-pressed={mobile === 'settings'} onClick={() => setMobile('settings')}>Свойства</button>
      </div>
      <Tools stack={stack} brush={brush} art={art} load={() => image.current?.click()} side={side}/>
      <Stage edits={p.edits} row={row} spec={spec} stack={stack} brush={brush} setBrush={art.changeBrush}
        selection={art.selection} mask={art.area?.mask ?? null} select={art.select} selecting={art.tool === 'select'}
        onTransform={art.transform} onFill={art.fill} filling={art.tool === 'bucket' || art.tool === 'wand'}
        lasso={art.tool === 'lasso'} onLasso={art.lasso} getSurface={art.getSurface}
        index={index} count={targets.length} navigate={setIndex}/>
      <section className="art-side">
        <div className="art-props" key={stack.index + ':' + stack.active?.kind + ':' + brush?.erase}>
          {art.tool ? <AtlasPanel art={art}/> : <Properties stack={stack} brush={brush} art={art} side={side}/>}
          {art.area && !art.tool && <button className="link" onClick={() => art.select(null)}>
            Снять выделение · {art.area.width} × {art.area.height}</button>}
          {row.format === 'DXT1' && <small>DXT1: прозрачность без полутонов. Альфа ниже 128 станет прозрачной, от 128 — непрозрачной. Результат виден во вкладке «В UTX».</small>}
          {row.format === 'G16' && <small>G16: цвет переводится в яркость, ластик понижает высоту.</small>}
          {row.format === 'P8' && <small>P8: цвета подбираются по исходной палитре.</small>}
        </div>
        {targets.length > 1 && <div className="art-targets" ref={list}>
          <div className="art-group"><strong>Текстуры</strong><small>{number.format(selected.length)} / {number.format(targets.length)}</small>
            {!!excluded.size && <button className="link" onClick={() => exclude(new Set())}>Включить все</button>}</div>
          <input type="search" className="art-text" aria-label="Найти в наборе" placeholder="Найти в наборе" value={filter}
            onChange={e => setFilter(e.target.value)}/>
          {matches.length ? <WindowList key={scope + filter} list={matches} height={42} visible={4}>{({ t, i }) =>
            <div className={'art-target' + (i === index ? ' chosen' : '')}>
              <input aria-label={'Включить ' + t.path} type="checkbox" checked={!excluded.has(t.id)} onChange={() => toggle(t.id)}/>
              <button onClick={() => setIndex(i)} title={t.file + ' / ' + t.path}>
                {!locked && <Thumbnail key={t.id} row={t} edits={p.edits} template={stack.template} spec={session.spec} queue={thumbnails}/>}
                <span>{t.name}<small>{t.format} · {t.width} × {t.height}</small></span>
              </button>
            </div>}
          </WindowList> : <small>Не найдено</small>}
        </div>}
      </section>
    </div>
    {error && <div className="transfer-error" role="alert">{error}</div>}
    {task.status}
    {!task.busy && <div className="art-bottom">
      {p.level === 0 ? <ScopeSelect scopes={scopes} selected={scope} change={chooseScope}/> : <strong>MIP {p.level}</strong>}
      <small>Пакетов: {number.format(packs.size)}</small>
      <span className="grow"/>
      <button className="outline" disabled={loading} onClick={close}>Отмена</button>
      <button className="primary" data-testid="apply-editor" disabled={locked || !selected.length || (!stack.layers.length && !session.initial.layers.length)}
        onClick={apply}><Check/>Применить · {number.format(selected.length)}</button>
    </div>}
  </Modal>
}
