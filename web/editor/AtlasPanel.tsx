import { useRef, useState } from 'react'
import { Copy, Scissors, ClipboardPaste, Trash2, FlipHorizontal, FlipVertical, RotateCw, RotateCcw, Download, Upload, Layers } from 'lucide-react'
import { Range, Swatch } from './controls.tsx'
import type { Artwork } from './useArtwork.ts'
import type { Rect } from '../../src/graphics/index.ts'

const axes = [['x', 'X', 'X области'], ['y', 'Y', 'Y области'], ['width','Ш','Ширина области'], ['height','В','Высота области']] as const

function Coordinates({ art }: { art: Artwork }) {
  const { rect, width, height } = art
  const [values, set] = useState({ x: String(rect.x), y: String(rect.y), width: String(rect.width), height: String(rect.height) })
  const dest: Rect = { x: +values.x, y: +values.y, width: +values.width, height: +values.height }
  const [angle, rotate] = useState('0')
  const valid = Object.values(values).every(v => v !== '' && Number.isInteger(+v)) && dest.x >= 0 && dest.y >= 0 &&
    dest.width > 0 && dest.height > 0 && dest.x + dest.width <= width && dest.y + dest.height <= height
  const turn = (degrees: number) => {
    const w = rect.height, h = rect.width
    const x = Math.max(0, Math.min(width - w, Math.round(rect.x + (rect.width - w) / 2)))
    const y = Math.max(0, Math.min(height - h, Math.round(rect.y + (rect.height - h) / 2)))
    art.transform({ x, y, width: w, height: h }, { degrees })
  }
  return <>
    <div className="region-grid">{axes.map(([key, title, label]) => <label key={key}>{title}
      <input type="number" aria-label={label} value={values[key]} min={key === 'x' || key === 'y' ? 0 : 1}
        max={key === 'x' || key === 'width' ? width : height} onChange={e => set({ ...values, [key]: e.target.value })}/>
    </label>)}</div>
    {!valid && <small className="region-invalid">Координаты выходят за пределы холста.</small>}
    <div className="region-pair">
      <button className="outline" disabled={!valid} onClick={() => art.select(dest)}>Выделить</button>
      <button className="outline" onClick={() => art.select(art.area ? null : art.full)}>{art.area ? 'Снять' : 'Выбрать всё'}</button>
    </div>
    <div className="region-actions">
      <button className="icon" title="Копировать" onClick={() => art.copy()}><Copy/></button>
      <button className="icon" title="Вырезать" onClick={() => art.copy(true)}><Scissors/></button>
      <button className="icon" title="Вставить" disabled={!art.clipboard} onClick={() => art.paste()}><ClipboardPaste/></button>
      <button className="icon" title="Очистить область" onClick={art.clear}><Trash2/></button>
    </div>
    <div className="region-actions">
      <button className="icon" title="Повернуть на −90°" onClick={() => turn(-90)}><RotateCcw/></button>
      <button className="icon" title="Повернуть на 90°" onClick={() => turn(90)}><RotateCw/></button>
      <button className="icon" title="Отразить по горизонтали" onClick={() => art.transform(rect, { flipX: true })}><FlipHorizontal/></button>
      <button className="icon" title="Отразить по вертикали" onClick={() => art.transform(rect, { flipY: true })}><FlipVertical/></button>
    </div>
    <label className="angle-field">Угол, °<input aria-label="Угол поворота" type="number" value={angle}
      onChange={e => rotate(e.target.value)}/></label>
    <label><input type="checkbox" checked={art.smooth} onChange={e => art.setSmooth(e.target.checked)}/> Сглаживание</label>
    <button className="outline" disabled={!valid || !Number.isFinite(+angle)}
      onClick={() => { art.transform(dest, { degrees: +angle }); rotate('0') }}>Трансформировать</button>
  </>
}

export function AtlasPanel({ art }: { art: Artwork }) {
  const { tool, rect } = art
  const upload = useRef<HTMLInputElement>(null)
  const template = useRef<HTMLInputElement>(null)
  const pick = (el: HTMLInputElement, preset: boolean) => {
    const file = el.files?.[0]
    el.value = ''
    if (file) art.importCell(file, preset)
  }
  const w = Math.ceil((rect.x + rect.width) / 4) - Math.floor(rect.x / 4)
  const h = Math.ceil((rect.y + rect.height) / 4) - Math.floor(rect.y / 4)
  const title = tool === 'bucket' ? 'Ведро' : tool === 'gradient' ? 'Градиент' : tool === 'lasso' ? 'Лассо' :
    tool === 'wand' ? 'Палочка' : art.target ? 'Трансформация слоя' : 'Область атласа'
  return <>
    <div className="art-group"><strong>{title}</strong><button className="link" onClick={() => art.choose(null)}>Готово</button></div>
    {(tool === 'bucket' || tool === 'wand') &&
      <Range label="Допуск" min={0} max={255} suffix="" value={art.tolerance} change={art.setTolerance}/>}
    {(tool === 'bucket' || tool === 'gradient') &&
      <Swatch label="Цвет" value={art.primary} change={art.setColor}/>}
    {tool === 'gradient' && <>
      <Swatch label="Второй" value={art.secondary} change={art.background}/>
      <label><input type="checkbox" checked={art.vertical} onChange={e => art.setVertical(e.target.checked)}/> Сверху вниз</label>
      <button className="outline" onClick={art.fade}>Добавить градиент</button>
    </>}
    {tool === 'bucket' && <small>Нажмите на участок однородного цвета. Допуск задаёт диапазон соседних оттенков.</small>}
    {tool === 'wand' && <small>Нажмите на цвет для выделения смежных пикселей.</small>}
    {tool === 'lasso' && <small>Обведите фрагмент мышью. Контур замкнётся при отпускании кнопки.</small>}
    {(tool === 'select' || tool === 'wand' || tool === 'lasso') && <>
      <small>{art.area ? (art.area.mask ? 'По маске' : 'Выделение') : 'Весь холст'} · {rect.width} × {rect.height} пикс.</small>
      <Coordinates key={[rect.x, rect.y, rect.width, rect.height, !!art.area, !!art.target].join(':')} art={art}/>
      <div className="region-files">
        <input ref={upload} id="art-region-image" hidden type="file" accept=".png" onChange={e => pick(e.currentTarget, false)}/>
        <input ref={template} id="art-region-template" hidden type="file" accept=".json" onChange={e => pick(e.currentTarget, true)}/>
        <button onClick={art.save}><Download/>Экспорт области PNG</button>
        <button onClick={() => upload.current?.click()}><Upload/>Заменить из PNG</button>
        <button onClick={() => template.current?.click()}><Layers/>Шаблон в область</button>
      </div>
      {art.format.startsWith('DXT') && <small>В пределах рамки до {w*h} блоков DXT 4×4. На границах блока могут измениться соседние цвета.</small>}
    </>}
  </>
}
