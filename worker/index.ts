import { fromBase64 } from '../src/shared/bytes.ts'
import { isObject } from '../src/shared/checks.ts'
import { missingPage } from '../src/shared/hosts.ts'
import type { RuntimeEnv, Lifetime } from './env.ts'
import { isJson, readJson } from './json.ts'
import { trade } from './trading.ts'

declare const __FILES__: Record<string, [string, string]>
const files = __FILES__

// Only build-time keys reach this cache. Each Response copies the decoded bytes.
const binaries = new Map<string, Uint8Array<ArrayBuffer>>()
function binary(key: string, data: string) {
  const cached = binaries.get(key)
  if (cached) return cached
  const bytes = fromBase64(data)
  binaries.set(key, bytes)
  return bytes
}

async function input(request: Request) {
  const data = await readJson(request, 64000)
  if (!isObject(data) || Array.isArray(data)) throw new Response(null, { status: 400 })
  return data as Record<string, unknown>
}

export default {
  async fetch(request: Request, env: RuntimeEnv, ctx: Lifetime) {
    const url = new URL(request.url)
    const trading = url.pathname === '/api/trade'
    if (trading || url.pathname === '/api/room') {
      if (!(trading ? env.trading : env.rooms)) return new Response(null, { status: 403 })
      const site = request.headers.get('sec-fetch-site')
      const origin = request.headers.get('origin')
      if ((site && site !== 'same-origin') || (origin && origin !== url.origin))
        return new Response(null, { status: 403 })
      if (request.method !== 'POST') return new Response(null, { status: 405 })
      if (!isJson(request.headers)) return new Response(null, { status: 415 })
      try {
        const data = await input(request)
        const result = trading ? await trade(env.trading!, data, ctx) : await env.rooms!(data)
        return Response.json(result, { headers: { 'cache-control': 'no-store' } })
      } catch (e) {
        if (e instanceof Response) return e
        return new Response(trading ? 'Trading unavailable.' : 'Room unavailable. Try again.', {
          status: 503,
        })
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
    // An image's address carries its version. See `versioned` in scripts/discovery.ts.
    const path = url.pathname.replace(/\.[0-9a-f]{8}(\.(?:svg|png|jpg))$/, '$1')
    const key = path === '/' ? 'index.html' : path === '/app' ? 'app.html' : path.slice(1)
    // Only known pages redirect, so the target can never leave this site.
    const bare = key.slice(0, -1)
    if (key.endsWith('/') && (bare === 'app' || Object.hasOwn(files, bare)))
      return new Response(null, { status: 301, headers: { location: '/' + bare } })
    if (!Object.hasOwn(files, key) || key === missingPage) {
      if (key.startsWith('api/')) return new Response(null, { status: 404 })
      const [type, data] = files[missingPage]
      return new Response(data, { status: 404, headers: { 'content-type': type } })
    }
    const [type, data] = files[key]
    const cache = /-[A-Z0-9]{8}\.(css|js)$/.test(key)
      ? 'public,max-age=31536000,immutable'
      : type === 'text/html' || key === 'alert-worker.js' || key === 'manifest.webmanifest'
        ? 'no-cache'
        : key.endsWith('.json')
          ? 'public,max-age=300'
          : 'public,max-age=86400'
    const invite = key.startsWith('room/')
    // These hold only the tags for a link preview. The page itself is the app.
    const page =
      invite || key.startsWith('chart/')
        ? files['app.html'][1].replace(/<!--meta-->.*?<!--\/meta-->/s, () => data)
        : data
    const content = /\.(woff2|jpg|png|ico)$/.test(key) ? binary(key, data) : page
    return new Response(content, {
      headers: {
        'content-type': type,
        'cache-control': cache,
        ...(invite ? { 'x-robots-tag': 'noindex' } : {}),
        'referrer-policy': 'no-referrer',
      },
    })
  },
}
