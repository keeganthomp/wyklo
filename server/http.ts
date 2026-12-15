import { createServer, type IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import type { RuntimeEnv, Lifetime } from '../worker/env.ts'

interface App {
  fetch(request: Request, env: RuntimeEnv, ctx: Lifetime): Promise<Response>
}

const compress = promisify(gzip)
const security = {
  'content-security-policy': [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob:",
    "connect-src 'self' https://api.jup.ag https://datapi.jup.ag",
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
}

function requestFrom(req: IncomingMessage, trustedEdge: boolean, shared: boolean) {
  const { host } = req.headers
  if (!host || !/^[a-z0-9.[\]:-]+$/i.test(host) || !req.url?.startsWith('/')) throw Error()
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
  const origin = new URL((local ? 'http://' : 'https://') + host)
  const url = new URL(req.url, origin)
  if (url.origin !== origin.origin) throw Error()
  url.search = url.hash = ''
  const headers = new Headers()
  for (const key of ['content-type', 'content-length', 'content-encoding', 'origin', 'sec-fetch-site']) {
    const value = req.headers[key]
    if (typeof value === 'string') headers.set(key, value)
  }
  if (url.pathname === '/api/room' && !shared) {
    // Only the public deployment's load balancer sets this header. Never parse forwarded chains.
    const ip = trustedEdge ? req.headers['x-wyklo-client-ip'] : req.socket.remoteAddress
    if (typeof ip === 'string' && isIP(ip)) headers.set('cf-connecting-ip', ip)
    else if (trustedEdge) throw Error()
  }
  if (url.pathname === '/api/trade' && req.headers.authorization)
    headers.set('authorization', req.headers.authorization)
  const init: RequestInit & { duplex: 'half' } = { method: req.method, headers, duplex: 'half' }
  if (req.method === 'POST')
    init.body = Readable.toWeb(req, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>
  return { request: new Request(url, init), path: url.pathname }
}

function acceptsGzip(value = '') {
  return value.split(',').some((part) => {
    const [name, quality = '1'] = part
      .trim()
      .toLowerCase()
      .split(/\s*;\s*q\s*=\s*/)
    return name === 'gzip' && Number(quality) > 0
  })
}

export function createAppServer(
  worker: App,
  env: RuntimeEnv,
  { liveTrading: requested = false, trustedEdge = false } = {},
) {
  const liveTrading = requested && !('rooms' in env)
  // Direct Cloud Run has no trusted client-IP header. Apply the shared
  // admission pool rather than keying quotas by a proxy or a supplied header.
  const shared = 'rooms' in env && !trustedEdge
  const locked = 'rooms' in env
  const meta =
    '<meta name="wyklo-paper-only" content="true">' +
    (locked ? '<meta name="wyklo-locked-rooms" content="true">' : '')
  // Limit work before reading a body or compressing a response. Separate API
  // and static budgets keep a room spike from also blocking the chart bundle.
  const available = { api: 0, assets: 0 }
  // Only successful, immutable-in-process static paths can populate this cache.
  const compressed = new Map<string, { origin: string; body: Buffer }>()
  return createServer({ headersTimeout: 10000, requestTimeout: 15000 }, async (req, res) => {
    for (const [key, value] of Object.entries(security)) res.setHeader(key, value)
    res.setHeader('cache-control', 'no-store')
    function stop(code: number) {
      res.shouldKeepAlive = false
      res.writeHead(code).end()
    }
    let parsed
    try {
      parsed = requestFrom(req, trustedEdge, shared)
    } catch {
      return stop(400)
    }
    const { request, path } = parsed
    if (request.url.startsWith('https:')) res.setHeader('strict-transport-security', 'max-age=31536000')
    const read = req.method === 'GET' || req.method === 'HEAD'
    if (path === '/healthz') {
      if (!read) return stop(405)
      res.writeHead(200).end('ok')
      return
    }
    if (!liveTrading && path === '/api/trade') return stop(403)
    if (locked) {
      const room = path === '/api/room'
      if (room && request.headers.get('origin') !== new URL(request.url).origin) return stop(403)
      const pool = room ? 'api' : 'assets'
      const now = Date.now()
      if (available[pool] >= now + 1000) {
        res.setHeader('retry-after', '1')
        return stop(429)
      }
      available[pool] = Math.max(available[pool], now) + (room ? 6 : 3)
    }

    // Request-based Cloud Run can suspend CPU as soon as the response ends.
    const tasks: Promise<unknown>[] = []
    const ctx: Lifetime = { waitUntil: (p) => tasks.push(p.catch(() => undefined)) }
    try {
      let response
      try {
        response = await worker.fetch(request, env, ctx)
      } finally {
        while (tasks.length) await Promise.all(tasks.splice(0))
      }
      if (!req.complete) res.shouldKeepAlive = false
      if (res.destroyed) return
      const headers = response.headers
      const cacheable =
        read &&
        response.status === 200 &&
        !path.startsWith('/api/') &&
        !headers.get('cache-control')?.includes('no-store') &&
        !/^(font|image)\//.test(headers.get('content-type') ?? '')
      if (cacheable) res.setHeader('vary', 'Accept-Encoding')
      const zipped = cacheable && acceptsGzip(req.headers['accept-encoding'])
      const origin = new URL(request.url).origin
      const entry = zipped ? compressed.get(path) : undefined
      let body = entry?.origin === origin ? entry.body : undefined
      let encoded = !!body
      if (!body) {
        if (!liveTrading && (path === '/app' || path === '/app.html' || path.startsWith('/room/'))) {
          const page = await response.text()
          body = Buffer.from(page.replace('<head>', '<head>' + meta))
        } else body = Buffer.from(await response.arrayBuffer())
        if (zipped && body.length >= 1024) {
          body = await compress(body)
          compressed.set(path, { origin, body })
          encoded = true
        }
      }
      if (encoded) res.setHeader('content-encoding', 'gzip')
      res.setHeader('content-length', body.length)
      res.writeHead(response.status, Object.fromEntries(headers))
      res.end(body)
    } catch {
      if (!res.headersSent) stop(503)
      else res.destroy()
    }
  })
}
