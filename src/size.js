import { $, setText } from './dom.js'
import { money, price, clamp } from './core.js'
export { holdingUnits } from './assets.js'
export { marketOrder, watchQuote } from './orders.js'

const guide = $('fillGuide')
const difference = $('difference')
const bell = $('proceedsAlert')
let level, label
export const current = (q) => q && Date.now() < q.expires
export function hide() {
  level = undefined
  guide.hidden = bell.hidden = true
}

// Private DOM layer. The canvas, exports and rooms never receive order details.
export function project(chart) {
  if (!level || !chart.bars.length || !chart.y || chart.bottom < 40) {
    guide.hidden = true
    return
  }
  const y = chart.y(level)
  if (guide.hidden) guide.hidden = false
  guide.classList.toggle('outside', y < 0 || y > chart.bottom)
  guide.style.width = chart.W + 'px'
  guide.style.transform = 'translate3d(0,' + Math.round(clamp(y, 14, chart.bottom - 14)) + 'px,0)'
  setText(guide.firstElementChild, (y < 0 ? '↑ ' : y > chart.bottom ? '↓ ' : '') + 'Est. fill  ' + label)
}

export function display(chart, q, buy, paper, hasAmount = true) {
  const ready = current(q)
  if (!ready) {
    hide()
    setText($('get'), '—')
    setText($('fillPrice'), !hasAmount ? '—' : q === undefined ? 'Pricing…' : 'Unavailable')
    setText(
      difference,
      !hasAmount
        ? ''
        : paper
          ? 'Paper uses market price until quoted.'
          : 'Review requests a fresh price.',
    )
    return
  }
  bell.hidden = buy
  setText($('get'), money(buy ? q.value : q.net))
  label = price(chart.sym, q.fill)
  setText($('fillPrice'), label)
  const delta =
    Math.abs(q.difference) < 0.005 ? '$0.00' : (q.difference > 0 ? '+' : '') + money(q.difference)
  const fee = Number.isFinite(q.network) ? 'After costs' : 'Before network costs'
  setText(difference, delta + ' vs market · ' + fee)
  if (level !== q.fill) {
    level = q.fill
    project(chart)
  }
}

// Keep the chart above the keypad, including safe areas and split view.
new ResizeObserver(([entry]) => {
  const height = entry.borderBoxSize[0]?.blockSize
  if (height) $('workspace').style.setProperty('--ticket-height', height + 'px')
}).observe($('tradePanel'))
