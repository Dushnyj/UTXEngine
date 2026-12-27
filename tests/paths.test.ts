import assert from 'node:assert/strict'
import test from 'node:test'
import { imagePath, matchImages, packagePath, type Target } from '../src/transfer/index.ts'

function target(file: string, path: string): Target {
  return { id: file + ':' + path, file, path }
}
const skill = target('Scryde/SysTextures/Icon.utx', 'skill_i.skill1086')
const tex = target('Textures/Area.utx', 'Фон.Окна.Меню')
const leaf = target('Old.utx', 'Level')
const catalog = [skill, tex, leaf] as const

test('package and PNG paths preserve case, package, groups and explicit mip numbers', () => {
  assert.equal(packagePath('Client\\Textures\\test_2.UTX'), 'Client/Textures/test_2.UTX')
  assert.equal(imagePath(skill), 'Scryde/SysTextures/Icon.utx/skill_i/skill1086.png')
  assert.equal(imagePath(skill, 0), imagePath(skill))
  assert.equal(imagePath(tex, 2), 'Textures/Area.utx/Фон/Окна/Меню.mip2.png')
  assert.equal(imagePath(leaf), 'Old.utx/Level.png')
  for (const n of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => imagePath(skill, n))
})

test('batch accepts selected outer folder, flat and nested names with Unicode and Windows separators', () => {
  const sources = ['Предпросмотр/' + imagePath(tex), 'ICON\\SKILL_I\\skill1086.MIP3.JPG',
    'icon.utx.skill_i.skill1086.mip2.bmp', 'FoLdEr/Icon.utx/skill_i.skill1086.webp',
    'ФОН.ОКНА.МЕНЮ.mip1.jpeg', 'Level.png']
  const result = matchImages(sources, catalog)
  assert.deepEqual(result.map(r => [r.name, r.target?.id, r.level, r.problem]),
    [tex, skill, skill, skill, tex, leaf].map((t, i) => [sources[i], t.id, [0, 3, 2, 0, 1, 0][i], undefined]))
  assert.equal(matchImages(['Icon.skill_i.skill1086.png'], catalog)[0]!.target, skill)
  assert.equal(matchImages(['skill1086.png'], catalog)[0]!.target, skill)
})

test('wrong scope, ambiguous suffix, unsupported extension and duplicate input are never silently applied', () => {
  const others = [...catalog, target('Other.utx', 'armor.skill1086')]
  const names = ['Other.utx/skill_i/skill1086.png', 'Wrong.utx/skill_i/skill1086.png',
    'Icon.utx/wrong/skill1086.png', 'other/skill_i.skill1086.png', 'wrong/skill1086.png',
    'skill1086.png', 'skill_i.skill1086.dds', 'skill1086.mip-1.png', 'missing.jpeg']
  for (const entry of matchImages(names, others)) {
    assert.ok(entry.problem, entry.name)
    assert.equal(entry.target, undefined, entry.name)
  }

  const same = matchImages(['skill_i.skill1086.png', 'Icon.utx/skill_i/skill1086.bmp',
    'skill_i.skill1086.mip0.jpg', 'skill_i.skill1086.mip1.png'], others)
  assert.equal(same[3]!.target, skill)
  for (const conflict of same.slice(0, 3)) {
    assert.match(conflict.problem!, /конфликт/i)
    assert.equal(conflict.target, undefined)
  }
})

