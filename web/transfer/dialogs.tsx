import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Check, Download, FileImage, FolderOpen, RotateCcw } from 'lucide-react'
import { Modal } from '../inspector.tsx'
import { describe, dimensions, dropped, fileInputs, number, type Input, type Texture, type Workspace } from '../workspace.ts'
import { type Edits } from './edits.ts'
import { hasDirectory, output, pngOutputs, utxOutputs, type LevelChoice } from './output.ts'
import { assign, type Pair } from './match.ts'
import { pictureName } from './archive.ts'
import type { Picture, Proof, Replacement } from './protocol.ts'
import type { Fit } from '../../src/transfer/index.ts'

import { WindowList, ScopeSelect, useTask, type Scope } from './shared.tsx'
import { Editor } from '../editor/Editor.tsx'
import type { Pending } from '../project/format.ts'

export type Request =
  | { kind: 'editor'; target?: Texture; level?: number; restore?: Pending; work?: Pending | undefined }
  | { kind: 'replace'; inputs?: Input[]; target?: Texture; level?: number; names?: boolean }
  | { kind: 'export'; target?: Texture; level?: number }
  | { kind: 'changes' }

type Props = {
  snapshot: (work?: Pending) => void
  request: Request; selection: Texture[]; rows: Texture[]; all: Texture[]
  workspace: Workspace; edits: Edits; close: () => void; notify: (message: string) => void
}

export const isPicture = ({ file }: Input) => pictureName(file.name)
const coll = (n: number) => number.format(n)
function BlobView({ blob, title }: { blob: Blob; title: string }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const url = URL.createObjectURL(blob)
    setUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return <figure><figcaption>{title}</figcaption>
    <div>{url && <img alt={title} src={url}/>}</div>
  </figure>
}

type ProofState = { spec: Picture; proof?: Proof; problem?: string }

function ProofView({ pair, state, batch }: { pair?: Pair | undefined; state?: ProofState | undefined; batch: boolean }) {
  const proof = state?.proof
  if (pair?.issue) return <div className="transfer-error">{pair.input.path} · {pair.issue}</div>
  if (!pair?.row) return null
  const { row, level } = pair
  return <div className="proof">
    {batch && <div className="target-name"><strong>{row.file}</strong> / {row.path}
      <small>{row.format} · MIP {level} · {dimensions(row.item.levels[level]!)}</small></div>}
    {proof ? <>
      <div className={'proof-strip' + (Math.max(row.width, row.height) <= 128 ? ' pixel' : '')}>
        <BlobView title="Сейчас" blob={proof.before}/>
        <BlobView title={`После подгонки · ${proof.mode}`} blob={proof.scaled}/>
        <BlobView title={'Результат · ' + row.format} blob={proof.after}/>
      </div>
      <div className="proof-data">{pair.input.file.name} · {dimensions(proof)}
        {row.format === 'P8' && (proof.mode === 'P8' ? ' · точные индексы' : ' · подбор по исходной палитре')}
        {row.format === 'G16' && (proof.mode === 'G16' ? ' · 16 бит' : ' · оттенки серого, 8 бит')}
      </div>
    </> : state?.problem ? <div className="transfer-error">{state.problem}</div> : <p>Подготовка предпросмотра…</p>}
  </div>
}

function PairList({ pairs, excluded, toggle, active, focus }: {
  pairs: Pair[]; excluded: Set<number>; toggle: (index: number) => void
  active: number; focus: (i: number) => void
}) {
  const [onlyProblems, setOnlyProblems] = useState(false)
  const list = useMemo(() => pairs.map((pair, i) => ({pair, i})).filter(x => !onlyProblems || x.pair.issue), [pairs, onlyProblems])
  return <>
    <div className="match-heading"><span>Файл изображения</span><span>Назначение</span>
      <label><input type="checkbox" checked={onlyProblems}
        onChange={e => setOnlyProblems(e.target.checked)}/> Только ошибки</label></div>
    <div key={String(onlyProblems)} className="match-table">
      {!list.length ? <div className="empty">Ошибок сопоставления нет</div> :
        <WindowList list={list} height={44} visible={4}>{({ pair: p, i }) =>
          <div className={'match-row' + (active === i ? ' active' : '')}>
          <input type="checkbox" aria-label={'Включить ' + p.input.path} disabled={!!p.issue}
            checked={!p.issue && !excluded.has(i)} onChange={() => toggle(i)}/>
          <button onClick={() => focus(i)} title={p.input.path + '\n' + (p.issue || p.row?.file + ' / ' + p.row?.path)}>
            <span>{p.input.path}</span><ArrowRight/>
            {p.issue ? <span className="warning">{p.issue}</span> : <span>{p.row!.path}
              <small>{p.row!.file} · MIP {p.level} · {dimensions(p.row!.item.levels[p.level]!)}</small></span>}
          </button>
        </div>}</WindowList>}
    </div>
  </>
}

