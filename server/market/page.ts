import type { Ticker } from '../../src/market/assets.ts'
import { candleIndex, dayMs, daySeconds, type Candle } from '../../src/market/timeline.ts'
import { creditLink } from '../../src/shared/credit.ts'
import { compact, percent, price } from '../../src/shared/format.ts'
import type { History } from './history.ts'

const width = 720
const height = 260
const shown = 90
const clock = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'UTC',
})
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

// Two paths, however many candles there are. The browser downloads no chart code.
function drawing(symbol: Ticker, bars: Candle[]) {
  const top = Math.max(...bars.map((b) => b[2]))
  const bottom = Math.min(...bars.map((b) => b[3]))
  const y = (value: number) => (((top - value) / (top - bottom || 1)) * height).toFixed(1)
  const step = width / bars.length
  const paths = { up: '', down: '' }
  bars.forEach(([, open, high, low, close], i) => {
    const x = ((i + 0.5) * step).toFixed(1)
    const [a, b] = [Number(y(Math.max(open, close))), Number(y(Math.min(open, close)))]
    const half = step * 0.32
    // A flat body still needs a visible line.
    const end = Math.max(b, a + 1)
    paths[close >= open ? 'up' : 'down'] +=
      `M${x} ${y(high)}V${y(low)}M${(Number(x) - half).toFixed(1)} ${a}h${(half * 2).toFixed(1)}V${end.toFixed(1)}h-${(half * 2).toFixed(1)}z`
  })
  const label = `${symbol} daily candles over ${bars.length} days, from ${price(symbol, bottom)} to ${price(symbol, top)}`
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}"><path class="up" d="${paths.up}"/><path class="down" d="${paths.down}"/></svg>`
}

const day = (bar: Candle) => date.format(bar[0] * 1000)
const tone = (value: number) => (value < 0 ? 'down' : 'up')

// Crawlers and AI agents rarely run scripts, so the figures are in the page itself.
export function marketQuote(symbol: Ticker, { bars, updated }: History, now = Date.now()) {
  const last = bars.at(-1)
  // An old price with a fresh-looking page is worse than no price.
  if (!last || now - updated > dayMs) return ''
  const [time, open, high, low, close, volume] = last
  const today = time === Math.floor(now / 1000 / daySeconds) * daySeconds
  const rows: [string, string, string?][] = []
  if (today)
    rows.push(
      ['Today’s high', `<span id="high" data-value="${high}">${price(symbol, high)}</span>`],
      ['Today’s low', `<span id="low" data-value="${low}">${price(symbol, low)}</span>`],
      ['Volume today', '$' + compact(volume)],
    )
  for (const [label, days] of [
    ['7 days', 7],
    ['30 days', 30],
    ['1 year', 365],
  ] as const) {
    const past = bars[candleIndex(bars, time - days * daySeconds)]
    if (!past) continue
    const change = (close / past[4] - 1) * 100
    rows.push([label, percent(change), tone(change)])
  }
  const change = (close / open - 1) * 100
  const since = today
    ? `<span id="change" class="${tone(change)}" data-open="${open}">${percent(change)}</span> <span>since 00:00 UTC</span>`
    : ''
  const visible = bars.slice(-shown)
  const stats = rows
    .map(
      ([label, value, kind]) =>
        `<div><dt>${label}</dt><dd${kind ? ` class="${kind}"` : ''}>${value}</dd></div>`,
    )
    .join('')
  return `<section class="quote" data-symbol="${symbol}"><p><b id="price">${price(symbol, close)}</b>${since}</p><p class="asof" id="asof">As of <time datetime="${new Date(updated).toISOString()}">${clock.format(updated)} UTC</time></p><a href="/app#chart=${symbol}:1D" aria-label="Open the ${symbol} chart">${drawing(symbol, visible)}</a><p class="span"><span>${day(visible[0])}</span>${creditLink}<span>${day(last)}</span></p><dl>${stats}</dl></section>`
}
