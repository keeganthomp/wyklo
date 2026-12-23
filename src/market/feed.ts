import type { Ticker } from './assets.ts'
import type { Candle, Frame } from './timeline.ts'
import { apiUrl } from '../shared/hosts.ts'

// Everything the charts read comes from Wyklo's own server. See server/market.

// A new visitor starts here. The page requests this history before any script runs.
export const firstChart: { symbol: Ticker; frame: Frame } = { symbol: 'SOL', frame: '15m' }
export const historyPath = (symbol: Ticker, frame: Frame) => `/api/candles/${symbol}/${frame}`

export async function candles(
  symbol: Ticker,
  frame: Frame,
  signal: AbortSignal,
  priority: RequestPriority = 'auto',
): Promise<{ updated: number; bars: Candle[] }> {
  const response = await fetch(apiUrl(historyPath(symbol, frame)), {
    priority,
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  if (!response.ok) throw Error('Market data unavailable')
  return response.json()
}

// The browser reconnects a dropped stream by itself. It gives up after an HTTP
// error, so retry that here, spread out to avoid a rush on a busy server.
export function livePrices(on: (prices: Partial<Record<Ticker, number>>) => void) {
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
    next.onerror = () => {
      if (next.readyState === EventSource.CLOSED) retry = setTimeout(open, 3000 + Math.random() * 4000)
    }
  }
  return { open, close }
}
