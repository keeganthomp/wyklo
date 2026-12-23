import { discover } from './scripts/discovery.ts'
import { renderIcons } from './src/ui/icons.ts'
import { renderShell } from './scripts/shell.ts'
import { type Quote, stats, normalize, snapshotPath } from './src/market/market.ts'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { basename } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
import { frames, frameKeys } from './src/market/timeline.ts'
import { symbols } from './src/market/assets.ts'

// Keep the current static assets independently cacheable in the single Worker bundle.
const files: Record<string, [string, string]> = {}
const overview: Record<string, Quote> = {}
const types: Record<string, string> = {
  json: 'application/json',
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
  if (key === 'data') continue
  if (!/^[\w-]+\.(woff2|txt|svg|js|html|webmanifest)$/.test(key))
    throw Error('Unexpected public asset: ' + key)
  include(key, await readFile('public/' + key, key.endsWith('.woff2') ? 'base64' : 'utf8'))
}
// Local downloads must never enter a release implicitly.
const snapshots = process.argv.includes('--snapshots')
if (snapshots) {
  for (const symbol of symbols) {
    for (const frame of frameKeys) {
      const path = snapshotPath(symbol, frame)
      const bars = JSON.parse(await readFile('public/' + path, 'utf8'))
      if (!normalize(bars, frames[frame])) throw Error('Invalid snapshot: ' + path)
      if (frame === '15m') overview[symbol] = { ...stats(bars), updated: 0 }
      include(path, JSON.stringify(bars))
    }
  }
}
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
    // A string is inlined. An object becomes a separate fetch on the startup path.
    define: {
      __SNAPSHOTS__: String(snapshots),
      __OVERVIEW_JSON__: JSON.stringify(JSON.stringify(overview)),
    },
  })
const [app, home, push] = await Promise.all([
  client(['src/app.ts', 'src/style.css']),
  client(['src/home/home.ts', 'src/home/home.css']),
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
for (const file of [...app.outputFiles, ...home.outputFiles]) include(basename(file.path), file.text)
// Start the shared imports alongside the entry script. Rooms stay lazy.
const html = renderShell(await readFile('src/index.html', 'utf8'))
const entries = Object.entries({ ...app.metafile.outputs, ...home.metafile.outputs })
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
const preload =
  (snapshots
    ? '<link rel="preload" as="fetch" href="' + snapshotPath('SOL', '15m') + '" crossorigin>'
    : '') +
  [...initial]
    .slice(1)
    .map((path) => `<link rel="modulepreload" href="${basename(path)}">`)
    .join('')
include(
  'index.html',
  renderIcons(await readFile('src/home/index.html', 'utf8'))
    .replace(/<link rel="stylesheet"[^>]+>/, () => inline('home/home.css'))
    .replace('home.ts', asset('home/home.ts')),
)
for (const key of [
  'app.html',
  ...Object.keys(files).filter((k) => k.endsWith('.html') && k !== 'index.html'),
]) {
  const page = key === 'app.html' ? html : files[key][1]
  include(
    key,
    page
      .replace(/<link rel="stylesheet"[^>]+>/, () => inline('style.css'))
      .replace('src="app.ts"', 'src="' + script + '"')
      .replace('<!-- preload -->', preload),
  )
}
discover(files, asset('home/home.css'))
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
