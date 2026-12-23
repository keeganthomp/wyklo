import type { RuntimeEnv, Lifetime } from './env.ts'
import { trade } from './trading.ts'
import { roomGate, source } from './room-gate.ts'
import { roomRequest } from './rooms.ts'

declare const __FILES__: Record<string, [string, string]>
const files = __FILES__

// Only build-time keys reach this cache. Each Response copies the decoded bytes.
const binaries = new Map<string, Uint8Array<ArrayBuffer>>()
function binary(key: string, data: string) {
  const cached = binaries.get(key)
  if (cached) return cached
  const raw = atob(data)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  binaries.set(key, bytes)
  return bytes
}

const maxBytes = 64000
async function input(request: Request) {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new Response(null, { status: 413 })
  const reader = request.body?.getReader()
  if (!reader) throw new Response(null, { status: 400 })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0,
    text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new Response(null, { status: 413 })
      text += decoder.decode(value, { stream: true })
    }
    const data = JSON.parse(text + decoder.decode())
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
    return data as Record<string, unknown>
  } catch (e) {
    if (e instanceof Response) throw e
    throw new Response(null, { status: 400 })
  } finally {
    reader.releaseLock()
  }
}

export default {
  async fetch(request: Request, env: RuntimeEnv, ctx: Lifetime) {
    const url = new URL(request.url)
    const trading = url.pathname === '/api/trade'
    if (trading && 'rooms' in env) return new Response(null, { status: 403 })
    if (trading || url.pathname === '/api/room') {
      const site = request.headers.get('sec-fetch-site')
      const origin = request.headers.get('origin')
      if ((site && site !== 'same-origin') || (origin && origin !== url.origin))
        return new Response(null, { status: 403 })
      if (request.method !== 'POST') return new Response(null, { status: 405 })
      if (
        !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '') ||
        request.headers.has('content-encoding')
      )
        return new Response(null, { status: 415 })
      try {
        const key = trading ? '' : source(request)
        const data = await input(request)
        return Response.json(
          'rooms' in env
            ? await env.rooms(data, key)
            : trading
              ? await trade(env, data, request.headers.get('authorization'), ctx)
              : await roomRequest(env.DB, data, await roomGate(key, data)),
          {
            headers: { 'cache-control': 'no-store' },
          },
        )
      } catch (e) {
        if (e instanceof Response) return e
        return new Response(trading ? 'Trading unavailable.' : 'Room unavailable. Try again.', {
          status: 503,
        })
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
    const key =
      url.pathname === '/' ? 'index.html' : url.pathname === '/app' ? 'app.html' : url.pathname.slice(1)
    // Only known pages redirect, so the target can never leave this site.
    const bare = key.slice(0, -1)
    if (key.endsWith('/') && (bare === 'app' || Object.hasOwn(files, bare)))
      return new Response(null, { status: 301, headers: { location: '/' + bare } })
    if (!Object.hasOwn(files, key)) return new Response('Not found', { status: 404 })
    const [type, data] = files[key]
    const cache = /-[A-Z0-9]{8}\.(css|js)$/.test(key)
      ? 'public,max-age=31536000,immutable'
      : type === 'text/html' || key === 'alert-worker.js' || key === 'manifest.webmanifest'
        ? 'no-cache'
        : key.endsWith('.json')
          ? 'public,max-age=300'
          : 'public,max-age=86400'
    const invite = key.startsWith('room/')
    const page = invite ? files['app.html'][1].replace(/<!--meta-->.*?<!--\/meta-->/s, () => data) : data
    const content = /\.(woff2|jpg|png)$/.test(key) ? binary(key, data) : page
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
