import { useRef, useState } from 'react'
import {
  appendStroke, budget, maxLayers, maxPoints, type Layer, type Stroke, type Template,
} from '../../src/graphics/index.ts'
import { trimHistory } from './history.ts'

interface Snapshot {
  template: Template
  index: number
}

export function useLayers(initial: Template, onError: (message: string) => void) {
  const [present, set] = useState<Snapshot>({ template: initial, index: initial.layers.length - 1 })
  const past = useRef<Snapshot[]>([]), future = useRef<Snapshot[]>([])
  const last = useRef({ key: '', time: 0 })
  const { template, index } = present
  const layers = template.layers
  function select(index: number) {
    last.current.key = ''
    set({ template, index })
  }
  function commit(next: Template, index: number, key: string) {
    const now = performance.now()
    const group = key && last.current.key === key && (key.startsWith('pointer:') || now - last.current.time < 700)
    if (!group) past.current.push(present)
    trimHistory(past.current, next)
    last.current = { key, time: now }
    future.current = []
    set({ template: next, index })
    onError('')
  }
  function change(layers: Layer[], index: number, key = '') {
    const next = { version: 2 as const, layers }
    try { budget(next) }
    catch (e) { onError((e as Error).message); return false }
    commit(next, index, key)
    return true
  }
  // Existing immutable layers are validated already. Don't rescan embedded
  // PNGs and the full point history each time the pen is lifted.
  const { count, points } = budget(template)
  const remaining = maxPoints - points
  function commitStroke(layer: Stroke) {
    let next: Template
    try { next = appendStroke(template, index, layer) }
    catch (e) { onError((e as Error).message); return undefined }
    commit(next, next.layers.length > layers.length ? layers.length : index, '')
    return next
  }
  function update(layer: Layer, key = '') {
    if (index >= 0 && !layers[index]?.locked) change(layers.with(index, layer), index, key)
  }
  function append(layer: Layer, key = '') {
    return change([...layers, layer], layers.length, key)
  }
  function remove() {
    if (index >= 0 && !layers[index]?.locked) change(layers.toSpliced(index, 1), Math.min(index, layers.length - 2))
  }
  function move(delta: number) {
    const to = index + delta
    if (layers[index] && !layers[index].locked && layers[to]) change(layers.with(index, layers[to]!).with(to, layers[index]!), to)
  }
  function travel(redo: boolean) {
    const previous = (redo ? future : past).current.pop()
    if (!previous) return
    last.current.key = ''
    const stack = redo ? past : future
    stack.current.push(present)
    set(previous)
    onError('')
  }
  return {
    template, index, active: layers[index], layers, select, update, append, move, remove, change, travel,
    remaining, commitStroke,
    dirty: initial !== template, full: count >= maxLayers, canUndo: !!past.current.length, canRedo: !!future.current.length,
  }
}

export type Stack = ReturnType<typeof useLayers>
