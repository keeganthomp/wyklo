import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { discover } from '../scripts/discovery.ts'
import { renderHome } from '../scripts/shell.ts'
import { studies } from '../src/chart/indicators.ts'
import { chartLink, parseChart } from '../src/chart/location.ts'
import { assets, listed, marketPath, symbols, tradable } from '../src/market/assets.ts'
import { historyPath } from '../src/market/feed.ts'
import { frameKeys } from '../src/market/timeline.ts'
import { roomPath } from '../src/rooms/invite.ts'
import { missingPage } from '../src/shared/hosts.ts'

const origin = 'https://example.org'
const font = Buffer.from([0, 127, 128, 255])
const files = {
  'app.html': ['text/html', '<head><!-- discovery --><script src="app.js"></script></head>'],
  'index.html': ['text/html', '<head><!-- discovery --></head><!-- footer -->'],
  'inter.woff2': ['font/woff2', font.toString('base64')],
  'wyklo.svg': ['image/svg+xml', '<svg/>'],
  'alert-worker.js': ['text/javascript', 'icon="/wyklo-192.png"'],
  'manifest.webmanifest': ['application/manifest+json', '{"src":"/wyklo-512.png"}'],
}
discover(files, 'home.css', origin)
globalThis.__FILES__ = files
const { default: worker } = await import('../worker/index.ts')
delete globalThis.__FILES__
const get = (path) => worker.fetch(new Request(origin + path), {})

test('a bundled font decodes once and each request gets independent bytes', async (t) => {
  const decode = t.mock.method(globalThis, 'atob')
  const first = await get('/inter.woff2')
  const copy = Buffer.from(await first.arrayBuffer())
  assert.deepEqual(copy, font)
  copy.fill(0)
  const next = await get('/inter.woff2?version=2')
  assert.equal(next.headers.get('content-type'), 'font/woff2')
  assert.deepEqual(Buffer.from(await next.arrayBuffer()), font)
  assert.equal(decode.mock.callCount(), 1)
})

