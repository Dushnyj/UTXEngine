import { useEffect, useRef, useState, type ReactNode } from 'react'
import { describe, number, type Texture } from '../workspace.ts'
import type { Progress } from './edits.ts'

export type Scope = 'selection' | 'view' | 'all' | 'modified'
const coll = (n: number) => number.format(n)
const names: Record<Scope, string> = {
  selection: 'Выделенные', view: 'Текущий список', all: 'Все открытые пакеты', modified: 'Изменённые',
}

export function ScopeSelect({ scopes, selected, change }: {
  scopes: Record<Scope, Texture[]>; selected: Scope; change: (key: Scope) => void
}) {
  return <select value={selected} aria-label="Область" onChange={e => change(e.target.value as Scope)}>
    {(Object.keys(scopes) as Scope[]).map(key =>
      <option key={key} value={key} disabled={!scopes[key].length}>{names[key]} · {coll(scopes[key].length)}</option>)}
  </select>
}

export function useTask(props: { close: () => void; notify: (message: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState({ done: 0, total: 0, label: '' })
  const [error, setError] = useState('')
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  async function run(work: (signal: AbortSignal, progress: Progress) => Promise<string>) {
    if (abort.current) return
    const ctrl = new AbortController()
    abort.current = ctrl
    setBusy(true); setError(''); setStep({ done: 0, total: 0, label: '' })
    let last = 0
    try {
      const message = await work(ctrl.signal, (done, total, label) => {
        if (done && done + 1 !== total && performance.now() - last < 80) return
        setStep({ done, total, label })
        last = performance.now()
      })
      props.notify(message)
      props.close()
    } catch (e) {
      setError(e instanceof DOMException && e.name === 'AbortError' ? 'Операция отменена.' : describe(e))
    } finally { abort.current = null; setBusy(false) }
  }
  const cancel = () => { if (abort.current) abort.current.abort(); else props.close() }
  const status = busy ? <div className="transfer-progress" role="status">
    <progress max={step.total || 1} value={step.done}/><span>{step.done} / {step.total}</span>
    <span title={step.label}>{step.label}</span>
    <button className="outline" onClick={cancel}>Остановить</button>
  </div> : error && <div className="transfer-error" role="alert">{error}</div>
  return { run, busy, status, cancel, clear: () => setError('') }
}


// Keep both large import previews and the per-package undo list proportional to the viewport.
export function WindowList<T>({ list, height, visible, children }: {
  list: T[]; height: number; visible: number; children: (item: T) => ReactNode
}) {
  const [top, setTop] = useState(0)
  const first = Math.max(0, Math.min(list.length - visible, Math.floor(top / height)) - 1)
  return <div className="window-list" style={{ maxHeight: height * visible }} onScroll={e => setTop(e.currentTarget.scrollTop)}>
    <div style={{ height: list.length * height, paddingTop: first * height }}>
      {list.slice(first, first + visible + 3).map((value, i) =>
        <div key={first + i} style={{ height }}>{children(value)}</div>)}
    </div>
  </div>
}
