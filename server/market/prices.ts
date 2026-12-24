import { setTimeout as wait } from 'node:timers/promises'
import type { Ticker } from '../../src/market/assets.ts'
import type { dailyOpens } from './opens.ts'
import type { recentPrices } from './recent.ts'
import type { LiveSource } from './source.ts'

type Send = (message: string) => void
const flushMs = 50
const heartbeatMs = 4000
const staleMs = 8000
const lingerMs = 10000

// One upstream connection per server, however many people are watching. It opens
// with the first viewer and closes shortly after the last one leaves.
export function priceHub(
  source: LiveSource,
  opens: ReturnType<typeof dailyOpens>,
  { record }: Pick<ReturnType<typeof recentPrices>, 'record'>,
) {
  const viewers = new Set<Send>()
  const latest = new Map<Ticker, number>()
  const changed = new Set<Ticker>()
  let running: AbortController | undefined
  let closing: ReturnType<typeof setTimeout> | undefined
  let flushing: ReturnType<typeof setTimeout> | undefined
  let seen = 0

  const current = () => latest.size > 0 && Date.now() - seen < staleMs
  const message = (symbols: Iterable<Ticker>) =>
    'data: ' +
    JSON.stringify(Object.fromEntries(Array.from(symbols, (s) => [s, latest.get(s)]))) +
    '\n\n'
  // Serialize once per update, not once per viewer.
  function broadcast(text: string) {
    for (const send of viewers) send(text)
  }
  // A named event, so a tab opened before it existed ignores it.
  const opensMessage = () => `event: opens\ndata: ${JSON.stringify(opens.current())}\n\n`
  let sentOpens = opensMessage()
  // These change every 15 minutes, as the 24-hour window moves on.
  function sendOpens() {
    const text = opensMessage()
    if (text === sentOpens) return
    sentOpens = text
    broadcast(text)
  }
  function alive() {
    seen = Date.now()
  }
  function price(symbol: Ticker, usd: number) {
    alive()
    const rounded = Number(usd.toPrecision(9))
    latest.set(symbol, rounded)
    record(symbol, rounded)
    changed.add(symbol)
    // A SOL trade also moves every price quoted in SOL. Send them together.
    flushing ??= setTimeout(() => {
      flushing = undefined
      broadcast(message(changed))
      changed.clear()
    }, flushMs)
  }

  async function run(signal: AbortSignal) {
    for (let failures = 0; !signal.aborted; failures++) {
      const attempt = new AbortController()
      const started = Date.now()
      void opens.refresh(sendOpens)
      const heartbeat = setInterval(() => {
        void opens.refresh(sendOpens)
        sendOpens()
        // Repeat every price to renew it. A bare comment only keeps the line open.
        if (current()) {
          for (const [symbol, usd] of latest) record(symbol, usd)
          broadcast(message(latest.keys()))
        } else broadcast(':\n\n')
        // A socket can go quiet without closing.
        if (Date.now() - Math.max(seen, started) >= staleMs) attempt.abort()
      }, heartbeatMs)
      try {
        await source.stream(AbortSignal.any([signal, attempt.signal]), { price, alive })
      } catch {
        // Provider errors can include the key in a URL.
        if (!signal.aborted) console.error('Live prices disconnected. Reconnecting.')
      } finally {
        clearInterval(heartbeat)
      }
      if (seen > started) failures = 0
      const delay = Math.min(30000, 500 * 2 ** failures) * (0.5 + Math.random() / 2)
      await wait(delay, undefined, { signal }).catch(() => {})
    }
  }

  return {
    get viewers() {
      return viewers.size
    },
    watch(send: Send) {
      viewers.add(send)
      clearTimeout(closing)
      send(opensMessage())
      if (current()) send(message(latest.keys()))
      if (!running) {
        running = new AbortController()
        void run(running.signal)
      }
      return () => {
        if (!viewers.delete(send) || viewers.size) return
        closing = setTimeout(() => {
          running?.abort()
          running = undefined
        }, lingerMs)
      }
    },
  }
}
