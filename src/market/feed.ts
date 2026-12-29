import type { Ticker } from './assets.ts'
import { validWarmup, type Candle, type Frame } from './timeline.ts'
import { apiUrl } from '../shared/hosts.ts'

// Everything the charts read comes from Wyklo's own server. See server/market.

export interface ChartHistory {
  updated: number
  // When the provider last answered. Live prices carry a chart past this.
  confirmed?: number
  bars: Candle[]
  warmup: number[]
}

// The homepage shows this chart and a new visitor's app opens on it, so it never has to load twice.
export const firstChart: { symbol: Ticker; frame: Frame } = { symbol: 'BTC', frame: '15m' }
export const historyPath = (symbol: Ticker, frame: Frame, page?: number) =>
  `/api/candles/${symbol}/${frame}` + (page === undefined ? '' : '/' + page)

// Averages travel beside the candles, so a tab opened before they existed can
// still read its history.
export const encodeHistory = ({ updated, confirmed, bars, warmup }: ChartHistory) =>
  JSON.stringify({
    updated,
    confirmed,
    bars: bars.map((b) => b.slice(0, 6)),
    averages: bars.map((b) => b[6]),
    warmup,
  })

type Encoded = ChartHistory & { averages?: (number | null)[] }
export function decodeHistory({ updated, confirmed, bars, averages, warmup }: Encoded): ChartHistory {
  if (Array.isArray(averages) && averages.length === bars.length)
    averages.forEach((v, i) => v && bars[i].push(v))
  return { updated, confirmed, bars, warmup: validWarmup(warmup) ? warmup : [] }
}
// The page brings the first chart when the server has it ready. A reopened tab can restore an
// old page, so the chart is only as recent as it says.
export function sentChart() {
  const sent = document.getElementById('firstChart')?.textContent
  return sent ? decodeHistory(JSON.parse(sent)) : undefined
}
async function read(path: string, { signal, ...options }: RequestInit) {
  const late = AbortSignal.timeout(10000)
  const response = await fetch(apiUrl(path), {
    ...options,
    signal: signal ? AbortSignal.any([signal, late]) : late,
  })
  if (!response.ok) throw Error('Market data unavailable')
  return response.json()
}

export const candles = async (
  symbol: Ticker,
  frame: Frame,
  { page, ...options }: RequestInit & { page?: number },
) => decodeHistory(await read(historyPath(symbol, frame, page), options))

// What the server already has for every interval of a market, or every market on an interval.
export const charts = (name: Ticker | Frame): Promise<Record<string, Encoded>> =>
  read('/api/charts/' + name, { priority: 'low' })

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
