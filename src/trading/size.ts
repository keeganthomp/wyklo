import type { Chart } from '../chart/chart.ts'
import { type Estimate, marketOrder, watchQuote } from './orders.ts'
import { assets } from '../market/assets.ts'
import { $, moveY, setText } from '../ui/dom.ts'
import { money, price, clamp, val, levelInput } from '../shared/format.ts'
import { holdingUnits } from './units.ts'

const guide = $('fillGuide')
const difference = $('difference')
const bell = $('proceedsAlert')
let level: number | undefined
let label: string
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
  moveY(guide, Math.round(clamp(y, 14, chart.bottom - 14)))
  setText(guide.firstElementChild!, (y < 0 ? '↑ ' : y > chart.bottom ? '↓ ' : '') + label)
}

function limitGuide(chart: Chart, buy: boolean, text: string) {
  const target = val(text)
  if (!target || Number(levelInput(chart.sym, target)) !== target) return hide()
  guide.classList.toggle('sale', !buy)
  label = (buy ? 'Buy limit  ' : 'Sell limit  ') + price(chart.sym, target)
  level = target
  project(chart)
}

function display(chart: Chart, q: Estimate | null | undefined, buy: boolean, hasAmount = true) {
  const ready = current(q)
  if (!buy) setText($('minimum'), money(ready ? q.minimum : undefined))
  if (!ready) {
    hide()
    setText($('get'), '—')
    setText($('fillPrice'), !hasAmount ? '—' : q === undefined ? 'Pricing…' : 'Unavailable')
    setText(difference, hasAmount ? 'Review requests a fresh price.' : '')
    return
  }
  guide.classList.toggle('sale', !buy)
  // This alert follows a number of tokens, and a split would change how many shares that is.
  bell.hidden = buy || !!assets[chart.sym].stock
  setText($('get'), money(q.value))
  const target = price(chart.sym, q.fill)
  label = 'Est. fill  ' + target
  setText($('fillPrice'), target)
  const delta =
    Math.abs(q.difference) < 0.005 ? '$0.00' : (q.difference > 0 ? '+' : '') + money(q.difference)
  const fee = Number.isFinite(q.network) ? 'After costs' : 'Before network costs'
  setText(
    difference,
    !buy && q.network > 0
      ? 'After costs ' + money(q.net) + ' · ' + delta + ' vs market'
      : delta === '$0.00'
        ? fee
        : delta + ' vs market · ' + fee,
  )
  if (level !== q.fill) {
    level = q.fill
    project(chart)
  }
}

export default { holdingUnits, marketOrder, watchQuote, current, hide, project, limitGuide, display }
