import { discover } from './scripts/discovery.ts'
import { firstChart, historyPath } from './src/market/feed.ts'
import { renderIcons } from './src/ui/icons.ts'
import { renderShell } from './scripts/shell.ts'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { basename } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'

// Keep the current static assets independently cacheable in the single Worker bundle.
const files: Record<string, [string, string]> = {}
const types: Record<string, string> = {
  webmanifest: 'application/manifest+json',
  woff2: 'font/woff2',
  txt: 'text/plain',
  svg: 'image/svg+xml',
  js: 'text/javascript',
  css: 'text/css',
  html: 'text/html',
}
function include(key: string, data: string) {
  files[key] = [types[key.split('.').at(-1)!], data]
}
include('license.txt', await readFile('LICENSE', 'utf8'))
for (const key of await readdir('public')) {
  if (!/^[\w-]+\.(woff2|txt|svg|js|html|webmanifest)$/.test(key))
    throw Error('Unexpected public asset: ' + key)
  include(key, await readFile('public/' + key, key.endsWith('.woff2') ? 'base64' : 'utf8'))
}
// Trading without popups is unfinished, so only a local build with --instant contains it.
const instant = process.argv.includes('--instant')
// Where its vault's gate is, for real trades on devnet. Without one it runs on pretend money.
const gate = process.env.INSTANT_GATE ?? ''
// Build each entry independently so the homepage doesn't import the workspace cache.
const client = (entryPoints: string[]) =>
  build({
    entryPoints,
    bundle: true,
    minify: true,
    splitting: true,
    entryNames: '[name]-[hash]',
    metafile: true,
    outdir: 'dist',
    write: false,
    external: ['*.woff2'],
    format: 'esm',
    target: 'es2022',
    define: { __INSTANT__: String(instant), __GATE__: JSON.stringify(gate) },
  })
const [app, home, market, push] = await Promise.all([
  client(['src/app.ts', 'src/style.css', ...(instant ? ['src/instant/instant.css'] : [])]),
  client(['src/home/home.ts', 'src/home/home.css']),
  client(['src/home/market.ts', 'src/home/market.css']),
  build({
    entryPoints: ['src/alert-worker.ts'],
    bundle: true,
    minify: true,
    write: false,
    format: 'iife',
    target: 'es2022',
  }),
])
include('alert-worker.js', push.outputFiles[0].text)
for (const file of [...app.outputFiles, ...home.outputFiles, ...market.outputFiles])
  include(basename(file.path), file.text)
// Start the first chart and shared imports alongside the entry script. Rooms stay lazy.
const html = renderShell(await readFile('src/index.html', 'utf8'))
const entries = Object.entries({
  ...app.metafile.outputs,
  ...home.metafile.outputs,
  ...market.metafile.outputs,
})
const asset = (name: string) =>
  basename(entries.find(([, info]) => info.entryPoint === 'src/' + name)![0])
// Styles travel with the page, so the first paint never waits on a second request.
const inline = (name: string) => `<style>${files[asset(name)][1].trim()}</style>`
const script = asset('app.ts')
const initial = new Set<string>()
function visit(path: string) {
  if (initial.has(path)) return
  initial.add(path)
  for (const entry of app.metafile.outputs[path].imports)
    if (entry.kind === 'import-statement') visit(entry.path)
}
visit('dist/' + script)
const size = [...initial].reduce((sum, path) => sum + gzipSync(files[basename(path)][1]).length, 0)
console.log('Initial JavaScript (gzip): ' + size + ' bytes')
const preload = [...initial]
  .slice(1)
  .map((path) => `<link rel="modulepreload" href="${basename(path)}">`)
  .concat(
    `<link rel="preload" as="fetch" href="${historyPath(firstChart.symbol, firstChart.frame)}" crossorigin>`,
  )
  .join('')
// The page fetches these after it loads, before a later release can remove them.
const later = Object.keys(app.metafile.outputs)
  .filter((path) => path.endsWith('.js') && !initial.has(path))
  .map((path) => '/' + basename(path))
  .join(' ')
include(
  'index.html',
  renderIcons(await readFile('src/home/index.html', 'utf8'))
    .replace(/<!--instant-->.*?<!--\/instant-->/s, (section) => (instant ? section : ''))
    .replace(/<link rel="stylesheet"[^>]+>/, () => inline('home/home.css'))
    .replace('home.ts', asset('home/home.ts')),
)
const styles = inline('style.css') + (instant ? inline('instant/instant.css') : '')
for (const key of [
  'app.html',
  ...Object.keys(files).filter((k) => k.endsWith('.html') && k !== 'index.html'),
]) {
  const page = key === 'app.html' ? html : files[key][1]
  include(
    key,
    page
      .replace(/<link rel="stylesheet"[^>]+>/, () => styles)
      .replace('src="app.ts"', 'src="' + script + '"')
      .replace('<!-- preload -->', preload + `<meta name="wyklo-later" content="${later}">`),
  )
}
discover(
  files,
  asset('home/home.css'),
  undefined,
  inline('home/market.css') + `<script type="module" src="/${asset('home/market.ts')}"></script>`,
)
// The container build only sees files that .dockerignore allows. Stop before a page ships without one.
for (const [page, [type, data]] of Object.entries(files))
  if (type === 'text/html')
    for (const [, key] of data.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="\/?([\w-]+\.\w+)"/g))
      if (!Object.hasOwn(files, key)) throw Error(page + ' needs a missing file: ' + key)
const cloud = process.argv.includes('--cloud')
await build({
  entryPoints: [cloud ? 'server/index.ts' : 'worker/index.ts'],
  bundle: true,
  format: 'esm',
  platform: cloud ? 'node' : 'browser',
  packages: cloud ? 'external' : 'bundle',
  target: cloud ? 'node24' : 'es2022',
  outfile: cloud ? 'dist/start.mjs' : 'dist/server/index.js',
  define: { __FILES__: JSON.stringify(files) },
})

// The scheduled service is a separate entry point. The public app never starts it.
if (cloud)
  await build({
    entryPoints: ['server/monitor.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    target: 'node24',
    outfile: 'dist/monitor.mjs',
  })
