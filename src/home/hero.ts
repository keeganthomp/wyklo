import { Chart } from '../chart/chart.ts'
import { defaults } from '../chart/options.ts'
import { firstChart, sentChart } from '../market/feed.ts'
import { Market, fresh, validUntil } from '../market/market.ts'
import { price } from '../shared/format.ts'
import { showChange, showPrice } from '../shared/motion.ts'
import { $ } from '../ui/dom.ts'
import { spacing } from './snapshot.ts'

const { symbol, frame } = firstChart
const ignore = () => {}

// The app's own chart, on the homepage. It takes over from the candles the page came with.
export function openHero(appear: () => void) {
  const plot = $('plot')
  let shown = false
  let expiry: ReturnType<typeof setTimeout> | undefined
  const options = { ...defaults, enabled: ['volume' as const], grid: false }
  const chart = new Chart(
    options,
    {
      tool: ignore,
      text: ignore,
      custom: ignore,
      trades: () => [],
      paint() {
        if (chart.size && chart.start < chart.visible) market.older()
      },
    },
    { spacing },
  )
  const market = new Market(update, undefined, true)
  // Let the candles finish rising first, unless someone reaches for the chart.
  async function reveal() {
    const rising = $('snapshot').getAnimations({ subtree: true })
    const touched = new Promise((resolve) =>
      plot.addEventListener('pointerdown', resolve, { once: true }),
    )
    await Promise.race([touched, Promise.allSettled(rising.map((a) => a.finished))])
    plot.classList.add('drawn', 'shown')
    appear()
  }
  function update() {
    const { bars, warmup } = market
    if (!bars.length) return
    const quote = market.quotes[symbol]
    chart.setData(symbol, frame, bars, warmup, quote?.price)
    if (!shown) {
      shown = true
      // Draw it now rather than a frame later.
      chart.resize()
      chart.paint()
      void reveal()
    }
    if (!quote) return
    showPrice($('price'), price(symbol, quote.price))
    showChange($('change'), quote)
    // Silence means the price is old, so dim it.
    const live = fresh(quote) !== undefined
    plot.classList.toggle('live', live)
    clearTimeout(expiry)
    if (live) expiry = setTimeout(update, validUntil(quote) - Date.now())
  }
  chart.latest.onclick = () => chart.goLatest()
  plot.addEventListener('pointerdown', () => plot.classList.add('touched'), { once: true })

  const sent = sentChart()
  if (sent) market.hold(symbol, frame, sent, sent.updated)
  market.select(symbol, frame)
  // Prices only flow while the chart is on screen.
  let visible = true
  function sync() {
    if (!visible || document.hidden) return market.pause()
    market.resume()
    void market.load(symbol, frame)
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    sync()
  }).observe(plot)
  document.addEventListener('visibilitychange', sync)
  // A page kept for the Back button would otherwise hold its connection open.
  addEventListener('pagehide', () => market.pause())
  addEventListener('pageshow', sync)
}