test('a repeated package basename requires the matching directory; an ambiguous short name cannot pick a group', () => {
  const second = target('Test/SysTextures/Icon.utx', skill.path)
  const third = target('Icon2.utx', 'skill_i.skill1086')
  const rows = [skill, second, third]
  const matched = matchImages(['Root/' + imagePath(skill), imagePath(second), 'Icon2/skill_i/skill1086.png',
    'skill1086.png', 'skill_i.skill1086.png', 'Icon.utx/skill_i/skill1086.png'], rows)
  assert.deepEqual(matched.map(m => m.target), [skill, second, third, undefined, undefined, undefined])
  for (const conflict of matched.slice(3)) assert.match(conflict.problem!, /неоднознач/i)
  const grouped = target('Old.utx', 'others.Level')
  assert.equal(matchImages(['Level.png'], [leaf, grouped])[0]!.target, undefined)
  assert.deepEqual(matchImages([imagePath(leaf), imagePath(grouped)], [leaf, grouped]).map(m => m.target), [leaf, grouped])
})

test('a known package prefix cannot be discarded in favour of another package inside an invalid object path', () => {
  for (const name of ['Icon/Old/Level.png', 'Icon.Old.Level.png', 'Temp/Icon/Old/Level.png', 'Old.utx (2)/Level.png']) {
    const [item] = matchImages([name], catalog)
    assert.ok(item?.problem, name)
    assert.equal(item?.target, undefined)
  }
  const collision = target('Stuff.utx', 'Old.Level')
  assert.match(matchImages(['Old.Level.png'], [...catalog, collision])[0]!.problem!, /неоднознач/i)
  assert.equal(matchImages(['Old.utx/Level.png'], [...catalog, collision])[0]!.target, leaf)
})

test('structured exports remain distinguishable from a dotted object ending in a literal mip-like name', () => {
  const other = target(leaf.file, 'Level.mip2')
  const rows = [leaf, other]
  assert.deepEqual(matchImages([imagePath(leaf, 2), imagePath(other)], rows).map(r => r.target), rows)
  assert.match(matchImages(['Level.mip2.png'], rows)[0]!.problem!, /неоднознач/i)
})

test('multiple identical sources conflict for every member, not only alternate entries', () => {
  const many = matchImages(Array(1000).fill('Level.png'), catalog)
  assert.ok(many.every(r => r.problem?.includes('Конфликт') && !r.target))
})

test('dangerous file and object designators cannot become download paths or a fallback match', () => {
  for (const file of ['../Icon.utx', '/Icon.utx', 'C:\\Icon.utx', 'Icon.utx (2)', 'Foo//Icon.utx',
    'aux.utx', 'con.txt/Icon.utx', 'Icon.utx:stream', 'X:Icon.utx', 'Icon.utx\0', 'a./Icon.utx', 'Foo/../Icon.utx']) {
    assert.throws(() => packagePath(file), { name: 'Error' })
    assert.throws(() => imagePath(target(file, 'skill')), { name: 'Error' })
  }
  for (const name of ['', '/Level.jpg', 'C:\\Level.png', '..\\Level.png', 'NUL.png',
    'Level.png:extra', 'Level.png ', 'Level.png\0', 'folder//Level.png', 'folder.\\Level.png', 'Level.mip99999999999999999999.png']) {
    const [item] = matchImages([name], catalog)
    assert.ok(item?.problem, name)
    assert.equal(item?.target, undefined)
  }
  const repeated = target('Old.utx (2)', 'Level')
  assert.equal(matchImages([imagePath(leaf)], [leaf, repeated])[0]!.target, undefined)
})

test('embedded slash and trailing space from actual objects survive archive paths; escape sequences do not collide', () => {
  const rows = ['helper_nav.hp1/2x', 'helper_nav.hp1~002f2x', 'a.end ', 'a.end', 'a.con', 'a.текст:~"a"']
    .map(path => target('L2UI_SCRYDE.utx', path))
  const names = rows.map(r => imagePath(r))
  assert.equal(new Set(names.map(s => s.toLowerCase())).size, rows.length)
  for (const name of names) {
    assert.equal(name.split('/').length, 3)
    assert.doesNotMatch(name, /[\\:"?*\u0000-\u001f]|(^|\/)(?:con|nul|prn|aux)\./i)
  }
  assert.deepEqual(matchImages(names, rows).map(r => r.target), rows)
})
