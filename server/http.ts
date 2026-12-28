import { createServer, type IncomingMessage } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { RuntimeEnv, Lifetime } from './env.ts'
import type { alertApi } from './alerts/api.ts'
import type { feedbackApi } from './feedback.ts'
import { accountBudget } from './trading/account-spending.ts'
import { allowances, deadlines, occupancy, payOff, waitFor } from './shared/allowances.ts'
import { sha256 } from './shared/hash.ts'
import type { History } from './market/history.ts'
import { marketRoutes, type MarketData } from './market/routes.ts'
import { drawHome, marketQuote } from './market/page.ts'
import { previews, withPreview } from './market/preview.ts'
import { marketPath, symbols } from '../src/market/assets.ts'
import { encodeHistory, firstChart } from '../src/market/feed.ts'
import { frames, latestCandle } from '../src/market/timeline.ts'
import { traffic } from '../src/shared/limits.ts'
import { apiOrigin, chartAddress, isAppPath, siteOrigin } from '../src/shared/hosts.ts'

interface App {
  fetch(request: Request, env: RuntimeEnv, ctx: Lifetime): Promise<Response>
}

const compress = promisify(gzip)
const quoted = new Map(symbols.map((symbol) => [marketPath(symbol), symbol]))
const quoteWaitMs = 2000
// The homepage has to feel instant, so it waits less.
const homeWaitMs = 250
const security = (connect: string[]) => ({
  'content-security-policy': [
    "default-src 'self'",
    // Cloudflare adds its cookie-free analytics script to pages it serves.
    "script-src 'self' https://static.cloudflareinsights.com",
    "style-src 'self' 'unsafe-inline'",
    // Wallets draw their own icons, and send them as data.
    "img-src 'self' blob: data:",
    `connect-src 'self' ${[apiOrigin, 'https://api.jup.ag', ...connect].join(' ')}`,
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
})

function requestUrl(req: IncomingMessage) {
  const { host } = req.headers
  if (!host || !/^[a-z0-9.[\]:-]+$/i.test(host) || !req.url?.startsWith('/')) throw Error()
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
  const origin = new URL((local ? 'http://' : 'https://') + host)
  const url = new URL(req.url, origin)
  if (url.origin !== origin.origin) throw Error()
  url.search = url.hash = ''
  return url
}

// Cloudflare sets the address, so read it only once a request has proved it came that
// way. One IPv6 customer can hold a whole /56, so count everyone in it together.
function networkOf(req: IncomingMessage) {
  const address = String(req.headers['cf-connecting-ip'] ?? '')
  if (!address.includes(':')) return address
  const [a, b, c, d] = address.split('::')[0].split(':').concat('0', '0', '0', '0')
  return [a, b, c, d.padStart(4, '0').slice(0, 2)].join(':')
}

// Cloudflare names the country too, with the same proof.
const countryOf = (req: IncomingMessage) => String(req.headers['cf-ipcountry'] ?? '')

function requestFrom(req: IncomingMessage, url: URL) {
  const headers = new Headers()
  for (const key of ['content-type', 'content-length', 'content-encoding', 'origin', 'sec-fetch-site']) {
    const value = req.headers[key]
    if (typeof value === 'string') headers.set(key, value)
  }
  if (url.pathname === '/api/alerts' && req.headers.authorization)
    headers.set('authorization', req.headers.authorization)
  const init: RequestInit & { duplex: 'half' } = { method: req.method, headers, duplex: 'half' }
  if (req.method === 'POST')
    init.body = Readable.toWeb(req, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>
  return new Request(url, init)
}

function acceptsGzip(value = '') {
  return value.split(',').some((part) => {
    const [name, weight = 'q=1'] = part.toLowerCase().split(';')
    const [key, quality] = weight.split('=')
    return name.trim() === 'gzip' && key.trim() === 'q' && Number(quality) > 0
  })
}

export function createAppServer(
  app: App,
  env: RuntimeEnv,
  {
    edgeKey,
    network: only,
    country: home,
    alerts,
    feedback,
    market,
    connect = [],
  }: {
    // Only Cloudflare and the release check know this. Anyone else has gone around it.
    edgeKey?: string
    // Without an edge every visitor looks alike. Naming them lets one machine test rooms.
    network?: string
    // Where everyone is, when there is no edge to say.
    country?: string
    alerts?: ReturnType<typeof alertApi>
    feedback?: ReturnType<typeof feedbackApi>
    market?: MarketData
    // Other sites that pages may talk to.
    connect?: string[]
  } = {},
) {
  const always = Object.entries(security(connect))
  const serveMarket = market && marketRoutes(market)
  const cards =
    market &&
    previews(market, (path) => app.fetch(new Request(siteOrigin + path), {}, { waitUntil: () => {} }))
  const edge = edgeKey ? sha256(edgeKey) : undefined
  // The page still stands without its figures, so never hold it up for a slow provider.
  async function quote(path: string) {
    const symbol = quoted.get(path)
    if (!market || !symbol) return ''
    const late = wait(quoteWaitMs, undefined, { ref: false })
    const history = await Promise.race([market.history.read(symbol, '1D').catch(() => undefined), late])
    return history ? marketQuote(symbol, history) : ''
  }
  // After a quiet spell the newest candles are missing, and would shift the chart as they arrived.
  // The homepage waits a moment for them. The app asks for them itself, so it only starts the read.
  async function pageChart({ history }: MarketData, waitMs: number) {
    const { symbol, frame } = firstChart
    const kept = history.held(symbol, frame)
    if (kept && kept.bars.at(-1)![0] >= latestCandle(Date.now() / 1000, frames[frame])) return kept
    const late = wait(waitMs, kept, { ref: false })
    return Promise.race([history.read(symbol, frame).catch(() => kept), late])
  }
  const { rooms, trading } = env
  const hasRooms = !!rooms
  const liveTrading = !!trading
  // Anyone can write in, so take nothing without knowing whose allowance it uses.
  const knowsNetwork = !!(edgeKey || only)
  const hasFeedback = hasRooms && !!feedback && knowsNetwork
  const hasAlerts = hasRooms && !!alerts && knowsNetwork
  const budget = accountBudget()
  // Rooms and covered accounts charge what they cost to the visitor's network.
  const envFor = (network?: string, country?: string): RuntimeEnv => ({
    rooms: rooms && ((body) => rooms(body, network)),
    trading: trading && {
      ...trading,
      country,
      solPrice: market?.prices.price('SOL'),
      opens: network ? (address, take) => budget.opens(network, address, take) : undefined,
    },
  })
  const meta =
    (liveTrading ? '' : '<meta name="wyklo-paper-only" content="true">') +
    (trading?.sponsor ? '<meta name="wyklo-covers-fees" content="true">' : '') +
    (hasRooms ? '<meta name="wyklo-locked-rooms" content="true">' : '') +
    (hasAlerts ? '<meta name="wyklo-alerts-key" content="' + alerts.key + '">' : '') +
    (hasFeedback ? '<meta name="wyklo-feedback" content="true">' : '')
  // Limit work before reading a body or compressing a response. Separate API
  // and static budgets keep a room spike from also blocking the chart bundle.
  const paid = { rooms: 0, alerts: 0, orders: 0, pages: 0 }
  let downloaded = 0
  function admit(pool: keyof typeof paid) {
    const now = Date.now()
    if (waitFor(now, paid[pool], traffic[pool]) > 0) return false
    paid[pool] = payOff(now, paid[pool], traffic[pool])
    return true
  }
  const downloads = deadlines(4096)
  function admitDownload(bytes: number, network?: string) {
    const now = Date.now()
    const latest = now + traffic.pageBurstSeconds * 1000
    const next = Math.max(now, downloaded) + (bytes * 1000) / traffic.pageBytesPerSecond
    if (next > latest) return false
    if (network) {
      const own = downloads.next(network, now) + (bytes * 1000) / traffic.networkBytesPerSecond
      if (own > latest) return false
      downloads.set(network, own)
    }
    downloaded = next
    return true
  }
  // One network cannot spend everyone's allowance.
  const takeRoom = allowances(4096)
  const takePage = allowances(4096)
  const takeOrder = allowances(4096)
  const visiting = occupancy()
  // Keep headroom for chart loads, even when rooms are waiting on slow request
  // bodies or storage.
  let activeRooms = 0
  let activeAlerts = 0
  let activeOrders = 0
  // Only successful static paths can populate this cache. The app page also carries the
  // first chart, so it is made again whenever that changes.
  const compressed = new Map<
    string,
    { origin: string; body: Buffer; chart?: History; early: boolean; card?: string }
  >()
  const timeouts = { headersTimeout: 10000, requestTimeout: 15000, connectionsCheckingInterval: 1000 }
  return createServer(timeouts, async (req, res) => {
    for (const [key, value] of always) res.setHeader(key, value)
    res.setHeader('cache-control', 'no-store')
    function stop(code: number) {
      if (code === 429) res.setHeader('retry-after', '1')
      res.shouldKeepAlive = false
      res.writeHead(code).end()
    }
    let url
    try {
      url = requestUrl(req)
    } catch {
      return stop(400)
    }
    const path = url.pathname
    if (url.protocol === 'https:') res.setHeader('strict-transport-security', 'max-age=31536000')
    const network = edge ? networkOf(req) : only
    const country = edge ? countryOf(req) : home
    if (edge && path !== '/healthz') {
      const given = req.headers['x-wyklo-edge']
      if (typeof given !== 'string' || !timingSafeEqual(sha256(given), edge)) return stop(403)
    }
    if (url.origin === apiOrigin && path !== '/healthz') {
      if (!path.startsWith('/api/')) return stop(404)
      res.setHeader('vary', 'Origin')
      if (req.headers.origin !== siteOrigin) return stop(403)
      res.setHeader('access-control-allow-origin', siteOrigin)
      res.setHeader('access-control-expose-headers', 'Retry-After')
      res.setHeader('cross-origin-resource-policy', 'same-site')
      if (req.method === 'OPTIONS') {
        res.setHeader('access-control-allow-methods', 'GET, POST')
        res.setHeader('access-control-allow-headers', 'Authorization, Content-Type')
        res.setHeader('access-control-max-age', '7200')
        res.writeHead(204).end()
        return
      }
      // Our own pages passed the only cross-origin check. Later guards see one origin.
      url = new URL(path, siteOrigin)
      req.headers['sec-fetch-site'] = 'same-origin'
    }
    const { origin } = url
    const read = req.method === 'GET' || req.method === 'HEAD'
    if (path === '/healthz') {
      if (!read) return stop(405)
      res.writeHead(200).end('ok')
      return
    }
    if (serveMarket?.(req, res, path, network)) return
    if (!liveTrading && path === '/api/trade') return stop(403)
    if (!hasRooms && path === '/api/room') return stop(403)
    const room = hasRooms && path === '/api/room'
    const alert = path === '/api/alerts'
    if (alert && !(hasAlerts && network)) return stop(404)
    const note = path === '/api/feedback'
    if (note && !(hasFeedback && network)) return stop(404)
    const order = path === '/api/trade'
    if (order) {
      if (req.headers.origin !== origin) return stop(403)
      if (req.method !== 'POST') return stop(405)
      if (
        activeOrders >= traffic.openOrders ||
        (network && takeOrder(network, traffic.networkOrders) > 0) ||
        !admit('orders')
      )
        return stop(429)
    } else if (room || alert || note) {
      if (req.headers.origin !== origin) return stop(403)
      if (req.method !== 'POST') return stop(405)
      if (
        activeRooms + activeAlerts >= traffic.openRequests ||
        (network &&
          (visiting.count(network) >= traffic.networkOpenRooms ||
            takeRoom(network, traffic.networkRooms) > 0))
      )
        return stop(429)
      if (alert ? activeAlerts >= traffic.openAlerts || !admit('alerts') : !admit('rooms'))
        return stop(429)
    } else if (hasRooms) {
      if (!read) return stop(405)
      if (network && takePage(network, traffic.networkPages) > 0) return stop(429)
      if (!admit('pages')) return stop(429)
    }
    // Only allocate a streaming request once it has passed admission.
    let request
    try {
      request = requestFrom(req, url)
    } catch {
      return stop(400)
    }

    // Request-based Cloud Run can suspend CPU as soon as the response ends.
    const tasks: Promise<unknown>[] = []
    const ctx: Lifetime = { waitUntil: (p) => tasks.push(p.catch(() => undefined)) }
    const leave = room || alert || note ? visiting.enter(network ?? '') : undefined
    if (room || note) activeRooms++
    if (alert) activeAlerts++
    if (order) activeOrders++
    try {
      let response
      try {
        response = alert
          ? await alerts!.handle(request, network!)
          : note
            ? await feedback!(request, network!)
            : await ((read && cards?.picture(path, network)) ||
                app.fetch(request, envFor(network, country), ctx))
      } finally {
        while (tasks.length) await Promise.all(tasks.splice(0))
      }
      if (!req.complete) res.shouldKeepAlive = false
      if (res.destroyed) return
      const headers = response.headers
      const isImage = headers.get('content-type')?.startsWith('image/')
      // Chat apps and sites embed link previews from their own pages.
      if (isImage) res.setHeader('cross-origin-resource-policy', 'cross-origin')
      const cacheable =
        read &&
        response.status === 200 &&
        !path.startsWith('/api/') &&
        !headers.get('cache-control')?.includes('no-store') &&
        !/^(font|image)\//.test(headers.get('content-type') ?? '')
      if (cacheable) res.setHeader('vary', 'Accept-Encoding')
      const zipped = cacheable && acceptsGzip(req.headers['accept-encoding'])
      const isApp = !isImage && (isAppPath(path) || path === '/app.html')
      const isHome = path === '/'
      const chart =
        market && (isHome || isApp) ? await pageChart(market, isHome ? homeWaitMs : 0) : undefined
      // The app shows a chart that is past due, and reads it again right away.
      const early = isApp && !market?.history.held(firstChart.symbol, firstChart.frame, true)
      const card = cacheable ? cards?.offer(path, network) : undefined
      const entry = zipped ? compressed.get(path) : undefined
      const kept =
        entry?.origin === origin && entry.chart === chart && entry.early === early && entry.card === card
      let body = kept ? entry.body : undefined
      let encoded = !!body
      if (!body) {
        if (isApp || chart) {
          let page = await response.text()
          if (isApp && meta) page = page.replace('<head>', '<head>' + meta)
          if (isHome && chart) page = drawHome(page, chart)
          // Send a new visitor's first chart along if there is one. The early request for a newer
          // copy must match the URL the script asks for.
          if (chart)
            page = page.replace(
              '</body>',
              `<script type="application/json" id="firstChart">${encodeHistory(chart)}</script></body>`,
            )
          if (!early) page = page.replace(/<link rel="preload" as="fetch"[^>]+>/, '')
          else if (origin === siteOrigin) page = page.replace('href="/api/', `href="${apiOrigin}/api/`)
          body = Buffer.from(card ? withPreview(page, card) : page)
        } else if (quoted.has(path) && response.status === 200) {
          const figures = await quote(path)
          const page = (await response.text()).replace('<!--quote-->', () => figures)
          body = Buffer.from(card ? withPreview(page, card) : page)
        } else body = Buffer.from(await response.arrayBuffer())
        if (zipped && body.length >= 1024) {
          body = await compress(body)
          // Every shared chart has its own address, so keeping them would never end.
          if (!quoted.has(path) && !chartAddress(path)?.snapshot)
            compressed.set(path, { origin, body, chart, early, card })
          encoded = true
        }
      }
      // Budget the actual static payload after compression. Two seconds of
      // burst capacity let simultaneous cold page loads through.
      if (hasRooms && req.method === 'GET' && response.status === 200) {
        if (!admitDownload(body.length, network)) return stop(429)
      }
      if (encoded) res.setHeader('content-encoding', 'gzip')
      res.setHeader('content-length', body.length)
      res.writeHead(response.status, Object.fromEntries(headers))
      res.end(body)
    } catch {
      if (!res.headersSent) stop(503)
      else res.destroy()
    } finally {
      leave?.()
      if (room || note) activeRooms--
      if (alert) activeAlerts--
      if (order) activeOrders--
    }
  })
}
