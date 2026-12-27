import { memo, useMemo, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, Folder, FolderOpen, Layers, PackageOpen, Search, Star, X } from 'lucide-react'
import { number, type Package } from './workspace.ts'

export type Location = { pack: string; group: string }
interface SideProps {
  packages: Package[]
  where: Location
  go: (pack: string, group?: string) => void
  close: (id: string) => void
  total: number
  stars: number
  errors: number
}
function groupsFor(pack: Package) {
  const counts = new Map<string, number>()
  for (const { group } of pack.rows) {
    if (!group) continue
    let path = ''
    for (const part of group.split('.')) {
      path = path ? path + '.' + part : part
      counts.set(path, (counts.get(path) ?? 0) + 1)
    }
  }
  return [...counts].sort(([a],[b]) => a.localeCompare(b, 'ru', { numeric: true }))
}

const Branch = memo(function Branch({ pack, selected, go, close }: {
  pack: Package; selected: string | null; go: SideProps['go']; close: SideProps['close']
}) {
  const active = selected !== null
  const [shut, setShut] = useState(false)
  const expanded = active && !shut
  const groups = useMemo(() => expanded ? groupsFor(pack) : [], [pack, expanded])
  const slash = pack.path.lastIndexOf('/')
  const name = pack.path.slice(slash + 1)
  return <div className="branch">
    <div className={'package-line' + (active ? ' current' : '')}>
      <button className="nav" data-package={pack.path} data-error={pack.error} data-count={pack.rows.length}
        aria-expanded={expanded} title={pack.path + (pack.error ? '\n' + pack.error : '')}
        onClick={() => {
          setShut(selected === '' && !shut)
          go(pack.id)
        }}>
        {expanded ? <ChevronDown className="chev"/> : <ChevronRight className="chev"/>}
        {pack.error ? <AlertTriangle className="warning"/> : <PackageOpen/>}
        <span>{name}</span><small>{pack.catalog ? number.format(pack.rows.length) : pack.error ? '!' : '…'}</small>
      </button>
      <button className="icon close-pkg" onClick={() => close(pack.id)} title={'Закрыть ' + name}><X/></button>
    </div>
    {groups.map(([group, count]) => {
      const parts = group.split('.')
      return <button key={group} className="nav group" title={group} aria-pressed={selected === group}
        onClick={() => go(pack.id, group)} style={{ paddingLeft: 26 + Math.min(parts.length, 6) * 11 }}>
        {selected === group ? <FolderOpen/> : <Folder/>}<span>{parts.at(-1)}</span>
        <small>{number.format(count)}</small>
      </button>
    })}
  </div>
})

export const Sidebar = memo(function Sidebar({ packages, where, go, close, total, stars, errors }: SideProps) {
  const [term, setTerm] = useState('')
  const [failed, setFailed] = useState(false)
  const filter = failed && !!errors
  const visible = packages.filter(p => (!filter || p.error) && p.path.toLowerCase().includes(term.trim().toLowerCase()))
  return <>
    <div className="head"><strong>Пакеты</strong><small>{number.format(packages.length)}</small>
      <span className="grow"/>
      {errors > 0 && <button className="warning issue" title="Показать ошибки" aria-pressed={filter}
        onClick={() => setFailed(!filter)}><AlertTriangle/>{errors}</button>}
    </div>
    <div className="side-filter">
      <label className="search"><Search/><input placeholder="Найти пакет" aria-label="Найти пакет" value={term}
        onChange={e => setTerm(e.target.value)}/>
      {term && <button className="icon" title="Очистить" onClick={() => setTerm('')}><X/></button>}</label>
    </div>
    <div className="pinned">
      <button className="nav" aria-pressed={where.pack === 'all'} onClick={() => go('all')}>
        <Layers/><span>Все текстуры</span><small>{number.format(total)}</small></button>
      <button className="nav" aria-pressed={where.pack === 'stars'} onClick={() => go('stars')}>
        <Star/><span>Избранное</span><small>{number.format(stars)}</small></button>
    </div>
    <div className="packages">
      {visible.map((pack, i) => {
        const dir = pack.path.slice(0, Math.max(0, pack.path.lastIndexOf('/')))
        const prev = visible[i-1]?.path ?? ''
        return <div key={pack.id}>
          {dir && dir !== prev.slice(0, prev.lastIndexOf('/')) && <div className="dir" title={dir}>{dir}</div>}
          <Branch pack={pack} selected={where.pack === pack.id ? where.group : null} go={go} close={close}/>
        </div>
      })}
      {!visible.length && <div className="empty">Пакеты не найдены</div>}
    </div>
  </>
})
