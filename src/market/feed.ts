import type { Ticker } from './assets.ts'
import { validWarmup, type Candle, type Frame } from './timeline.ts'
import { apiUrl } from '../shared/hosts.ts'

// Everything the charts read comes from Wyklo's own server. See server/market.

interface ChartHistory {
  updated: number
  bars: Candle[]
  warmup: number[]
}

// A new visitor starts here. The page requests this history before any script runs.
export const firstChart: { symbol: Ticker; frame: Frame } = { symbol: 'SOL', frame: '15m' }
export const historyPath = (symbol: Ticker, frame: Frame, page?: number) =>
  `/api/candles/${symbol}/${frame}` + (page === undefined ? '' : '/' + page)

// Averages travel beside the candles, so a tab opened before they existed can
// still read its history.
export const encodeHistory = ({ updated, bars, warmup }: ChartHistory) =>
  JSON.stringify({
    updated,
    bars: bars.map((b) => b.slice(0, 6)),
    averages: bars.map((b) => b[6]),
    warmup,
  })

export async function candles(
  symbol: Ticker,
  frame: Frame,
  signal: AbortSignal,
  priority: RequestPriority = 'auto',
  page?: number,
): Promise<ChartHistory> {
  const response = await fetch(apiUrl(historyPath(symbol, frame, page)), {
    priority,
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  if (!response.ok) throw Error('Market data unavailable')
  const { updated, bars, averages, warmup } = await response.json()
  if (Array.isArray(averages) && averages.length === bars.length)
    averages.forEach((v, i) => v && bars[i].push(v))
  return { updated, bars, warmup: validWarmup(warmup) ? warmup : [] }
}

// The browser reconnects a dropped stream by itself. It gives up after an HTTP
// error, so retry that here, spread out to avoid a rush on a busy server.
type Figures = Partial<Record<Ticker, number>>
export function livePrices(
  on: (prices: Figures) => void,
  events: { time?: (ms: number) => void } & Record<string, (data: never) => void> = {},
) {
  let source: EventSource | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  function close() {
    clearTimeout(retry)
    source?.close()
    source = undefined
  }
  function open() {
    close()
    const next = (source = new EventSource(apiUrl('/api/prices')))
    next.onmessage = (event) => on(JSON.parse(event.data))
    for (const [name, receive] of Object.entries(events))
      next.addEventListener(name, (event) => receive(JSON.parse((event as MessageEvent).data) as never))
    next.onerror = () => {
      if (next.readyState === EventSource.CLOSED) retry = setTimeout(open, 3000 + Math.random() * 4000)
    }
  }
  return { open, close }
}
