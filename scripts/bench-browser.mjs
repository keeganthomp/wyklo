// Run after npm run build. Optionally pass a previously built Wyklo Worker and port.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const pan = process.argv[2] === '--pan'
const worker = pan
  ? null
  : (await import(pathToFileURL(resolve(process.argv[2] || 'dist/server/index.js')))).default
const comparison =
  pan && (await readFile(resolve(process.argv[3], 'dist/lightweight-charts.standalone.production.js')))
const template = pan && (await readFile('tests/pan.html'))
const port = Number(pan ? process.argv[4] || 4182 : process.argv[3] || 4180)
const origin = 'http://127.0.0.1:' + port
const bundle = await build({
  entryPoints: [pan ? 'tests/pan.js' : 'tests/browser.js'],
  bundle: true,
  minify: pan,
  write: false,
  format: 'iife',
})
// Exercise the actual compiled UI on its own origin. Only serve the benchmark
// and local assets. No market data, wallet, room or trading requests can escape.
createServer(async (req, res) => {
  if (!URL.canParse(req.url, origin)) return res.writeHead(400).end()
  const url = new URL(req.url, origin)
  res.setHeader('cache-control', 'no-store')
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  )
  if (req.method !== 'GET' || req.headers.host !== url.host || url.origin !== origin)
    return res.writeHead(403).end()
  if (url.pathname === '/bench.js')
    return res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
  if (pan) {
    if (url.pathname === '/')
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(template)
    if (url.pathname === '/comparison.js')
      return res.writeHead(200, { 'content-type': 'text/javascript' }).end(comparison)
    return res.writeHead(404).end()
  }
  if (url.pathname !== '/app' && !/^\/[\w-]+\.(js|css|woff2|svg|png)$/.test(url.pathname))
    return res.writeHead(404).end()
  const page = await worker.fetch(new Request(url))
  res.writeHead(page.status, { 'content-type': page.headers.get('content-type') })
  if (url.pathname !== '/app') return res.end(new Uint8Array(await page.arrayBuffer()))
  const html = (await page.text()).replace(/<link rel="preconnect"[^>]+>/g, '')
  res.end(
    html.replace('<head>', '<head><meta name="wyklo-paper-only" /><script src="/bench.js"></script>'),
  )
}).listen(port, '127.0.0.1', () => console.log('Open ' + origin + (pan ? '/' : '/app?frame=15m')))
