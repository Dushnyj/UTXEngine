import test from 'node:test'
import assert from 'node:assert/strict'
import { query, type Row } from '../web/query.ts'

const skill = {
  id: 'a', file: 'SysTextures/Icon.utx', path: 'Skill.Icon.skill10', name: 'skill10',
  group: 'Skill.Icon', format: 'DXT1', width: 32, height: 32, mips: 1, bytes: 512,
} satisfies Row
const rows = Object.freeze([
  skill,
  { ...skill, id: 'b', group: 'Skill', path: 'Skill.skill2', name: 'skill2', width: 64, mips: 7, bytes: 2048 },
  { ...skill, id: 'c', group: 'SkillFx', path: 'SkillFx.skill1', name: 'skill1', format: 'P8' },
  { ...skill, id: 'd', file: 'Textures/Иконки.utx', format: 'DXT3', bytes: 1024 },
])
const ids = (text: string) => query(rows, text, 'original', false).map(t => t.id)

test('terms intersect across package paths, texture paths, group descendants and exact fields', () => {
  assert.deepEqual(ids('  SYStextures \t icon.Skill  group:Skill  FORMAT:dxt1  '), ['a'])
  assert.deepEqual(ids('group:skill'), ['a', 'b', 'd'])
  assert.deepEqual(ids('group:SKILL.icon FILE:иконки'), ['d'])
  assert.deepEqual(ids('icon.utx skill1 size:32X32'), ['a', 'c'])
  assert.deepEqual(ids('size:32×32'), ['a', 'c', 'd'])
  assert.deepEqual(ids('format:DXT'), [])
  assert.deepEqual(ids('size:32x3'), [])
})

test('numeric constraints use the complete integer operand and reject malformed input', () => {
  assert.deepEqual(ids('width:>=32 height:<=32 mips:>1'), ['b'])
  assert.deepEqual(ids('width:<64 mips:=1 height:32'), ['a', 'c', 'd'])
  for (const invalid of ['width:>', 'height:3a', 'mips:>=-1', 'size:32', 'mips:7.0']) {
    assert.deepEqual(ids(invalid), [])
  }
})

test('wildcards operate on names and paths, with no regex interpretation or overlapping parts', () => {
  assert.deepEqual(ids('skill*0 file:sys*icon.utx'), ['a'])
  assert.deepEqual(ids('skill.*.skill*'), ['a', 'd'])
  assert.deepEqual(ids('file:SysTextures/Icon*con.utx'), [])
  assert.deepEqual(ids('[s]kill*'), [])
  assert.deepEqual(ids('*'.repeat(2000) + '(a+)+$'), [])
})

test('natural, stable sorting returns independent arrays without erasing extra row fields', () => {
  const output = query(rows, '', 'name', false)
  assert.deepEqual(output.map(t => t.id), ['c', 'b', 'a', 'd'])
  assert.deepEqual(query(rows, '', 'bytes', true).map(t => t.id), ['b', 'd', 'a', 'c'])
  assert.deepEqual(query(rows, '', 'area', false).map(t => t.id), ['a', 'c', 'd', 'b'])
  assert.deepEqual(query(rows, '  ', 'original', true), rows)
  assert.notEqual(query(rows, '', 'original', false), rows)
  assert.deepEqual(rows.map(t => t.id), ['a', 'b', 'c', 'd'])
  const extended = query([{ ...skill, packageId: 7 }], '', 'mips', false)
  assert.equal(extended[0]?.packageId, 7)
})
