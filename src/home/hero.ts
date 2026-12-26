import { Chart } from '../chart/chart.ts'
import { defaults } from '../chart/options.ts'
import { firstChart, sentChart, type ChartHistory } from '../market/feed.ts'
import { Market, fresh, validUntil } from '../market/market.ts'
import type { Candle } from '../market/timeline.ts'
import { price } from '../shared/format.ts'
import { showChange, showPrice } from '../shared/motion.ts'
import { $ } from '../ui/dom.ts'
import { inPage, layoutFor, pageFit } from './snapshot.ts'

const { symbol, frame } = firstChart
const ignore = () => {}
// Prices reach the page about this soon. Without any by then, the one shown is old.
const connectMs = 5000
const settleMs = 450

// The app's own chart, on the homepage. It takes over from the drawing the page came with.
export function openHero(appear: () => void) {
  const plot = $('plot')
  const dim = () => plot.classList.add('stale')
  let expiry = setTimeout(dim, connectMs)
  const options = { ...defaults, enabled: ['volume' as const], grid: false }
  // Keeps the preview of a room in place while the chart moves under it.
  let follow: (() => void) | undefined
  const chart = new Chart(
    options,
    {
      tool: ignore,
      text: ignore,
      custom: ignore,
      trades: () => [],
      paint() {
        if (chart.size && chart.start < chart.visible) market.older()
        follow?.()
      },
    },
    inPage,
  )
  const market = new Market(update, undefined, true)
  // On a very wide screen the drawing's scale leaves out the oldest candles. Start from the same
  // scale, then ease to the full one, so the candles never jump.
  function settle(bars: Candle[]) {
    const from = pageFit(bars, layoutFor(chart.w))
    let begun: number | undefined
    function step(left: number) {
      const { fit } = chart
      const span = fit.span + (from.span - fit.span) * left
      const mid = fit.mid + (from.mid - fit.mid) * left
      chart.scale = fit.span / span
      chart.panY = (mid - fit.mid) / span
      chart.render()
    }
    function tick(now: number) {
      if (begun === undefined) return
      const left = Math.max(0, 1 - (now - begun) / settleMs)
      step(left ** 3)
      if (left) requestAnimationFrame(tick)
    }
    step(1)
    // Let go at once when someone takes hold of the chart.
    const release = () => (begun = -Infinity)
    plot.addEventListener('pointerdown', release, { capture: true, once: true })
    return () => {
      begun ??= performance.now()
      requestAnimationFrame(tick)
    }
  }
  function show() {
    plot.classList.add('drawn', 'shown')
    appear()
  }
  // Take over with the very candles the drawing shows.
  async function takeOver({ bars, warmup }: ChartHistory) {
    chart.setData(symbol, frame, bars, warmup)
    // Draw it now rather than a frame later.
    chart.resize()
    chart.paint()
    const ease = settle(bars)
    chart.paint()
    // Let the candles finish rising first, unless someone reaches for the chart.
    const rising = $('snapshot').getAnimations({ subtree: true })
    const touched = new Promise((resolve) =>
      plot.addEventListener('pointerdown', resolve, { once: true }),
    )
    const risen = Promise.allSettled(rising.map((a) => a.finished))
    await Promise.race([touched, Promise.all([risen, document.fonts.ready])])
    show()
    const fading = [$('base'), $('overlay')].flatMap((c) => c.getAnimations())
    await Promise.allSettled(fading.map((a) => a.finished))
    ease()
  }
  function update() {
    const { bars, warmup } = market
    if (!bars.length) return
    const quote = market.quotes[symbol]
    chart.setData(symbol, frame, bars, warmup, quote?.price)
    if (!plot.classList.contains('shown')) show()
    if (!quote) return
    showPrice($('price'), price(symbol, quote.price))
    showChange($('change'), quote)
    // Silence means the price is old, so dim it.
    if (fresh(quote) === undefined) return
    plot.classList.remove('stale')
    clearTimeout(expiry)
    expiry = setTimeout(dim, validUntil(quote) - Date.now())
  }
  function goLive() {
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
    addEventListener('pageshow', (e: PageTransitionEvent) => {
      if (e.persisted) sync()
    })
  }
  // Fetched last, so it never holds up the chart. Someone already using the chart doesn't need it.
  async function preview() {
    const { showTogether } = await import('./together.ts')
    // It plays once, so only for someone who can see it.
    const seen = plot.getBoundingClientRect().bottom > 0 && !document.hidden
    if (seen && !plot.classList.contains('touched')) follow = showTogether(chart, plot)
  }
  chart.latest.onclick = () => chart.home()
  for (const kind of ['pointerdown', 'wheel'])
    plot.addEventListener(kind, () => plot.classList.add('touched'), { once: true, passive: true })

  const sent = sentChart()
  if (!sent) return goLive()
  // Nothing may move while one fades into the other, so prices start to flow after it.
  void takeOver(sent).then(() => {
    goLive()
    preview().catch(ignore)
  })
}
