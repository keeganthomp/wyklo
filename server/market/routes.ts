import type { IncomingMessage, ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { isTicker } from '../../src/market/assets.ts'
import { isFrame } from '../../src/market/timeline.ts'
import { traffic } from '../../src/shared/limits.ts'
import { encodeHistory } from '../../src/market/feed.ts'
import { occupancy } from '../allowances.ts'
import type { History, historyCache } from './history.ts'
import type { priceHub } from './prices.ts'

export interface MarketData {
  prices: ReturnType<typeof priceHub>
  history: ReturnType<typeof historyCache>
}
const compress = promisify(gzip)
const maxBacklog = 64 * 1024

export function marketRoutes({ prices, history }: MarketData) {
  // Compress each history once, however many people read it.
  const bodies = new WeakMap<History, Promise<Buffer>>()
  const watching = occupancy()

  function stream(req: IncomingMessage, res: ServerResponse, network = '') {
    // Leave room for pages, history and chart rooms on the same server.
    if (
      prices.viewers >= traffic.priceStreams ||
      (network && watching.count(network) >= traffic.networkPriceStreams)
    )
      return void res.writeHead(503, { 'retry-after': '5' }).end()
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' })
    // Spread out reconnections after a release.
    res.write(`retry: ${1000 + Math.floor(Math.random() * 3000)}\n\n`)
    const leave = prices.watch((message) => {
      res.write(message)
      // Drop a stalled reader instead of queueing prices that are already old.
      if (res.writableLength > maxBacklog) res.destroy()
    })
    const stopWatching = watching.enter(network)
    res.on('close', () => {
      leave()
      stopWatching()
    })
    req.on('error', leave)
  }

  async function candles(req: IncomingMessage, res: ServerResponse, symbol: string, frame: string) {
    if (!isTicker(symbol) || !isFrame(frame)) return void res.writeHead(404).end()
    const entry = await history(symbol, frame)
    const etag = `"${entry.updated}"`
    res.setHeader('etag', etag)
    res.setHeader('cache-control', 'no-cache')
    if (req.headers['if-none-match'] === etag) return void res.writeHead(304).end()
    const body = bodies.get(entry) ?? compress(encodeHistory(entry))
    bodies.set(entry, body)
    const data = await body
    res
      .writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        'content-length': data.length,
      })
      .end(data)
  }

  // Returns false for a path that belongs to someone else.
  return (req: IncomingMessage, res: ServerResponse, path: string, network?: string) => {
    const [, symbol, frame] = /^\/api\/candles\/(\w+)\/(\w+)$/.exec(path) ?? []
    if (path !== '/api/prices' && !symbol) return false
    const site = req.headers['sec-fetch-site']
    if (site && site !== 'same-origin') res.writeHead(403).end()
    else if (req.method !== 'GET') res.writeHead(405).end()
    else if (!symbol) stream(req, res, network)
    else
      candles(req, res, symbol, frame).catch(() => {
        if (!res.headersSent) res.writeHead(503, { 'cache-control': 'no-store', 'retry-after': '5' })
        res.end()
      })
    return true
  }
}
