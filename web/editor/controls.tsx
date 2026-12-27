import { useState } from 'react'
import {
  ArrowDown, ArrowUp, Brush, Copy, Eraser, Eye, EyeOff, Frame, ImagePlus, LockKeyhole, PaintBucket,
  SlidersHorizontal, Trash2, Type, type LucideIcon, Layers, Layers2, Lock, Pencil, SquareDashed,
  Lasso, WandSparkles, Blend, PaintRoller, Plus, Scan, ArrowLeftRight,
} from 'lucide-react'
import { blank, defaults, type Layer } from '../../src/graphics/index.ts'
import type { Artwork, Tool } from './useArtwork.ts'
import type { Stack } from './useLayers.ts'

type Kind = Layer['kind'] | 'erase'
const tools: Record<Kind, [string, LucideIcon]> = {
  text: ['Текст', Type], image: ['Картинка', ImagePlus],
  frame: ['Рамка', Frame], fill: ['Заливка', PaintBucket],
  raster: ['Растр', Layers], region: ['Область', Scan],
  stroke: ['Кисть', Brush], erase: ['Ластик', Eraser], adjust: ['Коррекция', SlidersHorizontal],
}
const kind = (layer: Layer) => layer.kind === 'stroke' && layer.erase ? 'erase' : layer.kind
export type BrushSettings = { erase: boolean; size: number; color: string; opacity: number; preserveAlpha?: boolean }
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const unit = (side: number) => Math.max(0.01, Math.round(100000 / side) / 1000)

const modes: [NonNullable<Tool>, string, LucideIcon][] = [
  ['select', 'Выделение', SquareDashed], ['lasso', 'Лассо', Lasso], ['wand', 'Палочка', WandSparkles],
  ['bucket', 'Ведро', PaintRoller], ['gradient', 'Градиент', Blend],
]
export function Tools({ stack, brush, art, load, side }: {
  stack: Stack; brush: BrushSettings | null; art: Artwork; load: () => void; side: number
}) {
  const { active, full, append, index, layers } = stack
  const choose = (key: Kind) => {
    if (key === 'stroke' || key === 'erase') return art.draw(key === 'erase' ? 'erase' : 'brush')
    art.choose(null)
    const n = Math.min(50, unit(side))
    switch (key) {
      case 'image': load(); break
      case 'raster': append(blank()); break
      case 'frame': append({ ...defaults, kind: key, thickness: n, inset: 0, color: '#c7a6ff' }); break
      case 'text': append({ ...defaults, kind: key, x: 50, y: 50, size: 32, text: 'Текст', color: '#ffffff',
        outline: Math.min(n, 25), outlineColor: '#171323', align: 'center', bold: true }); break
      case 'fill': append({ ...defaults, kind: key, color: '#a97aff', opacity: 50 }); break
      case 'adjust': append({ ...defaults, kind: key, brightness: 0, contrast: 0, saturation: 0, hue: 0 }); break
    }
  }
  const blocked = !!active?.locked || (full && active?.kind !== 'raster')
  return <section className="art-tools">
    <div className="tools-grid">
      {(['stroke','erase'] as const).map(key => {
        const [name, Icon] = tools[key]
        return <button key={key} disabled={blocked} aria-pressed={!!brush && !art.pencil && brush.erase === (key === 'erase')}
          onClick={() => choose(key)}><Icon/>{name}</button>
      })}
      <button disabled={blocked} aria-pressed={!!brush && art.pencil} onClick={() => art.draw('pencil')}><Pencil/>Карандаш</button>
      {modes.map(([key, title, Icon]) => <button key={key} aria-pressed={art.tool === key}
        onClick={() => art.choose(key === art.tool ? null : key)}><Icon/>{title}</button>)}
      {(['text','image','frame','fill','adjust'] as const).map(key => {
        const [name, Icon] = tools[key]
        return <button key={key} disabled={full} onClick={() => choose(key)}><Icon/>{name}</button>
      })}
    </div>
    <div className="art-group"><strong>Слои</strong><small>{layers.length}</small><span className="grow"/>
      <button className="icon" title="Новый растровый слой" disabled={full} onClick={() => choose('raster')}><Plus/></button>
      <button className="icon" title="Поднять слой" disabled={!active || active.locked || index === layers.length - 1} onClick={() => stack.move(1)}><ArrowUp/></button>
      <button className="icon" title="Опустить слой" disabled={index < 1 || active?.locked} onClick={() => stack.move(-1)}><ArrowDown/></button>
      <button className="icon" title="Дублировать слой" disabled={!active || full}
        onClick={() => active && stack.change(layers.toSpliced(index + 1, 0, { ...active, locked: false }), index + 1)}><Copy/></button>
      <button className="icon" title="Удалить слой" disabled={!active || active.locked} onClick={stack.remove}><Trash2/></button>
    </div>
    <div className="layer-list">{layers.map((l,i) => {
      const [label, Icon] = tools[kind(l)]
      const title = l.name || (l.kind === 'text' ? l.text : '') || (l.kind === 'raster' && l.mode === 'retouch' ? 'Ретушь' : label)
      return <div key={i} data-kind={l.kind} data-strokes={l.kind === 'raster' ? l.strokes.length : undefined}
        className={index === i ? 'chosen' : art.selected.includes(l) ? 'marked' : ''}>
        <button className="icon" title={l.visible ? 'Скрыть слой' : 'Показать слой'}
          onClick={() => stack.change(layers.with(i, { ...l, visible: !l.visible }), index)}>
          {l.visible ? <Eye/> : <EyeOff/>}</button>
        <button className="layer-name" aria-label={'Выбрать слой: ' + title} title={title + ' · Ctrl / Shift — несколько слоёв'}
          onClick={e => art.pick(i, e.ctrlKey || e.metaKey, e.shiftKey)}>
          <Icon/><span>{title}</span>{l.locked ? <Lock/> : 'color' in l && <i style={{ background: l.color }}/> }
        </button>
      </div>
    }).reverse()}
      <button className="art-base" aria-label="Выбрать основу" aria-pressed={!active && !brush} onClick={() => art.pick(-1, false, false)}>
        <LockKeyhole/>Основа</button>
    </div>
  </section>
}

