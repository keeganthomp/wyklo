// Isolated fixture for warmed, event-to-Canvas submission timing. No orders or settings.
import { Chart } from '../src/chart/chart.ts'
import { fixtureBars } from './fixtures.js'
import { frames } from '../src/market/timeline.ts'
const samples = []
let start
let done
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
const variants = ['SOL', 'BTC', 'ETH'].flatMap((symbol) =>
  Object.keys(frames).map((frame) => [symbol, frame, fixtureBars(symbol, frame)]),
)
for (const [symbol, frame, bars] of variants) {
  await new Promise((resolve) => {
    done = resolve
    start = performance.now()
    chart.reset()
    chart.setData(symbol, frame, bars)
  })
}
samples.sort((a, b) => a - b)
document.getElementById('result').textContent =
  '21 warmed market/interval changes · selection to Canvas submission · median ' +
  samples[10].toFixed(2) +
  ' ms · p95 ' +
  samples[19].toFixed(2) +
  ' ms'
