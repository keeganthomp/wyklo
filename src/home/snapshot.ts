import { autoRange, stepFor, type Fit } from '../chart/autoscale.ts'
import type { PageLayout } from '../chart/chart.ts'
import { assets } from '../market/assets.ts'
import { firstChart } from '../market/feed.ts'
import type { Candle } from '../market/timeline.ts'

// The server draws the homepage chart before the browser has its size, so everything in it sits a
// fixed distance from the right, or a share of the height. `fits` is how many candles its largest
// common screen shows. Smaller ones keep the same scale, so nothing shifts when the live
// chart takes over. `reach` is how far past them the scale looks. See autoscale.ts. `sent` covers
// wider screens. `axis` holds the longest price. Prices are at least a `rows`th of the scale apart
// and `clear` of it from the current one, and times are `times` apart.
export const layouts = {
  phone: { spacing: 8, axis: 74, times: 56, fits: 42, reach: 4, sent: 54, rows: 3, clear: 0.12 },
  laptop: { spacing: 10, axis: 80, times: 94, fits: 146, reach: 7, sent: 165, rows: 6, clear: 0.1 },
  monitor: { spacing: 10, axis: 80, times: 94, fits: 176, reach: 7, sent: 195, rows: 6, clear: 0.1 },
}
type Layout = (typeof layouts)[keyof typeof layouts]
// How many candles rise together.
export const sliceSize = 3
const tick = 10 ** -assets[firstChart.symbol].digits

export function pageFit(bars: Candle[], { fits, reach }: Layout) {
  const end = bars.length
  return autoRange(bars, [], false, Math.max(0, end - fits), end, reach)
}
export function pageTicks({ rows, clear }: Layout, { mid, span }: Fit, price: number) {
  const step = stepFor(span / rows, tick)
  const prices: number[] = []
  // A little past the candles on both sides.
  const reach = 0.6 * span
  for (let at = Math.ceil((mid - reach) / step) * step; at <= mid + reach; at += step)
    if (at > 0 && Math.abs(at - price) > clear * span) prices.push(at)
  return prices
}
// The same widths as the media queries in home.css.
export const layoutFor = (width: number) =>
  width < 570 ? layouts.phone : width < 1640 ? layouts.laptop : layouts.monitor
export function inPage(width: number): PageLayout {
  const layout = layoutFor(width)
  return { ...layout, ticks: (fit, price) => pageTicks(layout, fit, price) }
}
