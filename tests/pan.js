// Compare geometric stability in lockstep, without timing the two charts against each other.
import { fixtureBars } from './fixtures.js'
import { Chart } from '../src/chart/chart.ts'
import { defaults } from '../src/chart/options.ts'

const el = (id) => document.getElementById(id)
const frame = () => new Promise(requestAnimationFrame)
const progress = document.querySelector('progress')
const start = el('start')
const tv = window.LightweightCharts
const bars = fixtureBars()
function summarize(shifts) {
  const values = shifts.sort((a, b) => a - b)
  const p99 = values[Math.ceil(0.99 * values.length) - 1]
  return (
    'p99 ' +
    p99.toFixed(2) +
    ' px · worst ' +
    values.at(-1).toFixed(2) +
    ' px · ' +
    values.filter((x) => x > 10).length +
    ' over 10 px'
  )
}

async function setup() {
  await document.fonts.ready
  const chart = new Chart(defaults, {})
  chart.setData('SOL', '15m', bars)
  await frame()
  await frame()
  const { w, h, W, dx, bottom, priceHeight } = chart
  el('version').textContent = tv.version()
  const reference = tv.createChart(el('reference'), {
    width: w,
    height: h,
    layout: { background: { color: '#0c0c0d' }, textColor: '#969699', fontSize: 11 },
    grid: { vertLines: { color: '#171718' }, horzLines: { color: '#171718' } },
    timeScale: { barSpacing: dx, timeVisible: true, secondsVisible: false, minimumHeight: h - bottom },
    rightPriceScale: {
      minimumWidth: w - W,
      scaleMargins: { top: 59 / bottom, bottom: 1 - (priceHeight + 59) / bottom },
    },
  })
  const series = reference.addSeries(tv.CandlestickSeries, {
    priceFormat: { type: 'price', precision: 3, minMove: 0.001 },
    borderVisible: false,
    upColor: '#54c59c',
    downColor: '#eb7981',
    wickUpColor: '#54c59c',
    wickDownColor: '#eb7981',
  })
  series.setData(bars.map(([time, open, high, low, close]) => ({ time, open, high, low, close })))
  const line = reference.addSeries(tv.LineSeries, {
    lineWidth: 1,
    color: '#999',
    lastValueVisible: false,
    priceLineVisible: false,
  })
  line.setData(
    bars
      .map(([time], i) => ({ time, value: chart.ind.slow[i] }))
      .filter((p) => Number.isFinite(p.value)),
  )
  const volume = reference.addSeries(tv.HistogramSeries, {
    priceScaleId: 'volume',
    lastValueVisible: false,
    priceLineVisible: false,
  })
  volume.priceScale().applyOptions({ scaleMargins: { top: 0.87, bottom: 0 } })
  volume.setData(
    bars.map(([time, open, , , close, value]) => ({
      time,
      value,
      color: open > close ? '#472526' : '#1e3e34',
    })),
  )
  await frame()
  await frame()
  const axis = reference.timeScale()
  const end = bars.length - 1
  // Align centers, accounting for the two renderers' different axis widths.
  const right = axis.scrollPosition() + (axis.logicalToCoordinate(end) - chart.x(end)) / dx
  const steps = Math.floor((bars.length - chart.visible) * dx)
  progress.max = steps
  start.disabled = false
  start.onclick = async () => {
    start.disabled = true
    try {
      const a = []
      const b = []
      const mid = bottom / 2
      let priceA
      let priceB
      let drift = 0
      el('own').textContent = el('other').textContent = 'Measuring…'
      for (let px = 0; px <= steps; px++) {
        chart.offset = px / dx
        chart.render()
        axis.scrollToPosition(right - px / dx, false)
        await frame()
        const i = Math.floor(chart.start + W / (2 * dx))
        const center = axis.logicalToCoordinate(i)
        const delta = Math.abs(center - chart.x(i))
        if (!Number.isFinite(delta) || delta > 1)
          throw Error('Mismatched pan at step ' + px + ': ' + delta + ' px')
        drift = Math.max(drift, delta)
        if (px) {
          a.push(Math.abs(chart.y(priceA) - mid))
          b.push(Math.abs(series.priceToCoordinate(priceB) - mid))
        }
        priceA = chart.value(mid)
        priceB = series.coordinateToPrice(mid)
        if (!Number.isFinite(priceA) || !Number.isFinite(priceB)) throw Error('Missing price')
        if (px % 10 === 0 || px === steps) {
          progress.value = px
          start.textContent = px + ' / ' + steps
        }
      }
      el('own').textContent = summarize(a)
      el('other').textContent = summarize(b)
      el('detail').textContent =
        steps +
        ' steps · ' +
        w +
        ' × ' +
        h +
        ' CSS px · DPR ' +
        devicePixelRatio +
        ' · ' +
        dx.toFixed(3) +
        ' px per candle · maximum horizontal mismatch ' +
        drift.toFixed(3) +
        ' px'
    } catch (error) {
      el('own').textContent = el('other').textContent = 'Invalid run'
      el('detail').textContent = 'Comparison failed: ' + error.message
    } finally {
      start.disabled = false
      start.textContent = 'Replay'
    }
  }
}
setup().catch((error) => {
  el('detail').textContent = 'Setup failed: ' + error.message
})
