import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file: string) => readFile(root + file, 'utf8')
const uri = async (file: string, type: string) =>
  'data:' + type + ';base64,' + (await readFile(root + file)).toString('base64')

async function bundle(file: string, constants: Record<string, string> = {}) {
  const result = await build({
    absWorkingDir: root, entryPoints: ['web/' + file], write: false, target: 'es2022',
    bundle: true, minify: true, format: 'iife', charset: 'utf8', tsconfig: 'web/tsconfig.json',
    define: { 'process.env.NODE_ENV': '"production"', ...constants }, legalComments: 'inline',
  })
  return result.outputFiles[0]!.text
}

// A classic worker embedded as source keeps both file:// and static hosting usable.
const worker = await bundle('worker.ts')
const projects = await bundle('project/worker.ts')
const app = await bundle('main.tsx', { WORKER_CODE: JSON.stringify(worker), PROJECT_CODE: JSON.stringify(projects) })
const logo = await uri('web/logo.svg', 'image/svg+xml')
const fonts = await Promise.all(['latin', 'cyrillic'].map(async name => {
  const data = await uri(`node_modules/@fontsource-variable/inter/files/inter-${name}-wght-normal.woff2`, 'font/woff2')
  return `@font-face{font-family:Inter;src:url("${data}") format("woff2");font-weight:100 900;font-display:swap;unicode-range:${name === 'latin' ? 'U+0000-00FF,U+2000-206F,U+20AC,U+2190-21FF' : 'U+0400-052F,U+2116'};}`
}))
const licenses = await Promise.all(['@fontsource-variable/inter','lucide-react','react','react-dom','scheduler','fflate','fast-png','iobuffer']
  .map(async name => name + '\n' + await read('node_modules/' + name + '/LICENSE')))
const html = `<!doctype html>
<html lang="ru"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#191a25"><meta name="color-scheme" content="dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; worker-src blob:; base-uri 'none'; form-action 'none'">
<title>UTX Engine — Обозреватель текстур</title>
<link rel="icon" type="image/svg+xml" href="${logo}">
<style>${fonts.join('\n')}\n${await read('web/app.css')}\n${await read('web/transfer/dialogs.css')}\n${await read('web/editor/editor.css')}\n${await read('web/editor/viewport.css')}</style>
</head><body><div id="root"></div><noscript>Для работы UTX Engine включите JavaScript.</noscript>
<script>${app.replace(/<\/script/gi, '<\\/script')}</script>
<!-- Third-party notices
${licenses.join('\n\n').replaceAll('--', '—')}
-->
</body></html>`
await mkdir(root + 'site', { recursive: true })
await writeFile(root + 'site/index.html', html)
console.log(`site/index.html · ${Math.ceil(Buffer.byteLength(html) / 1024)} KiB`)
