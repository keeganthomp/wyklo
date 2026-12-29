import type { IncomingMessage, ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { isTicker, listed, type Ticker } from '../../src/market/assets.ts'
import {
  frameKeys,
  frames,
  hasTrades,
  isFrame,
  pageStart,
  trim,
  type Frame,
} from '../../src/market/timeline.ts'
import { traffic } from '../../src/shared/limits.ts'
import { encodeHistory } from '../../src/market/feed.ts'
import { allowances, occupancy } from '../shared/allowances.ts'
import { SpentError, type History, type historyCache } from './history.ts'
import type { priceHub } from './prices.ts'

export interface MarketData {
  prices: ReturnType<typeof priceHub>
  history: ReturnType<typeof historyCache>
}
const compress = promisify(gzip)
const maxBacklog = 64 * 1024
// Charts sent ahead are read again when opened, so everyone can share a slightly older copy.
const aheadMs = 10_000
// More than any screen shows at first, and over a day of 15-minute candles for the watchlist.
const aheadSize = 160
// An open stream keeps a replaced version running, and billed. Moving people on
// every few minutes, each at their own moment, lets it stop soon after a release.
const streamMs = { min: 2 * 60_000, max: 5 * 60_000 }
const reconnectMs = 250
// With no room for another stream, a visitor calls back this often and still sees fresh prices.
const revisitMs = 4000
// Never spend anything on candles that cannot exist.
const isPage = (frame: Frame, page?: number) =>
  page === undefined ||
  (hasTrades(page, frames[frame]) && pageStart(page, frames[frame]) * 1000 < Date.now())

export function marketRoutes({ prices, history }: MarketData) {
  // Compress each history once, however many people read it.
  const bodies = new WeakMap<History, Promise<Buffer>>()
  const ahead = new Map<string, { until: number; body: Promise<Buffer> }>()
  const takeCharts = allowances(4096)
  const takeCandles = allowances(4096)
  const takeVisits = allowances(4096)
  const watching = occupancy()

  function stream(req: IncomingMessage, res: ServerResponse, network = '') {
    // Leave room for pages, history and chart rooms on the same server.
    const full =
      prices.viewers >= traffic.priceStreams ||
      (network && watching.count(network) >= traffic.networkPriceStreams)
    if (full && network && takeVisits(network, traffic.networkPriceVisits) > 0)
      return void res.writeHead(503, { 'retry-after': '5' }).end()
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' })
    // Hand over every current price and hang up. The browser comes back by itself.
    if (full) {
      res.write(`retry: ${Math.round(revisitMs * (0.75 + Math.random() / 2))}\n\n`)
      prices.watch((message) => res.write(message))()
      return void res.end()
    }
    // Spread out reconnections after a release.
    res.write(`retry: ${1000 + Math.floor(Math.random() * 3000)}\n\n`)
    const leave = prices.watch((message) => {
      res.write(message)
      // Drop a stalled reader instead of queueing prices that are already old.
      if (res.writableLength > maxBacklog) res.destroy()
    })
    const stopWatching = watching.enter(network)
    const ending = setTimeout(
      () => {
        // A price sent after the end would be an error.
        leave()
        res.end(`retry: ${reconnectMs}\n\n`)
      },
      streamMs.min + Math.random() * (streamMs.max - streamMs.min),
    )
    res.on('close', () => {
      clearTimeout(ending)
      leave()
      stopWatching()
    })
    req.on('error', leave)
  }

  async function candles(
    req: IncomingMessage,
    res: ServerResponse,
    symbol: string,
    frame: string,
    page?: number,
    network = '',
  ) {
    if (!isTicker(symbol) || !isFrame(frame) || !isPage(frame, page))
      return void res.writeHead(404).end()
    if (network && takeCandles(network, traffic.networkCandles) > 0) throw new SpentError()
    const entry = await history.read(symbol, frame, page, network)
    // A reader with live prices already has everything since the provider's last answer.
    // Cloudflare compresses again, which only a weak tag survives.
    const etag = `W/"${entry.confirmed}"`
    res.setHeader('etag', etag)
    res.setHeader('cache-control', entry.settled ? 'private, max-age=86400' : 'no-cache')
    if (req.headers['if-none-match'] === etag) return void res.writeHead(304).end()
    const body = bodies.get(entry) ?? compress(encodeHistory(entry))
    bodies.set(entry, body)
    send(res, await body)
  }

  // The other intervals of one market, or every market on one interval, so that switching
  // never waits. Markets no server has read yet miss this reply and are ready for the next.
  async function gather(name: Ticker | Frame) {
    if (isFrame(name)) await history.fill(name)
    const entries = isFrame(name)
      ? listed.map((symbol) => [symbol, history.held(symbol, name)] as const)
      : await Promise.all(
          frameKeys.map(async (frame) => [frame, await history.anticipate(name, frame)] as const),
        )
    const encoded = entries.flatMap(([key, entry]) =>
      entry
        ? `"${key}":` + encodeHistory({ ...entry, ...trim(entry.bars, entry.warmup, aheadSize) })
        : [],
    )
    return compress(`{${encoded.join()}}`)
  }
  async function charts(res: ServerResponse, name: string, network = '') {
    if (!isTicker(name) && !isFrame(name)) return void res.writeHead(404).end()
    if (network && takeCharts(network, traffic.networkCharts) > 0) throw new SpentError()
    let entry = ahead.get(name)
    if (!entry || Date.now() >= entry.until) {
      entry = { until: Date.now() + aheadMs, body: gather(name) }
      ahead.set(name, entry)
    }
    send(res, await entry.body)
  }
  function send(res: ServerResponse, data: Buffer) {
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
    const [, symbol, frame, page] = /^\/api\/candles\/(\w+)\/(\w+)(?:\/(\d{1,6}))?$/.exec(path) ?? []
    const [, name] = /^\/api\/charts\/(\w+)$/.exec(path) ?? []
    if (path !== '/api/prices' && !symbol && !name) return false
    const site = req.headers['sec-fetch-site']
    if (site && site !== 'same-origin') res.writeHead(403).end()
    else if (req.method !== 'GET') res.writeHead(405).end()
    else if (name || symbol) {
      const reply = name
        ? charts(res, name, network)
        : candles(req, res, symbol, frame, page ? Number(page) : undefined, network)
      reply.catch((error: unknown) => {
        const code = error instanceof SpentError ? 429 : 503
        if (!res.headersSent) res.writeHead(code, { 'cache-control': 'no-store', 'retry-after': '5' })
        res.end()
      })
    } else stream(req, res, network)
    return true
  }
}
