import { setTimeout as wait } from 'node:timers/promises'
import type { Ticker } from '../../src/market/assets.ts'
import { keys } from '../../src/shared/keys.ts'
import type { dailyOpens } from './opens.ts'
import type { recentPrices } from './recent.ts'
import type { ShareCounts } from './shares.ts'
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
  { record, forget }: Pick<ReturnType<typeof recentPrices>, 'record' | 'forget'>,
  shares: ShareCounts,
) {
  const viewers = new Set<Send>()
  // The price of one whole token, and how many shares it counted as when last sent.
  const latest = new Map<Ticker, { usd: number; per: number }>()
  const changed = new Set<Ticker>()
  let running: AbortController | undefined
  let closing: ReturnType<typeof setTimeout> | undefined
  let flushing: ReturnType<typeof setTimeout> | undefined
  let seen = 0

  const current = () => latest.size > 0 && Date.now() - seen < staleMs
  function share(symbol: Ticker) {
    const { usd, per } = latest.get(symbol)!
    return Number((usd / per).toPrecision(9))
  }
  const message = (symbols: Iterable<Ticker>) =>
    'data: ' + JSON.stringify(Object.fromEntries(Array.from(symbols, (s) => [s, share(s)]))) + '\n\n'
  // Serialize once per update, not once per viewer.
  function broadcast(text: string) {
    for (const send of viewers) send(text)
  }
  // A named event, so a tab opened before it existed ignores it.
  // Share counts go first, because a new one changes what every price after it means.
  // Opens change every 15 minutes, as the 24-hour window moves on.
  const events = { shares: shares.current, opens: opens.current }
  const sent = { shares: '', opens: '' }
  const eventNames = keys(events)
  // A browser's own clock can be minutes off, and candles have to open on time.
  const timeMessage = () => `event: time\ndata: ${Date.now()}\n\n`
  const eventMessage = (name: keyof typeof events) =>
    `event: ${name}\ndata: ${JSON.stringify(events[name]())}\n\n`
  function sendEvents() {
    for (const name of eventNames) {
      const text = eventMessage(name)
      if (text === sent[name]) continue
      sent[name] = text
      broadcast(text)
    }
  }
  function update(symbol: Ticker, usd: number) {
    const per = shares.per(symbol)
    const last = latest.get(symbol)
    if (last && last.per !== per) forget(symbol)
    latest.set(symbol, { usd, per })
    record(symbol, share(symbol))
  }
  function alive() {
    seen = Date.now()
  }
  function price(symbol: Ticker, usd: number) {
    alive()
    update(symbol, usd)
    changed.add(symbol)
    // A SOL trade also moves every price quoted in SOL. Send them together.
    flushing ??= setTimeout(() => {
      flushing = undefined
      sendEvents()
      broadcast(message(changed))
      changed.clear()
    }, flushMs)
  }

  async function run(signal: AbortSignal) {
    for (let failures = 0; !signal.aborted; failures++) {
      const attempt = new AbortController()
      const started = Date.now()
      void opens.refresh(sendEvents)
      const heartbeat = setInterval(() => {
        void opens.refresh(sendEvents)
        void shares.ready()
        broadcast(timeMessage())
        // Repeat every price to renew it. A bare comment only keeps the line open.
        if (current()) {
          for (const [symbol, { usd }] of latest) update(symbol, usd)
          sendEvents()
          broadcast(message(latest.keys()))
        } else {
          sendEvents()
          broadcast(':\n\n')
        }
        // A socket can go quiet without closing.
        if (Date.now() - Math.max(seen, started) >= staleMs) attempt.abort()
      }, heartbeatMs)
      try {
        await shares.ready()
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
    // What one share costs right now, if anyone is watching.
    price: (symbol: Ticker) => (current() && latest.has(symbol) ? share(symbol) : undefined),
    get viewers() {
      return viewers.size
    },
    watch(send: Send) {
      viewers.add(send)
      clearTimeout(closing)
      send(timeMessage())
      for (const name of eventNames) send(eventMessage(name))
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
