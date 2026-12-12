// Browser microbenchmark for the actual chart renderer. No network after loading the fixture.
import { Chart } from '../src/chart/chart.ts'
import { studies } from '../src/chart/indicators.ts'
const bars = await fetch('data/SOL-15_MINUTE.json').then((r) => r.json())
await document.fonts.ready
const chart = new Chart({ type: 'candles', enabled: Object.keys(studies), grid: true }, {})
chart.setData('SOL', '15m', bars)
await new Promise(requestAnimationFrame)
const samples = []
for (let i = 0; i < 140; i++) {
  await new Promise(requestAnimationFrame)
  chart.offset = i % 75
  const t = performance.now()
  chart.paint()
  if (i >= 20) samples.push(performance.now() - t)
}
samples.sort((a, b) => a - b)
document.getElementById('result').innerText =
  '120 pan redraws · ' +
  chart.w +
  ' × ' +
  chart.h +
  ' CSS pixels · dpr ' +
  devicePixelRatio +
  ' · median ' +
  samples[59].toFixed(2) +
  ' ms · p95 ' +
  samples[113].toFixed(2) +
  ' ms (CPU submit only)'