function replaceSpec(p: Pair, fit: Fit, smooth: boolean): Picture {
  return { path: p.row!.path, input: p.input.file, level: p.level, fit, smooth }
}

function ReplaceDialog(p: Props & { request: Extract<Request, {kind: 'replace'}>; scopes: Record<Scope, Texture[]> }) {
  const request = p.request
  const [inputs, setInputs] = useState(request.inputs ?? [])
  const [byPath, setByPath] = useState(!!request.names || inputs.length > 1 || !p.selection.length)
  const [scope, setScope] = useState<Scope>(p.selection.length > 1 ? 'selection' : 'view')
  const [stripRoot, setStripRoot] = useState(false)
  const [fit, setFit] = useState<Fit>('exact')
  const [smooth, setSmooth] = useState(false)
  const [level, setLevel] = useState(request.level ?? 0)
  const [excluded, setExcluded] = useState(new Set<number>())
  const [position, setPosition] = useState<number | null>(null)
  const [ack, setAck] = useState(false)
  const [state, setState] = useState<ProofState>()
  const [fileError, setFileError] = useState('')
  const [unpacking, setUnpacking] = useState(false)
  const folder = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const task = useTask(p)
  useEffect(() => { folder.current!.setAttribute('webkitdirectory', '') }, [])
  const targets = byPath ? p.scopes[scope] : p.selection
  const pairs = useMemo(() => assign(inputs, targets, byPath, level, stripRoot), [inputs, targets, byPath, level, stripRoot])
  const valid = useMemo(() => pairs.filter((pair, i) => !pair.issue && !excluded.has(i)), [pairs, excluded])
  const errors = pairs.reduce((n, pair) => n + Number(!!pair.issue), 0)
  const active = position ?? Math.max(0, pairs.findIndex(x => !x.issue))
  const pair = pairs[active]
  const spec = useMemo(() => pair?.row && !pair.issue ? replaceSpec(pair, fit, smooth) : undefined, [pair, fit, smooth])
  const shown = state?.spec === spec ? state : undefined
  useEffect(() => {
    if (!spec || !pair?.row) return
    let stale = false
    const row = pair.row
    const timer = setTimeout(() => {
      p.edits.preview(row, spec).then(proof => {
        if (!stale) setState({ spec, proof })
      }).catch(e => { if (!stale) setState({ spec, problem: describe(e) }) })
    }, 60)
    return () => { stale = true; clearTimeout(timer) }
  }, [spec, pair, p.edits])

  function reset() {
    setPosition(null); setExcluded(new Set()); setAck(false); task.clear()
  }
  async function choose(items: Input[], fromFolder: boolean) {
    if (items.length === 1 && /\.zip$/i.test(items[0]!.file.name)) {
      setUnpacking(true)
      setFileError('')
      try {
        items = (await p.workspace.library.transfer('zip', {kind: 'unpack', file: items[0]!.file})).inputs
        fromFolder = true
      } catch (e) { setFileError(describe(e)); return }
      finally { setUnpacking(false) }
    }
    const pics = items.filter(isPicture)
    if (!pics.length) { setFileError('В выборе нет PNG, JPEG, BMP или WebP.'); return }
    setFileError('')
    if (fromFolder || pics.length > 1) setByPath(true)
    setInputs(pics); setStripRoot(false); reset()
  }
  function pick(el: HTMLInputElement, isFolder: boolean) {
    if (el.files?.length) choose(fileInputs(el.files), isFolder)
    el.value = ''
  }
  function toggle(index: number) {
    const next = new Set(excluded)
    if (!next.delete(index)) next.add(index)
    setExcluded(next); task.clear()
    if (index === active && next.has(index)) {
      const other = pairs.findIndex((v,i) => !v.issue && !next.has(i))
      if (other >= 0) setPosition(other)
    }
  }
  function apply() {
    void task.run(async (signal, progress) => {
      await p.edits.apply(valid.map(pair => ({ row: pair.row!, edit: replaceSpec(pair, fit, smooth) })), signal, progress)
      return 'Правки применены в памяти. Скачайте копию через «Сохранить UTX».'
    })
  }
  const batch = byPath || p.selection.length > 1
  const blocked = unpacking || !valid.length || !!fileError || (errors > 0 && !ack) ||
    (!pair?.issue && !excluded.has(active) && !shown?.proof)
  return <Modal title={batch ? 'Пакетная замена' : 'Замена текстуры'} close={task.cancel} transfer>
    <div inert={task.busy || unpacking} className="transfer-body"
      onDragOver={e => { e.preventDefault(); e.stopPropagation() }}
      onDrop={e => {
        e.preventDefault(); e.stopPropagation()
        if (!task.busy && !unpacking) void dropped(e.dataTransfer).then(items => choose(items, items.some(i => i.path.includes('/'))),
          () => setFileError('Не удалось открыть перетаскиваемые файлы.'))
      }}>
      <div className="modes replace-mode">
        <button aria-pressed={!byPath} disabled={!p.selection.length || inputs.length > 1}
          onClick={() => { setByPath(false); reset() }}>На выделение · {coll(p.selection.length)}</button>
        <button aria-pressed={byPath} onClick={() => { setByPath(true); reset() }}>По именам и путям</button>
        <span className="grow"/>
        {byPath && <ScopeSelect scopes={p.scopes} selected={scope} change={s => { setScope(s); reset() }}/>}
      </div>
      {!byPath && p.selection.length === 1 && <div className="target-name">
        <strong>{p.selection[0]!.file}</strong> / {p.selection[0]!.path}
        <select aria-label="Заменяемый MIP" value={level} onChange={e => { setLevel(+e.target.value); reset() }}>
          {p.selection[0]!.item.levels.map((m,i) => <option value={i} key={i}>MIP {i} · {dimensions(m)}</option>)}
        </select>
      </div>}
      <input id="pictures" ref={files} type="file" hidden multiple accept=".png,.jpg,.jpeg,.bmp,.webp,.zip" onChange={e => pick(e.currentTarget,false)}/>
      <input id="image-folder" ref={folder} type="file" hidden multiple onChange={e => pick(e.currentTarget,true)}/>
      <div className={'picture-choice' + (!inputs.length ? ' blank' : '')}>
        <button className="outline" onClick={() => files.current!.click()}><FileImage/>{inputs.length ? 'Выбрать другие' : 'Выбрать изображения'}</button>
        <button className="outline" onClick={() => folder.current!.click()}><FolderOpen/>Папка</button>
        <small>{unpacking ? 'Чтение ZIP…' : inputs.length ? `Файлов: ${coll(inputs.length)}` : 'Или перетащите PNG, JPEG, BMP, WebP или ZIP сюда'}</small>
      </div>
      {fileError && <div className="transfer-error">{fileError}</div>}
      {byPath && inputs.some(i => i.path.includes('/')) &&
        <label><input type="checkbox" checked={stripRoot} onChange={e => { setStripRoot(e.target.checked); reset() }}/>Не учитывать верхнюю папку</label>}
      {batch && !!pairs.length && <>
        <PairList key={scope + byPath + stripRoot + inputs[0]!.path} pairs={pairs} excluded={excluded}
          toggle={toggle} active={active} focus={setPosition}/>
        <div className="match-summary">
          <span>Выбрано: {coll(valid.length)} из {coll(pairs.length)}</span>
          {!!errors && <label className="warning"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)}/>
            Пропустить без замены: {errors}</label>}
        </div>
      </>}
      {!!inputs.length && <>
        <ProofView pair={pair} state={shown} batch={batch}/>
        <div className="form-line">
          <label>Размер<select aria-label="Подгонка" value={fit} onChange={e => { setFit(e.target.value as Fit); task.clear() }}>
            <option value="exact">Точное совпадение</option><option value="fit">Вписать с полями</option>
            <option value="crop">Заполнить и обрезать</option><option value="stretch">Растянуть</option>
          </select></label>
          {fit !== 'exact' && <label>Метод<select value={smooth ? 1 : 0} onChange={e => { setSmooth(!!+e.target.value); task.clear() }}>
            <option value={0}>Ближайший пиксель</option><option value={1}>Сглаживание</option>
          </select></label>}
        </div>
        <small>Размеры и формат UTX сохраняются. Младшие MIP пересчитываются, явно заданные уровни имеют приоритет.</small>
      </>}
    </div>
    {task.status}
    {!task.busy && <div className="transfer-actions">
      <button className="outline" onClick={p.close}>Отмена</button>
      <button className="primary" data-testid="apply" onClick={apply} disabled={blocked}><Check/>Применить{batch ? ' · ' + coll(valid.length) : ''}</button>
    </div>}
  </Modal>
}

