import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

async function hash(path: string) {
  const sha = createHash('sha256')
  for await (const chunk of createReadStream(path)) sha.update(chunk)
  return sha.digest('hex')
}

function inside(base: string, file: string) {
  const p = relative(base, file)
  return !isAbsolute(p) && p !== '..' && !p.startsWith('..' + sep)
}

async function collect(root: string, dir: string, entries: string[]) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name)
    if (item.isSymbolicLink()) throw new Error('Links are not followed: ' + path)
    if (item.isDirectory()) await collect(root, path, entries)
    if (item.isFile() && /\.utx$/i.test(item.name)) entries.push(relative(root, path))
  }
}

if (process.argv.length !== 3) throw new Error('Usage: npm run snapshot -- <client-folder>')
const client = await realpath(process.argv[2]!)
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
if (inside(client, root)) throw new Error('The project must be outside the client folder')
const files: string[] = []
await collect(client, client, files)
if (!files.length) throw new Error('No UTX files found')
const fixtures = join(root, 'fixtures')
await mkdir(fixtures, { recursive: true })
if (await realpath(fixtures) !== fixtures) throw new Error('Expected a local fixtures directory')
const local = join(fixtures, 'local')
// Atomically reserve a new snapshot. Never merge with or overwrite an earlier copy.
await mkdir(local)
const manifest: { path: string; bytes: number; sha256: string }[] = []
for (const path of files.sort()) {
  const input = join(client, path)
  const output = join(local, 'Scryde', path)
  if (!inside(client, await realpath(input))) throw new Error('Unexpected input path: ' + path)
  await mkdir(dirname(output), { recursive: true })
  await copyFile(input, output, constants.COPYFILE_EXCL)
  const sha256 = await hash(input)
  if (sha256 !== await hash(output)) throw new Error('Copy mismatch: ' + path)
  manifest.push({ path: path.split(sep).join('/'), bytes: (await stat(output)).size, sha256 })
}
await writeFile(join(local, 'snapshot.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
console.log(`Verified ${manifest.length} copies`)