test('every mention of an icon changes when its drawing does', async () => {
  for (const [type, data] of Object.values(files))
    if (!/^(image|font)\//.test(type)) assert.doesNotMatch(data, /\/wyklo(-\d+)?\.(svg|png)/)
  const links = (built) =>
    ['index.html', 'charts', 'alert-worker.js', 'manifest.webmanifest'].map((key) =>
      built[key][1].match(/\/wyklo(-\d+)?\.[0-9a-f]{8}\.(svg|png)/g),
    )
  const [home, guide, push, manifest] = links(files)
  assert.deepEqual(home, guide)
  for (const link of [...home, ...push, ...manifest])
    assert.match((await get(link)).headers.get('content-type'), /^image\//)
  const redrawn = {
    'app.html': ['text/html', ''],
    'index.html': ['text/html', '<!-- discovery -->'],
    'wyklo.svg': ['image/svg+xml', '<svg></svg>'],
  }
  discover(redrawn, 'home.css', origin)
  assert.notEqual(redrawn.charts[1].match(/wyklo\.\w+\.svg/)[0], guide[0].slice(1))
})

test('a browser that asks for favicon.ico gets the icon', async () => {
  const response = await get('/favicon.ico')
  assert.equal(response.headers.get('content-type'), 'image/png')
  const icon = Buffer.from(await response.arrayBuffer())
  assert.deepEqual(icon, Buffer.from(files['wyklo-48.png'][1], 'base64'))
})

test('only public pages appear in the sitemap and have readable metadata', async () => {
  const sitemap = await (await get('/sitemap.xml')).text()
  const urls = Array.from(sitemap.matchAll(/<loc>(.*?)<\/loc>/g), (m) => m[1])
  assert.deepEqual(
    urls.map((u) => new URL(u).pathname),
    [
      '/',
      '/app',
      '/charts',
      '/paper-trading',
      '/chart-rooms',
      '/terms',
      '/privacy',
      '/risks',
      ...listed.map(marketPath),
    ],
  )
  for (const url of urls) {
    const page = await (await get(new URL(url).pathname)).text()
    assert.ok(page.includes('rel="canonical" href="' + url + '"'))
    const schema = JSON.parse(page.match(/application\/ld\+json">([^<]+)/)[1])
    assert.equal(schema['@graph'][1].url, url)
    // Every reference inside the graph has to resolve on the same page.
    const ids = new Set(schema['@graph'].map((entry) => entry['@id']))
    for (const [, id] of JSON.stringify(schema['@graph']).matchAll(/\{"@id":"([^"]+)"\}/g))
      assert.ok(ids.has(id), url + ' ' + id)
    assert.match(page, /<title>[^<]*Wyklo[^<]*<\/title>/)
    assert.match(schema['@graph'][1].image, /\.[0-9a-f]{8}\.jpg$/)
    assert.match(page, /rel="alternate"[^>]+href="\/llms.txt"/)
    assert.equal((await get(new URL(url).pathname + '/')).status, url === origin + '/' ? 404 : 301)
    assert.equal(
      (await get(new URL(schema['@graph'][1].image).pathname)).headers.get('content-type'),
      'image/jpeg',
    )
  }
})

test('the load balancer lets every page, file and chart through', async () => {
  const config = await readFile('infra/gcp/edge.tf', 'utf8')
  const allowed = new RegExp(config.match(/request\.path\.matches\('([^']+)'\)/)[1])
  const pages = Object.keys(files).map((key) => (key === 'index.html' ? '/' : '/' + key))
  const charts = listed.flatMap((symbol) =>
    frameKeys.flatMap((frame) => [historyPath(symbol, frame), historyPath(symbol, frame, 1234)]),
  )
  for (const path of [
    ...pages,
    ...charts,
    '/app',
    '/favicon.ico',
    '/wyklo-home.0123abcd.jpg',
    '/api/prices',
    '/chart/SOL/1h/candles_slow~tqg3bd_72a5',
    '/chart/SOL/1h/candles_slow~tqg3bd_72a5.0123abcd.jpg',
  ])
    assert.match(path, allowed)
  for (const path of ['/.env', '/api/trade', '/markets/', '/room/', '/api/candles/SOL/1D/x'])
    assert.doesNotMatch(path, allowed)
})

test('the notices name the version of every package they cover', async () => {
  const { packages } = JSON.parse(await readFile('package-lock.json', 'utf8'))
  const notices = await readFile('public/third-party.txt', 'utf8')
  const named = [...notices.matchAll(/^(@?[a-z][\w./-]*) (\d+\.\d+\.\d+)$/gm)]
  assert.ok(named.length > 5)
  for (const [, name, version] of named)
    assert.equal(packages['node_modules/' + name].version, version, name)
})

test('a reader without JavaScript gets the full list of markets and tools from the homepage and llms.txt', async () => {
  const home = await readFile('src/home/index.html', 'utf8')
  assert.match(renderHome(home, true), /id="vault"/)
  const source = renderHome(home, false)
  assert.doesNotMatch(source, /vault/i)
  const built = { 'app.html': ['', ''], 'index.html': ['text/html', source] }
  discover(built, 'home.css', origin)
  const guide = built['llms.txt'][1]
  for (const symbol of listed) assert.ok(guide.includes(`/markets/${symbol.toLowerCase()})`), symbol)
  const paperOnly = listed.filter((s) => !assets[s].stock && !tradable(s))
  for (const page of [built['index.html'][1], guide]) {
    for (const symbol of paperOnly) assert.match(page, new RegExp(symbol + '[^.]* paper only'))
    for (const fact of [
      ...listed.filter((s) => !assets[s].stock),
      'NVDA',
      ...Object.values(studies).map(([name]) => name),
      'MIT',
      'beta',
      '$10,000',
    ])
      assert.ok(page.includes(fact), fact)
  }
  assert.doesNotMatch(built['index.html'][1], /<!--/)
  // Many agents only see the text and links in the body, never the head.
  assert.match(built['index.html'][1].split('<body>')[1], /<a href="\/llms\.txt"/)
  const [, symbol, frame] = guide.match(/For example, \S+\/chart\/(\w+)\/(\w+)/)
  assert.ok(parseChart(symbol + ':' + frame))
})

test('an unknown address answers 404 with a page that leads back to the charts', async () => {
  for (const path of ['/nope', '/markets/nope', '/room/UNKNOWN/15m', '/' + missingPage]) {
    const response = await get(path)
    assert.equal(response.status, 404, path)
    assert.equal(response.headers.get('content-type'), 'text/html')
    const page = await response.text()
    assert.match(page, /<a class="start" href="\/app">/)
    assert.doesNotMatch(page, /rel="canonical"/)
    // The page answers at any depth, so relative links would break.
    assert.doesNotMatch(page, /(href|src)="(?!\/)/)
  }
  assert.equal(await (await get('/api/nope')).text(), '')
})

test('the legal pages name who runs the site and every company a visitor reaches', async () => {
  const text = async (path) => (await get(path)).text()
  for (const path of ['/terms', '/privacy', '/risks']) {
    const page = await text(path)
    assert.match(page, /Last updated [A-Z][a-z]+ \d+, \d{4}</)
    for (const [, target] of page.matchAll(/href="\/([a-z][a-z-]*)"/g))
      assert.equal((await get('/' + target)).status, 200, path + ' links to ' + target)
    assert.ok((await text('/charts')).includes(`href="${path}"`))
  }
  for (const path of ['/terms', '/privacy']) assert.match(await text(path), /href="mailto:[^"@]+@[^"]+"/)
  const privacy = await text('/privacy')
  for (const name of ['Google Cloud', 'Cloudflare', 'Jupiter', 'Helius', 'Birdeye'])
    assert.ok(privacy.includes(name), name)
})

test('public copy says markets without naming a chain', async () => {
  const home = await readFile('src/home/index.html', 'utf8')
  for (const [, page] of [['', home], ...Object.values(files)])
    assert.doesNotMatch(page, /solana\s+(market|chart)/i)
})

test('titles and link previews present a charting platform, not a crypto one', async () => {
  for (const path of [
    '/',
    '/app',
    '/charts',
    '/paper-trading',
    '/chart-rooms',
    ...listed.map(marketPath),
  ]) {
    const [head] = (await (await get(path)).text()).split('</head>')
    assert.doesNotMatch(head, /crypto/i, path)
  }
})

test('a shared chart opens the app and previews as its market', async () => {
  for (const symbol of symbols)
    for (const frame of frameKeys) {
      const path = chartLink({ symbol, frame })
      const html = await (await get(path)).text()
      assert.ok(html.includes('src="/app.js"'))
      assert.ok(html.includes(`<title>${symbol}/USD · ${frame} chart | Wyklo</title>`))
      assert.ok(html.includes(`property="og:url" content="${origin + path}"`))
      const home = listed.includes(symbol) ? marketPath(symbol) : '/app'
      assert.ok(html.includes(`rel="canonical" href="${origin + home}"`))
      const image = new URL(html.match(/property="og:image" content="([^"]+)"/)[1])
      assert.equal((await get(image.pathname)).headers.get('content-type'), 'image/jpeg')
    }
  const shared = await get('/chart/SOL/1h/candles_slow~tqg3bd_72a5')
  assert.equal(shared.headers.get('x-robots-tag'), 'noindex')
  assert.equal(await shared.text(), await (await get('/chart/SOL/1h')).text())
  for (const path of ['/chart/SOL/2m', '/chart/UNKNOWN/15m', '/chart/SOL'])
    assert.equal((await get(path)).status, 404)
})

test('text files say they are UTF-8, so agents read every character', async () => {
  for (const path of ['/llms.txt', '/robots.txt'])
    assert.equal((await get(path)).headers.get('content-type'), 'text/plain; charset=utf-8')
})

test('every invite has a distinct static preview without reading room state or reflecting inputs', async () => {
  const images = new Set()
  for (const symbol of symbols)
    for (const frame of frameKeys) {
      const path = roomPath(symbol, frame)
      const res = await get(path + '?name=private_value#room=private_value')
      assert.equal(res.headers.get('x-robots-tag'), 'noindex')
      const html = await res.text()
      assert.ok(html.includes(symbol + '/USD · ' + frame))
      assert.ok(html.includes('src="/app.js"'))
      assert.doesNotMatch(html, /private_value|application\/ld\+json/)
      const url = new URL(html.match(/property="og:image" content="([^"]+)"/)[1])
      assert.equal(url.origin, origin)
      images.add(Buffer.from(await (await get(url.pathname)).arrayBuffer()).toString('base64'))
    }
  assert.equal(images.size, symbols.length * frameKeys.length)
  assert.equal((await get('/room/SOL/2m')).status, 404)
  assert.equal((await get('/room/UNKNOWN/15m')).status, 404)
})

test('every market has its own page, linked from the homepage and sitemap', async () => {
  const sitemap = files['sitemap.xml'][1]
  const titles = new Set()
  for (const symbol of listed) {
    const path = marketPath(symbol)
    const page = await (await get(path)).text()
    assert.ok(page.includes(`<code>${assets[symbol].mint}</code><button id="copy"`))
    assert.ok(page.includes(`href="/app#chart=${symbol}:15m"`))
    assert.ok(page.includes('<!--quote-->'))
    assert.ok(sitemap.includes(`<loc>${origin}${path}</loc>`))
    titles.add(page.match(/<title>(.*?)<\/title>/)[1])
  }
  assert.equal(titles.size, listed.length)
  assert.ok(!sitemap.includes(marketPath('BONK')))
})