function Destination({ folder, setFolder, count }: {
  folder: boolean; setFolder: (folder: boolean) => void; count: number
}) {
  return <label>Назначение<select aria-label="Назначение" value={Number(folder)} onChange={e => setFolder(!!+e.target.value)}>
    <option value={0}>{count > 1 ? 'Скачать ZIP' : 'Скачать файл'}</option>
    {hasDirectory && <option value={1}>Новая подпапка на диске</option>}
  </select></label>
}

function ExportDialog(p: Props & { request: Extract<Request, {kind: 'export'}>; scopes: Record<Scope, Texture[]> }) {
  const [scope, setScope] = useState<Scope>(p.selection.length ? 'selection' : 'view')
  const [levels, setLevels] = useState<LevelChoice>(p.request.level ?? 'top')
  const [rgba, setRgba] = useState(false)
  const [folder, setFolder] = useState(hasDirectory && p.scopes[scope].length > 65534)
  const task = useTask(p)
  const items = p.scopes[scope]
  const first = items[0]
  const count = levels === 'chain' ? items.reduce((n,t) => n + t.mips, 0) : items.length
  const save = () => void task.run((signal, progress) =>
    output(pngOutputs(p.workspace.library, items, levels, rgba), folder, 'Textures.zip', signal, progress))
  return <Modal title="Экспорт текстур" close={task.cancel} transfer>
    <div className="transfer-body export-body" inert={task.busy}>
      <label>Текстуры<ScopeSelect scopes={p.scopes} selected={scope} change={s => {
        setScope(s); setLevels('top'); task.clear()
        if (hasDirectory && p.scopes[s].length > 65534) setFolder(true)
      }}/></label>
      {items.length === 1 && first && <small>{first.file} / {first.path} · {first.format}</small>}
      <label>Формат<select value={Number(rgba)} onChange={e => setRgba(!!+e.target.value)}>
        <option value={0}>PNG · исходная точность</option><option value={1}>PNG · RGBA 8 бит</option>
      </select></label>
      <label>Уровни<select aria-label="Уровни" value={levels} onChange={e => {
        const v = e.target.value
        setLevels(v === 'chain' || v === 'top' ? v : +v)
        if (hasDirectory && v === 'chain' && items.reduce((n,t) => n + t.mips, 0) > 65534) setFolder(true)
        task.clear()
      }}>
        <option value="top">Верхний уровень</option><option value="chain">Все MIP-уровни</option>
        {items.length === 1 && first?.item.levels.map((m, n) => <option value={n} key={n}>MIP {n} · {dimensions(m)}</option>)}
      </select></label>
      <Destination count={count} folder={folder} setFolder={setFolder}/>
      <small>{rgba ? 'Все форматы преобразуются в RGBA 8 бит.' :
        'G16 сохраняется в 16 битах, P8 — с индексами и палитрой, остальные форматы — в RGBA.'}
        {(count > 1 || folder) && ' Структура: пакет.utx / группа / имя.png. Младшие уровни получают суффикс .mipN.'}</small>
      {count > 65534 && !folder && <span className="warning">Для такого объёма выберите папку или разделите экспорт.</span>}
    </div>
    {task.status}
    {!task.busy && <div className="transfer-actions"><button className="outline" onClick={p.close}>Отмена</button>
      <button className="primary" data-testid="download-images" disabled={!count || (!folder && count > 65534)} onClick={save}><Download/>Экспортировать · {coll(count)}</button></div>}
  </Modal>
}

