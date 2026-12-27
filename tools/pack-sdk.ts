import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const folder = join(root, 'exports')
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run pack:sdk')
mkdirSync(folder, { recursive: true })
if (realpathSync(folder) !== folder) throw new Error('Unexpected exports directory')
execFileSync(process.execPath, [npm, 'pack', '--offline', '--ignore-scripts', '--pack-destination', folder],
  { cwd: root, stdio: 'inherit' })
