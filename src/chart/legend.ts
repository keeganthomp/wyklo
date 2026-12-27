import { daySeconds } from '../market/timeline.ts'
import { compact, percent, price } from '../shared/format.ts'
import { rows } from '../ui/dom.ts'
import { direction } from './candles.ts'
import type { Chart } from './chart.ts'
import { studies, type Study } from './indicators.ts'

const order: Study[] = ['fast', 'slow', 'sma', 'vwap', 'bands', 'volume']

// Only the built-in study names and colors are markup. Prices update in place.
function build(chart: Chart) {
  chart.legendStudies = chart.activeStudies
  chart.keys = order.filter((k) => chart.activeStudies.includes(k))
  chart.legend.innerHTML =
    '<section>O<span></span> H<span></span> L<span></span> C<span></span> <b></b></section>' +
    rows(chart.keys, (k) => `<div>${studies[k][0]}<span style="color:${studies[k][1]}"></span></div>`)
  chart.values = Array.from(chart.legend.querySelectorAll('span, b'), (el) =>
    el.appendChild(document.createTextNode('')),
  )
}

function readout(chart: Chart, i: number) {
  const { bars, ind, sym, keys } = chart
  const b = bars[i]
  const partial =
    ind.vwap &&
    bars[0][0] % daySeconds &&
    Math.floor(b[0] / daySeconds) === Math.floor(bars[0][0] / daySeconds)
  return (chart.readouts[i] ??= [
    price(sym, b[1]),
    price(sym, b[2]),
    price(sym, b[3]),
    price(sym, b[4]),
    percent(100 * (b[4] / b[1] - 1)),
    ...keys.map((k) => {
      if (k === 'volume') return '$' + compact(b[5])
      const value = price(sym, ind[k]![i])
      return k === 'vwap' && partial ? value + ' · partial' : value
    }),
  ])
}

// The values of one candle: the one being read, or the newest.
export function updateLegend(chart: Chart, i: number, reading: boolean) {
  const key = reading ? i : -i - 1
  if (chart.legendKey === key) return
  chart.legendKey = key
  const { legend } = chart
  legend.classList.toggle('reading', reading)
  if (chart.legendStudies !== chart.activeStudies) build(chart)
  const info = reading && chart.fills?.labels.get(i)
  if (info || chart.tradeInfo) {
    if (!chart.tradeInfo?.isConnected)
      chart.tradeInfo = legend.appendChild(document.createElement('aside'))
    chart.tradeInfo.textContent = info || ''
  }
  if (reading) legend.style.setProperty('--direction', direction(chart.bars[i]))
  const labels = readout(chart, i)
  for (let j = reading ? 0 : 5; j < labels.length; j++)
    if (chart.values[j].data !== labels[j]) chart.values[j].data = labels[j]
}