function ChangesDialog(p: Props) {
  const task = useTask(p)
  const drafts = [...p.edits.drafts.values()]
  const [ids, setIds] = useState(new Set(p.edits.drafts.keys()))
  const [folder, setFolder] = useState(false)
  const selected = drafts.filter(d => ids.has(d.pack.id))
  const save = () => void task.run((signal, progress) => output(utxOutputs(selected), folder, 'UTXEngine.zip', signal, progress))
  function reset(id: string, edit?: Replacement) {
    void task.run(async (signal, progress) => {
      await p.edits.reset([id], signal, progress, edit)
      return 'Изменения отменены.'
    })
  }
  return <Modal title="Сохранить UTX" transfer close={task.cancel}>
    <div className="transfer-body" inert={task.busy}>
      <div className="change-list">{drafts.map(({ pack, result }) => <details key={pack.id} open={drafts.length === 1}>
        <summary>
          <input type="checkbox" aria-label={'Сохранить ' + pack.name} checked={ids.has(pack.id)} onChange={() => {
            const next = new Set(ids)
            if (!next.delete(pack.id)) next.add(pack.id)
            setIds(next)
          }}/>
          <strong>{pack.path}</strong>
          <small>{coll(result.levels)} ур. · Δ {coll(result.bytes)} Б</small>
          <button className="icon" title="Откатить пакет" onClick={e => { e.preventDefault(); reset(pack.id) }}><RotateCcw/></button>
        </summary>
        <WindowList list={result.edits} height={36} visible={9}>{edit =>
          <div className="change-items">
            <span title={edit.path}>{edit.path} · MIP {edit.level}</span>
            {'input' in edit ? <small title={edit.input.name}>{edit.input.name}</small>
              : <small>Редактор · слоёв: {edit.template.layers.length}</small>}
            <button className="icon" title="Отменить замену" onClick={() => reset(pack.id, edit)}><RotateCcw/></button>
          </div>}
        </WindowList>
      </details>)}</div>
      <Destination count={ids.size} folder={folder} setFolder={setFolder}/>
      <small>Готовые копии проверены ядром. Сохраните исходные имена UTX. Скачивание не сбрасывает правки.</small>
    </div>
    {task.status}
    {!task.busy && <div className="transfer-actions">
      <button className="outline" onClick={p.close}>Закрыть</button>
      <button data-testid="download-utx" className="primary" disabled={!ids.size} onClick={save}>
        <Download/>{folder ? 'Записать копии' : ids.size > 1 ? 'Скачать ZIP' : 'Скачать UTX'}</button>
    </div>}
  </Modal>
}

export function TransferDialog(p: Props) {
  const target = p.request.kind === 'changes' ? undefined : p.request.target
  const scopes = useMemo(() => ({
    selection: target ? [target] : p.selection, view: p.rows, all: p.all,
    modified: p.all.filter(t => p.edits.modified.has(t.id)),
  }), [target, p.selection, p.rows, p.all, p.edits])
  if (p.request.kind === 'changes') return <ChangesDialog {...p}/>
  const props = { ...p, scopes, selection: scopes.selection }
  if (p.request.kind === 'editor') return <Editor {...props} level={p.request.level ?? 0} restore={p.request.restore}/>
  return p.request.kind === 'replace' ? <ReplaceDialog {...props} request={p.request}/> :
    <ExportDialog {...props} request={p.request}/>
}
