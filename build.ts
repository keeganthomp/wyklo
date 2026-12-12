import { renderShell } from './scripts/shell.ts'
import { type Quote, stats, normalize } from './src/market/market.ts'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { basename } from 'node:path'
import { readFile, readdir, mkdir, copyFile } from 'node:fs/promises'
import { symbols } from './src/market/assets.ts'

// Keep the current static assets independently cacheable in the single Worker bundle.
const files: Record<string, [string, string]> = {}
const overview: Record<string, Quote> = {}
const types: Record<string, string> = {
  json: 'application/json',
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
for (const key of await readdir('public', { recursive: true })) {
  if (key === 'data') continue
  if (
    !types[key.split('.').at(-1)!] ||
    key.split('/').some((part) => part.startsWith('.')) ||
    /(?:keypair|^id\.json$)/i.test(basename(key))
  )
    throw Error('Unexpected public asset: ' + key)
  include(key, await readFile('public/' + key, key.endsWith('.woff2') ? 'base64' : 'utf8'))
}
for (const s of symbols) {
  const bars = JSON.parse(files['data/' + s + '-15_MINUTE.json'][1])
  if (!normalize(bars, 900)) throw Error('Invalid overview for ' + s)
  overview[s] = { ...stats(bars), updated: 0 }
}
const result = await build({
  entryPoints: ['src/app.ts', 'src/style.css'],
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
  define: { __OVERVIEW_JSON__: JSON.stringify(JSON.stringify(overview)) },
})
for (const file of result.outputFiles) include(basename(file.path), file.text)
// Start the shared imports alongside the entry script. Rooms stay lazy.
const html = renderShell(await readFile('src/index.html', 'utf8'))
const entries = Object.entries(result.metafile.outputs)
const asset = (name: string) =>
  basename(entries.find(([, info]) => info.entryPoint === 'src/' + name)![0])
const script = asset('app.ts')
const initial = new Set<string>()
function visit(path: string) {
  if (initial.has(path)) return
  initial.add(path)
  for (const entry of result.metafile.outputs[path].imports)
    if (entry.kind === 'import-statement') visit(entry.path)
}
visit('dist/' + script)
const size = [...initial].reduce((sum, path) => sum + gzipSync(files[basename(path)][1]).length, 0)
console.log('Initial JavaScript (gzip): ' + size + ' bytes')
const preload = [...initial]
  .slice(1)
  .map((path) => `<link rel="modulepreload" href="${basename(path)}">`)
  .join('')
for (const key of ['index.html', ...Object.keys(files).filter((k) => k.endsWith('.html'))]) {
  const page = key === 'index.html' ? html : files[key][1]
  include(
    key,
    page
      .replace('style.css', asset('style.css'))
      .replace('src="app.ts"', 'src="' + script + '"')
      .replace('<!-- preload -->', preload),
  )
}
await build({
  entryPoints: ['worker/index.ts'],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  outfile: 'dist/server/index.js',
  define: { __FILES__: JSON.stringify(files) },
})
await mkdir('dist/.openai', { recursive: true })
await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json')
