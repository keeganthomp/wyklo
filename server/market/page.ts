import type { Ticker } from '../../src/market/assets.ts'
import { candleWidths } from '../../src/chart/controls.ts'
import { timeLabels } from '../../src/chart/time-axis.ts'
import { layouts, pageFit, pageTicks, sliceSize } from '../../src/home/snapshot.ts'
import { firstChart } from '../../src/market/feed.ts'
import { stats as summary } from '../../src/market/market.ts'
import { candleIndex, dayMs, daySeconds, frames, type Candle } from '../../src/market/timeline.ts'
import { creditLink } from '../../src/shared/credit.ts'
import { compact, dayChange, percent, price, tone as sign } from '../../src/shared/format.ts'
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

export const asOf = (updated: number) => `As of ${clock.format(updated)} UTC`

const round = (value: number) => String(Math.round(value * 10) / 10)
// Two paths, however many candles there are. The browser needs no chart code to show them.
function candlePaths(bars: Candle[], step: number, half: number, scale: (price: number) => number) {
  const y = (value: number) => round(scale(value))
  const paths = { up: '', down: '' }
  bars.forEach(([, open, high, low, close], i) => {
    const x = (i + 0.5) * step
    const [a, b] = [scale(Math.max(open, close)), scale(Math.min(open, close))]
    // A flat body still needs a visible line.
    const end = Math.max(b, a + 1)
    paths[close >= open ? 'up' : 'down'] +=
      `M${round(x)} ${y(high)}V${y(low)}M${round(x - half)} ${round(a)}h${round(half * 2)}V${round(end)}h-${round(half * 2)}z`
  })
  return paths
}
function drawing(symbol: Ticker, bars: Candle[]) {
  const top = Math.max(...bars.map((b) => b[2]))
  const bottom = Math.min(...bars.map((b) => b[3]))
  const step = width / bars.length
  const scale = (value: number) => ((top - value) / (top - bottom || 1)) * height
  const paths = candlePaths(bars, step, step * 0.32, scale)
  const label = `${symbol} daily candles over ${bars.length} days, from ${price(symbol, bottom)} to ${price(symbol, top)}`
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}"><path class="up" d="${paths.up}"/><path class="down" d="${paths.down}"/></svg>`
}

const day = (bar: Candle) => date.format(bar[0] * 1000)
const tone = (value: number) => (sign(value) === 'negative' ? 'down' : 'up')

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

// The chart in the page itself, so it arrives with the first paint. The scale is worked out as the
// chart does it, and home.css stretches the drawing to the height the chart will have. A few
// candles share each slice, which the browser can move without redrawing it.
function snapshot(name: keyof typeof layouts, bars: Candle[]) {
  const { symbol, frame } = firstChart
  const layout = layouts[name]
  const { spacing, axis, times, fits, sent } = layout
  const tall = 1000
  const end = bars.length
  const fit = pageFit(bars, layout)
  const { mid, span, maxV } = fit
  const body = candleWidths(spacing)[1]
  const scale = (value: number) => tall * (0.5 - (value - mid) / span)
  const wide = sliceSize * spacing
  // Half a pixel over, so wicks land on whole ones.
  const draw = (kind: string, { up, down }: Record<'up' | 'down', string>) =>
    `<svg class="${kind}" viewBox="-0.5 0 ${wide} ${tall}" preserveAspectRatio="none"><path class="positive" d="${up}"/><path class="negative" d="${down}"/></svg>`
  let slices = ''
  // Count from the newest candle, which sits in the same place on every screen.
  for (let back = 0; back * sliceSize < Math.min(sent, end); back++) {
    const to = end - back * sliceSize
    const slice = bars.slice(Math.max(0, to - sliceSize), to)
    const volume = { up: '', down: '' }
    slice.forEach(([, open, , , close, traded], i) => {
      const top = Math.max(0, Math.round(tall * (1 - traded / maxV)))
      volume[close >= open ? 'up' : 'down'] +=
        `M${(i + 0.5) * spacing - body / 2} ${tall}V${top}h${body}V${tall}z`
    })
    const candles = candlePaths(slice, spacing, (body - 1) / 2, scale)
    slices += `<i style="--back:${back}">${draw('candles', candles)}${draw('volume', volume)}</i>`
  }
  const [, open, , , close] = bars[end - 1]
  const place = (value: number) => `style="top:${Number((scale(value) / tall) * 100).toFixed(2)}%"`
  const prices = pageTicks(layout, fit, close).map((at) => `<b ${place(at)}>${price(symbol, at)}</b>`)
  const hours = timeLabels(
    Math.max(0, end - sent),
    end - 1,
    frames[frame],
    (times / spacing) * frames[frame],
    (i) => bars[i][0],
  ).map(([i, text]) => `<b style="--back:${end - i - 0.5}">${text}</b>`)
  const now = `<p class="${close >= open ? 'positive' : 'negative'}" ${place(close)}><b>${price(symbol, close)}</b></p>`
  return `<div class="${name}" style="--axis:${axis}px;--spacing:${spacing}px;--slice:${wide}px;--slices:${Math.ceil(fits / sliceSize)}">${slices}<div class="times">${hours.join('')}</div><div class="prices">${prices.join('')}${now}</div></div>`
}

export function drawHome(page: string, { bars, updated }: History, now = Date.now()) {
  if (!bars.length || now - updated > dayMs) return page
  const quote = summary(bars)
  const change = dayChange(quote)
  return page
    .replace('id="plot"', 'id="plot" class="drawn"')
    .replace(
      'aria-hidden="true"></div>',
      `aria-hidden="true">${(['phone', 'laptop', 'monitor'] as const).map((name) => snapshot(name, bars)).join('')}</div>`,
    )
    .replace('id="price">', `id="price">${price(firstChart.symbol, quote.price)}`)
    .replace('id="change">', `id="change" class="${sign(change)}">${percent(change)}`)
}
