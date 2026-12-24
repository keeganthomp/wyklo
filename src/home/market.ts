import type { Ticker } from '../market/assets.ts'
import { livePrices } from '../market/feed.ts'
import { percent, price } from '../shared/format.ts'

// The page arrives with its figures in place. This only keeps them current.
const quote = document.querySelector<HTMLElement>('.quote')
if (quote) {
  const symbol = quote.dataset.symbol as Ticker
  const find = (id: string) => document.getElementById(id)
  const change = find('change')
  const status = find('asof')!
  let expiry: ReturnType<typeof setTimeout> | undefined
  // The server repeats every price while its source is healthy. Silence means the price is old.
  function mark() {
    clearTimeout(expiry)
    status.textContent = 'Live'
    const at = new Date().toLocaleTimeString([], { timeStyle: 'short' })
    expiry = setTimeout(() => (status.textContent = 'Last updated ' + at), 15000)
  }
  const stream = livePrices(
    (prices) => {
      const value = prices[symbol]
      if (!value) return
      find('price')!.textContent = price(symbol, value)
      mark()
      if (change) {
        const moved = (value / Number(change.dataset.open) - 1) * 100
        change.textContent = percent(moved)
        change.className = moved < 0 ? 'down' : 'up'
      }
      for (const [id, pick] of [
        ['high', Math.max],
        ['low', Math.min],
      ] as const) {
        const cell = find(id)
        if (cell) cell.textContent = price(symbol, pick(value, Number(cell.dataset.value)))
        if (cell) cell.dataset.value = String(pick(value, Number(cell.dataset.value)))
      }
    },
    () => {},
  )
  const sync = () => (document.hidden ? stream.close() : stream.open())
  document.addEventListener('visibilitychange', sync)
  // A page kept for the Back button would otherwise hold its connection open.
  addEventListener('pagehide', stream.close)
  addEventListener('pageshow', sync)
}
