import type { Chart } from '../chart/chart.ts'
import { type Estimate, marketOrder, watchQuote } from './orders.ts'
import { $, setText } from '../ui/dom.ts'
import { money, price, clamp } from '../shared/format.ts'
import { holdingUnits } from './units.ts'

const guide = $('fillGuide')
const difference = $('difference')
const bell = $('proceedsAlert')
let level: number | undefined, label: string
const current = (q?: Estimate | null): q is Estimate => !!q && Date.now() < q.expires
function hide() {
  level = undefined
  guide.hidden = bell.hidden = true
}

// Private DOM layer. The canvas, exports and rooms never receive order details.
function project(chart: Chart) {
  if (!level || !chart.bars.length || !chart.y || chart.bottom < 40) {
    guide.hidden = true
    return
  }
  const y = chart.y(level)
  if (guide.hidden) guide.hidden = false
  guide.classList.toggle('outside', y < 0 || y > chart.bottom)
  guide.style.width = chart.W + 'px'
  guide.style.transform = 'translate3d(0,' + Math.round(clamp(y, 14, chart.bottom - 14)) + 'px,0)'
  setText(
    guide.firstElementChild!,
    (y < 0 ? '↑ ' : y > chart.bottom ? '↓ ' : '') + 'Est. fill  ' + label,
  )
}

function display(
  chart: Chart,
  q: Estimate | null | undefined,
  buy: boolean,
  paper: boolean,
  hasAmount = true,
) {
  const ready = current(q)
  if (!buy) setText($('minimum'), money(ready ? q.minimum : undefined))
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
  setText($('get'), money(q.value))
  label = price(chart.sym, q.fill)
  setText($('fillPrice'), label)
  const delta =
    Math.abs(q.difference) < 0.005 ? '$0.00' : (q.difference > 0 ? '+' : '') + money(q.difference)
  const fee = Number.isFinite(q.network) ? 'After costs' : 'Before network costs'
  setText(
    difference,
    !buy && q.network > 0
      ? 'After costs ' + money(q.net) + ' · ' + delta + ' vs market'
      : delta + ' vs market · ' + fee,
  )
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

export default { holdingUnits, marketOrder, watchQuote, current, hide, project, display }
