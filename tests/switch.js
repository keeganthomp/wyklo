// Isolated fixture for warmed, event-to-Canvas submission timing. No orders or settings.
import { Chart } from '../src/chart/chart.ts'
import { Market } from '../src/market/market.ts'
import { frames } from '../src/market/timeline.ts'
const samples = []
let start, done
const chart = new Chart(
  { type: 'candles', enabled: ['slow', 'volume'], grid: true },
  {
    paint() {
      if (!start) return
      samples.push(performance.now() - start)
      start = null
      done()
    },
  },
)
const data = new Market(
  () => {},
  () => {},
)
const variants = ['SOL', 'BTC', 'ETH'].flatMap((s) => Object.keys(frames).map((f) => [s, f]))
await Promise.all(variants.map(([s, f]) => data.warm(s, f)))
for (const [symbol, frame] of variants) {
  await new Promise((resolve) => {
    done = resolve
    start = performance.now()
    chart.reset()
    chart.setData(symbol, frame, data.cache.get(symbol + frame).bars)
  })
}
samples.sort((a, b) => a - b)
document.getElementById('result').textContent =
  '21 warmed market/interval changes · selection to Canvas submission · median ' +
  samples[10].toFixed(2) +
  ' ms · p95 ' +
  samples[19].toFixed(2) +
  ' ms'
