import type { Env, Lifetime } from './env.ts'
import { trade } from './trading.ts'
import { roomRequest } from './rooms.ts'

declare const __FILES__: Record<string, [string, string]>
const files = __FILES__
export default {
  async fetch(request: Request, env: Env, ctx: Lifetime) {
    const url = new URL(request.url)
    const trading = url.pathname === '/api/trade'
    if (trading || url.pathname === '/api/room') {
      if (trading && request.headers.get('sec-fetch-site') === 'cross-site')
        return new Response(null, { status: 403 })
      if (
        request.method !== 'POST' ||
        !request.headers.get('content-type')?.startsWith('application/json')
      )
        return new Response(null, { status: 405 })
      if (Number(request.headers.get('content-length')) > 64000)
        return new Response(null, { status: 413 })
      try {
        const data = await request.text()
        if (data.length > 64000) return new Response(null, { status: 413 })
        return Response.json(
          trading
            ? await trade(env, JSON.parse(data), request.headers.get('authorization'), ctx)
            : await roomRequest(env.DB, JSON.parse(data)),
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
    const key = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    if (!Object.hasOwn(files, key)) return new Response('Not found', { status: 404 })
    const [type, data] = files[key]
    const cache = /-[A-Z0-9]{8}\.(css|js)$/.test(key)
      ? 'public,max-age=31536000,immutable'
      : key.endsWith('.html')
        ? 'no-cache'
        : key.endsWith('.json')
          ? 'public,max-age=300'
          : 'public,max-age=86400'
    const content = key.endsWith('.woff2') ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data
    return new Response(content, {
      headers: {
        'content-type': type,
        'cache-control': cache,
        'referrer-policy': 'no-referrer',
      },
    })
  },
}
