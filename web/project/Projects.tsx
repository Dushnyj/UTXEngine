import { useEffect, useRef, useState } from 'react'
import { Download, FolderOpen, Trash2 } from 'lucide-react'
import { Modal } from '../inspector.tsx'
import { describe, type Package, type Texture } from '../workspace.ts'
import type { Edits } from '../transfer/edits.ts'
import { download } from '../transfer/output.ts'
import { useTask } from '../transfer/shared.tsx'
import { address, encodeProject, restoreProject } from './controller.ts'
import type { Pending, ProjectState, ProjectView } from './format.ts'
import { forgetProject, recentProjects, rememberProject, type Recent } from './store.ts'

type Props = {
  edits: Edits; packages: Package[]; revision: number; work: Pending | undefined
  view: Omit<ProjectView, 'selection'>; selection: Texture[]
  open: boolean; close: () => void; restored: (state: ProjectState) => void; notify: (message: string) => void
}

function snapshot({ edits, work, view, selection }: Props): ProjectState {
  return {
    documents: [...edits.documents.values()].flatMap(({ pack, result }) =>
      result.edits.map(edit => ({ file: pack.path, edit }))),
    view: { ...view, selection: selection.map(address) },
    ...(work && { pending: work }),
  }
}
const filename = 'UTXEngine.utxproj'
const storageKey = 'utx.autosave'
const storageError = 'Автосохранение недоступно. Скачайте проект вручную. '

export function Projects(p: Props) {
  const [auto, toggle] = useState(() => {
    try { return localStorage.getItem(storageKey) !== 'off' } catch { return true }
  })
  const [recent, list] = useState<Recent[]>([])
  const [error, failed] = useState('')
  const [saved, update] = useState(0)
  const [session, switchSession] = useState<string>(() => crypto.randomUUID())
  useEffect(() => {
    if (!p.packages.length) switchSession(crypto.randomUUID())
  }, [p.packages.length])
  const file = useRef<HTMLInputElement>(null)
  const task = useTask(p)
  const latest = useRef(p)
  latest.current = p
  const canSave = !!p.edits.documents.size || !!p.work
  const indexing = p.packages.some(pack => !pack.catalog && !pack.error)
  useEffect(() => {
    if (!p.open) { list([]); return }
    let ignore = false
    void recentProjects().then(records => { if (!ignore) list(records) },
      e => { if (!ignore) failed(storageError + describe(e)) })
    return () => { ignore = true }
  }, [p.open, saved])
  useEffect(() => {
    if (!auto || !canSave || indexing) return
    const ctrl = new AbortController()
    const { signal } = ctrl
    async function autosave() {
      try {
        const state = snapshot(latest.current)
        const data = await encodeProject(state, latest.current.packages, signal)
        signal.throwIfAborted()
        await rememberProject({ id: session, ...data, updated: Date.now(), unfinished: !!state.pending }, signal)
        if (!signal.aborted) { update(n => n + 1); failed('') }
      } catch (e) { if (!signal.aborted) failed(storageError + describe(e)) }
    }
    const timer = setTimeout(() => void autosave(), 750)
    return () => { clearTimeout(timer); ctrl.abort() }
  }, [auto, canSave, indexing, p.revision, p.work, session])

  if (!p.open) return null
  function save() {
    void task.run(async signal => {
      const { blob } = await encodeProject(snapshot(p), p.packages, signal)
      signal.throwIfAborted()
      download(filename, blob)
      return 'Проект скачан. Для восстановления понадобятся исходные UTX.'
    })
  }
  function load(blob: Blob, id?: string) {
    if (p.edits.documents.size && !confirm('Заменить текущие правки проектом?')) return
    void task.run(async (signal, progress) => {
      const state = await restoreProject(blob, p.packages, p.edits, signal, progress)
      switchSession(id ?? crypto.randomUUID())
      p.restored(state)
      return 'Проект восстановлен.'
    })
  }
  async function remove(id: string) {
    if (!confirm('Удалить автосохранение из этого браузера?')) return
    try { await forgetProject(id); update(n => n + 1) }
    catch (e) { failed(describe(e)) }
  }
  return <Modal title="Проекты" close={() => { task.clear(); task.cancel() }}>
    <div className="dialog-content projects">
      <p>Проект хранит слои и замены, но не файлы игры. Сначала откройте исходные UTX, затем выберите проект.</p>
      <input hidden ref={file} id="project-file" type="file" accept=".utxproj" onChange={e => {
        const blob = e.target.files?.[0]
        e.target.value = ''
        if (blob) load(blob)
      }}/>
      <div className="opens">
        <button className="outline" disabled={task.busy || indexing} onClick={() => file.current?.click()}>
          <FolderOpen/>Открыть проект</button>
        <button className="primary" disabled={!canSave || indexing || task.busy} onClick={save}>
          <Download/>Скачать проект</button>
      </div>
      {task.status}
      <label><input type="checkbox" checked={auto} onChange={e => {
        toggle(e.target.checked)
        try { localStorage.setItem(storageKey, e.target.checked ? 'on' : 'off') } catch { /* session only */ }
      }}/>Автосохранение в этом браузере</label>
      {error && <div role="alert" className="transfer-error">{error}</div>}
      <h3>Последние проекты</h3>
      {!recent.length && <span>Здесь появятся пять последних автосохранений.</span>}
      {recent.map(item => <div className="project-row" key={item.id}>
        <div><strong title={item.names.join('\n')}>{item.names[0]}{item.names.length > 1 && ` +${item.names.length - 1}`}</strong>
          <small>{new Date(item.updated).toLocaleString('ru-RU')}{item.unfinished && ' · Черновик'}</small></div>
        <button className="outline" disabled={task.busy || indexing} onClick={() => load(item.blob, item.id)}>Восстановить</button>
        <button className="icon" title="Скачать автосохранение" aria-label="Скачать автосохранение"
          onClick={() => download(filename, item.blob)}><Download/></button>
        <button className="icon" title="Удалить автосохранение" aria-label="Удалить автосохранение"
          disabled={task.busy} onClick={() => void remove(item.id)}><Trash2/></button>
      </div>)}
    </div>
  </Modal>
}
