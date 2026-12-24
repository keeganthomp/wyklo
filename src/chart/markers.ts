import type { Ticker } from '../market/assets.ts'
import { type Candle, type Frame, frames, candleIndex } from '../market/timeline.ts'
import type { Trade } from '../rooms/protocol.ts'
import type { Chart } from './chart.ts'
import { money } from '../shared/format.ts'

interface Marker {
  i: number
  k: number
  node: HTMLElement
  gap: number
}

// Reindex only when fills, history, or intervals change. Gaps get no invented candles.
export function groupTrades(trades: Trade[], symbol: Ticker, frame: Frame, bars: Candle[]) {
  const groups = new Map<number, [Trade[], Trade[]]>()
  for (const trade of trades) {
    if (trade.symbol !== symbol) continue
    const t = trade.at / 1000
    const lo = candleIndex(bars, t)
    if (lo < 0 || t >= bars[lo][0] + frames[frame]) continue
    if (!groups.has(lo)) groups.set(lo, [[], []])
    groups.get(lo)![trade.buy ? 0 : 1].push(trade)
  }
  return groups
}

function describe(trades: Trade[], buy: boolean) {
  const entries = trades.map((t) => {
    const mode = t.paper ? 'Paper' : 'Live'
    return t.name ? t.name + ' · ' + mode : mode + ' ' + money(t.dollars)
  })
  return (
    (buy ? 'Buy' : 'Sell') +
    (entries.length > 1 ? ' ×' + entries.length : '') +
    ' · ' +
    entries.slice(0, 2).join(', ') +
    (entries.length > 2 ? ' …' : '')
  )
}

// Keep personal fills off exported canvases, shared drawings and the pointer surface.
export function markers(chart: Chart, trades: Trade[]) {
  const groups = groupTrades(trades, chart.sym, chart.frame, chart.bars)
  const labels = new Map<number, string>()
  const nodes: Marker[] = []
  const layer = document.createElement('div')
  layer.className = 'fills'
  for (const [i, sides] of groups) {
    const descriptions: string[] = []
    sides.forEach((side, k) => {
      if (!side.length) return
      const node = document.createElement('span')
      const description = describe(side, !k)
      descriptions.push(description)
      node.textContent = k ? 'S' : 'B'
      node.className = k ? 'sell' : 'buy'
      node.setAttribute('aria-label', description)
      layer.append(node)
      nodes.push({ i, k, node, gap: Infinity })
    })
    labels.set(i, descriptions.join(' · '))
  }
  // Reduce only neighboring markers when zoomed out.
  const lastSide: Marker[] = []
  for (const marker of nodes.sort((a, b) => a.i - b.i)) {
    const previous = lastSide[marker.k]
    if (previous) {
      marker.gap = marker.i - previous.i
      previous.gap = Math.min(previous.gap, marker.gap)
    }
    lastSide[marker.k] = marker
  }
  chart.legend.before(layer)
  return {
    layer,
    labels,
    paint() {
      const { bars, x, y, first, last, opts, dx, bottom, W } = chart
      for (const { i, k, node, gap } of nodes) {
        if (i < first || i > last) {
          if (!node.hidden) node.hidden = true
          continue
        }
        const size = dx * gap < 19 ? 5 : 16
        node.classList.toggle('dense', size === 5)
        const px = x(i)
        const py = y(bars[i][opts.type === 'candles' ? (k ? 2 : 3) : 4]) + (k ? -1 : 1) * (size / 2 + 5)
        const hidden = px < 0 || px >= W || py < 0 || py >= bottom
        if (node.hidden !== hidden) node.hidden = hidden
        if (!hidden)
          node.style.transform =
            'translate(' + Math.round(px - size / 2) + 'px,' + Math.round(py - size / 2) + 'px)'
      }
    },
  }
}