export function Range({ label, value, min = 0, max = 100, step = 1, suffix = '%', change }: {
  label: string; value: number; min?: number; max?: number; step?: number; suffix?: string; change: (n: number) => void
}) {
  const [draft, setDraft] = useState<string>()
  return <div className="art-range">
    <label>{label}<input type="range" min={min} max={max} step={step} value={value}
      onChange={e => change(e.target.valueAsNumber)}/></label>
    <span><input aria-label={label + ' — значение'} type="number" step="any" min={min} max={max}
      value={draft ?? +value.toFixed(3)} onChange={e => {
        setDraft(e.target.value)
        if (e.target.value !== '' && e.target.validity.valid) change(e.target.valueAsNumber)
      }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
      onBlur={e => {
        const n = e.currentTarget.valueAsNumber
        if (Number.isFinite(n) && n !== value) change(clamp(n, min, max))
        setDraft(undefined)
      }}/>{suffix}</span>
  </div>
}

export function Swatch({ label, value, change }: {label: string; value: string; change: (v: string) => void}) {
  const [draft, setDraft] = useState<string>()
  return <label className="art-color">{label}
    <input type="color" aria-label={label} value={value} onChange={e => change(e.target.value)}/>
    <input type="text" aria-label={label + ' HEX'} maxLength={7} spellCheck={false} value={draft ?? value.toUpperCase()}
      onBlur={() => setDraft(undefined)} onChange={e => {
        setDraft(e.target.value)
        if (/^#?[a-f0-9]{6}$/i.test(e.target.value)) change('#' + e.target.value.replace('#', ''))
      }}/>
  </label>
}

export function Properties({ stack, brush, art, side }: {
  stack: Stack; brush: BrushSettings | null; art: Artwork; side: number
}) {
  const l = stack.active
  const setBrush = art.changeBrush
  if (brush) return <>
    <div className="art-group"><strong>{brush.erase ? 'Ластик' : art.pencil ? 'Карандаш' : 'Кисть'}</strong>
      <button className="link" onClick={() => setBrush(null)}>Готово</button></div>
    {!brush.erase && <>
      <Swatch label="Цвет" value={brush.color} change={art.setColor}/>
      <Swatch label="Второй" value={art.secondary} change={art.background}/>
      <button className="link" onClick={art.swap}><ArrowLeftRight/>Поменять цвета · X</button>
      <label><input type="checkbox" checked={!!brush.preserveAlpha}
        onChange={e => setBrush({ ...brush, preserveAlpha: e.target.checked })}/> Сохранить альфа-канал</label>
    </>}
    {!art.pencil && <Range label="Диаметр" min={0.01} step={0.1} value={brush.size} change={size => setBrush({ ...brush, size })}/>}
    <Range label="Непрозрачность" value={brush.opacity} change={opacity => setBrush({ ...brush, opacity })}/>
    <small>Диаметр: {Math.max(1, Math.round(brush.size * side / 100))} пикс. · [ и ]</small>
    {l?.kind === 'raster' && <small>{l.name || (l.mode === 'paint' ? 'Растр' : 'Ретушь')} · мазков: {l.strokes.length}
      {stack.index < stack.layers.length - 1 && ' · Верхние слои скрыты до завершения рисования.'}</small>}
    {brush.erase && <small>{l?.kind === 'raster' && l.mode === 'paint' ?
      'Ластик стирает краску только на этом слое.' : 'Ластик на слое ретуши стирает видимое изображение.'}</small>}
    <small>Shift — прямая · Alt — пипетка<br/>Пробел — перемещение · Esc — отмена</small>
  </>
  if (!l) return <><strong>Основа</strong><small>Выберите инструмент или перетащите изображение на холст.</small></>
  function patch(fields: Partial<Layer>, key = '') {
    if (l) stack.update({ ...l, ...fields } as Layer, key)
  }
  const range = (key: string, label: string, value: number, min = 0, max = 100, step = 1, suffix = '%') =>
    <Range label={label} min={min} max={max} step={step} suffix={suffix} value={value} change={n => patch({ [key]: n }, key)}/>
  const erase = l.kind === 'stroke' && l.erase
  return <>
    <div className="art-group">
      <input className="art-text" aria-label="Название слоя" maxLength={80} placeholder={tools[kind(l)][0]}
        disabled={l.locked} value={l.name ?? ''} onChange={e => patch({ name: e.target.value }, 'name')}/>
      <button className="icon" aria-pressed={!!l.locked} title={l.locked ? 'Разблокировать слой' : 'Заблокировать слой'}
        onClick={() => stack.change(stack.layers.with(stack.index, { ...l, locked: !l.locked }), stack.index)}><Lock/></button>
    </div>
    {l.locked && <small>Слой заблокирован.</small>}
    <fieldset className="art-fields" disabled={l.locked}>
    {l.kind === 'region' && <small>Область: {l.rect.width} × {l.rect.height} · X {l.rect.x}, Y {l.rect.y}</small>}
    {l.kind === 'raster' && <>
      <small>{l.mode === 'paint' ? 'Растр' : 'Ретушь'} · мазков: {l.strokes.length}</small>
      <button className="outline" onClick={() => stack.update({ ...blank(l.mode), opacity: l.opacity, blend: l.blend,
        ...(l.name && { name: l.name }) })}>Очистить слой</button>
    </>}
    {l.kind === 'text' && <>
      <input className="art-text" aria-label="Надпись" placeholder="Надпись" value={l.text} maxLength={160}
        onChange={e => patch({ text: e.target.value }, 'text')}/>
      <div className="art-group">
        <select aria-label="Выравнивание" value={l.align} onChange={e => patch({ align: e.target.value as typeof l.align })}>
          <option value="left">По левому краю</option><option value="center">По центру</option><option value="right">По правому краю</option>
        </select>
        <button className="icon" aria-label="Жирный" aria-pressed={l.bold} onClick={() => patch({ bold: !l.bold })}><b>Ж</b></button>
      </div>
      {range('size', 'Размер', l.size, 0.1, 200, 0.1)}
    </>}
    {'color' in l && !erase && <Swatch label="Цвет" value={l.color} change={v => patch({ color: v }, 'color')}/>}
    {l.kind === 'frame' && <>
      {range('thickness', 'Толщина', l.thickness, 0.01, 50, 0.01)}
      {range('inset', 'Отступ', l.inset, 0, 49, 0.01)}
      <small>Толщина: {Math.max(1, Math.round(l.thickness * side / 100))} пикс. · Отступ: {Math.round(l.inset * side / 100)} пикс.</small>
    </>}
    {l.kind === 'text' && <>
      {range('outline', 'Обводка', l.outline, 0, 25, 0.1)}
      {!!l.outline && <Swatch label="Цвет обводки" value={l.outlineColor} change={v => patch({ outlineColor: v }, 'outlineColor')}/>}
    </>}
    {l.kind === 'image' && <>
      {range('width', 'Ширина', l.width, 0.1, 400, 0.1)}
      <label><input type="checkbox" checked={l.smooth} onChange={e => patch({smooth: e.target.checked})}/> Сглаживание</label>
    </>}
    {l.kind === 'adjust' && <>
      {range('brightness', 'Яркость', l.brightness, -100)}
      {range('contrast', 'Контраст', l.contrast, -100)}
      {range('saturation', 'Насыщенность', l.saturation, -100)}
      {range('hue', 'Оттенок', l.hue, -180, 180, 1, '°')}
    </>}
    {l.kind === 'stroke' && range('size', 'Диаметр', l.size, 0.01, 100, 0.1)}
    {'x' in l && <>
      <div className="art-coords">{(['x', 'y'] as const).map(k =>
        <label key={k}>{k.toUpperCase()} <input aria-label={'Координата ' + k.toUpperCase()} type="number" min={-100} max={200}
          value={+l[k].toFixed(2)} onChange={e => patch({ [k]: clamp(+e.target.value, -100, 200) }, k)}/>%</label>)}</div>
      <small>Перемещайте слой мышью по холсту.</small>
    </>}
    {range('opacity', 'Непрозрачность', l.opacity)}
    {!erase && <select aria-label="Наложение" value={l.blend} onChange={e => patch({ blend: e.target.value as Layer['blend'] })}>
      <option value="normal">Обычное</option><option value="multiply">Умножение</option><option value="screen">Экран</option>
    </select>}
    <button className="outline" disabled={!l.visible} onClick={() => art.merge('single')}>
      <Scan/>{l.kind === 'raster' ? 'Свести мазки' : 'Преобразовать в растр'}</button>
    <div className="layer-merge">
      <button disabled={stack.index < 1} onClick={() => art.merge('down')}><Layers2/>Объединить с нижним</button>
      <button disabled={art.selected.length < 2} onClick={() => art.merge('chosen')}>Объединить выбранные · {art.selected.length}</button>
      <button disabled={stack.layers.filter(l => l.visible).length < 2} onClick={() => art.merge('visible')}>Объединить видимые</button>
      <small>Ctrl / Shift — выбор нескольких слоёв</small>
    </div>
    </fieldset>
  </>
}
