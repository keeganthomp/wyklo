import { assets } from '../market/assets.ts'
import { money, number } from '../shared/format.ts'
import { palette } from '../shared/palette.ts'
import { candleGrid, paintSeries } from './candles.ts'
import type { Chart } from './chart.ts'
import { studies } from './indicators.ts'
import { label } from './ink.ts'

const { raise, ink, quiet, up, down } = palette
export type Panel = 'rsi' | 'macd'
export const panelTypes: Panel[] = ['rsi', 'macd']

export function panelLabels(chart: Chart, i: number) {
  return (chart.panelValues[i] ??= chart.panels.map((k) => {
    const v = chart.ind[k]![i]
    return studies[k][0] + '   ' + (k === 'rsi' ? number(v) : money(v, assets[chart.sym].digits + 2))
  }))
}

function paintRsi(chart: Chart, base: number) {
  const { c, w, W, panelHeight } = chart
  const pos = (v: number) => base + panelHeight * (1 - v / 100)
  c.fillStyle = ink + '0a'
  c.fillRect(0, pos(70), W, panelHeight * 0.4)
  for (const level of [30, 70]) {
    chart.across(c, pos(level), W, raise, [2, 4])
    label(c, level, w - 9, pos(level), quiet, 'right')
  }
  return pos
}

function paintMacd(chart: Chart, base: number) {
  const { c, W, first, last, ind, panelHeight } = chart
  const data = ind.macd!
  const signal = ind.signal!
  let peak = 1e-12
  // A new market has no averages for its first candles.
  for (let i = first; i <= last; i++)
    peak = Math.max(
      peak,
      Math.abs(data[i]) || 0,
      Math.abs(signal[i]) || 0,
      Math.abs(data[i] - signal[i]) || 0,
    )
  const pos = (v: number) => base + panelHeight * (0.5 - (0.39 * v) / peak)
  chart.across(c, pos(0), W, palette.soft)
  const zero = chart.align(pos(0))
  const { body, bodyAt } = candleGrid(chart)
  for (let i = first; i <= last; i++) {
    const d = data[i] - signal[i]
    if (!Number.isFinite(d)) continue
    c.fillStyle = (d > 0 ? up : down) + '83'
    c.fillRect(bodyAt(i), zero, body, chart.align(pos(d)) - zero)
  }
  paintSeries(chart, signal, quiet, 1.5, pos)
  return pos
}

// The studies with a scale of their own, stacked under the price pane.
export function paintPanels(chart: Chart, shown: Panel[]) {
  const { c, w, ind, last, bottom, panelHeight, panelLeft } = chart
  shown.forEach((k, j) => {
    const base = bottom + j * panelHeight
    const color = studies[k][1]
    chart.across(c, base + 0.5, w, raise)
    const pos = k === 'rsi' ? paintRsi(chart, base) : paintMacd(chart, base)
    paintSeries(chart, ind[k]!, color, 1.5, pos)
    label(c, panelLabels(chart, last)[j], panelLeft, base + 15, color)
  })
}
