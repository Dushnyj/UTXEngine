import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPalette, type OpenOptions, type TextureFormat, type TextureInfo, type UtxPackage } from '../src/utx/index.ts'

export type Sample = { path: string; bytes: number; sha256: string }
const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const folder = join(root, 'fixtures/local/Scryde')
const manifest = join(root, 'fixtures/local/snapshot.json')
for (const path of [folder, manifest]) assert.equal(realpathSync(path), path, 'Expected a local snapshot')
export const samples: Sample[] = JSON.parse(readFileSync(manifest, 'utf8'))
export const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function copy(sample: Sample) {
  assert(/^[^/\\:]+\/[^/\\:]+\.utx$/i.test(sample.path) && !sample.path.startsWith('../'), 'Invalid fixture name')
  const path = join(folder, sample.path)
  assert.equal(realpathSync(path), path, 'Unexpected fixture path')
  const bytes = readFileSync(path)
  assert.equal(bytes.length, sample.bytes, 'Snapshot size mismatch')
  assert.equal(hash(bytes), sample.sha256, 'Snapshot SHA-256 mismatch')
  return bytes
}

export const options: OpenOptions = {
  resolvePalette(link) {
    const name = link.packageName.toLowerCase() + '.utx'
    const owners = samples.filter(s => basename(s.path).toLowerCase() === name)
    assert.equal(owners.length, 1, 'Expected exactly one palette owner')
    const owner = owners[0]!
    return readPalette(basename(owner.path), copy(owner), link.path)
  },
}

// Stress one full icon atlas. Else exercise every present format and, whenever possible,
// at least two distinct textures in the same build. Prefer small representatives.
export function selection(pkg: UtxPackage) {
  if (pkg.filename.toLowerCase() === 'icon.utx') return pkg.textures
  const sorted = [...pkg.textures].sort((a, b) => a.width * a.height - b.width * b.height)
  const byFormat = new Map<TextureFormat, TextureInfo>()
  for (const info of sorted) if (!byFormat.has(info.format)) byFormat.set(info.format, info)
  return byFormat.size < 2 ? sorted.slice(0, 2) : [...byFormat.values()]
}

// Independently derive permitted write spans from the original directory, not the build log.
export function differences(source: Buffer, output: Uint8Array, selected: readonly TextureInfo[]) {
  assert.equal(output.length, source.length, 'Package size changed')
  let end = 0, count = 0
  for (const { offset, length } of selected.flatMap(t => t.levels).sort((a, b) => a.offset - b.offset)) {
    assert(offset >= end && length > 0 && offset + length <= source.length)
    assert.equal(source.compare(output, end, offset, end, offset), 0, 'Unexpected changes between texture levels')
    end = offset + length
    for (let i = offset; i < end; i++) if (source[i] !== output[i]) count++
  }
  assert.equal(source.compare(output, end, output.length, end, source.length), 0, 'Unexpected trailing changes')
  return count
}

export function writeAudit(name: 'editor' | 'sdk' | 'mip', results: Sample[]) {
  const reports = join(root, 'reports')
  mkdirSync(reports, { recursive: true })
  assert.equal(realpathSync(reports), reports)
  const report = join(reports, name + '.jsonl')
  if (existsSync(report)) {
    const current = lstatSync(report)
    assert.equal(realpathSync(report), report)
    assert(current.isFile() && current.nlink === 1, 'Expected a regular local report')
  }
  results.sort((a, b) => a.path.localeCompare(b.path))
  writeFileSync(report, results.map(r => JSON.stringify(r)).join('\n') + '\n')
  console.log(report)
}
