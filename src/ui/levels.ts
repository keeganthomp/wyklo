import type { Chart } from '../chart/chart.ts'
import type { bindTicket } from './ticket.ts'
import { price, levelInput } from '../shared/format.ts'
import { $, on, setText } from './dom.ts'

// Pins and explicit handles carry a price. Selecting the body of a trend
// line or dragging a handle does not identify a committed level.
export function selectedLevel(chart: Chart) {
  if (chart.pinned) return chart.pinned[1]
  const selected = chart.selection
  if (selected?.anchor && !selected.moving) return selected.line.points[selected.anchor.y][1]
  return undefined
}

export function bindLevels(chart: Chart, ticket: ReturnType<typeof bindTicket>) {
  const actions = $('levelActions')
  let high = false
  function position() {
    const level = selectedLevel(chart)
    if (!level) return
    const y = chart.y(level)
    // Switch edges only when the current tray would cover the selected price.
    const next = high ? y > Math.min(98, chart.h / 2) : y > Math.max(chart.h - 105, chart.h / 2)
    if (high !== next) {
      // An open tray switches edges while transparent, without crossing candles.
      if (actions.offsetWidth && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const top = { top: 'var(--tray-top)', bottom: 'auto' }
        const bottom = { top: 'auto', bottom: 'var(--tray-bottom)' }
        const from = high ? top : bottom
        const to = high ? bottom : top
        // Leave opacity to the independent pin and order-panel transitions.
        actions.animate(
          [
            { ...from, filter: 'none', easing: 'ease-in' },
            { ...from, filter: 'opacity(0)', offset: 0.38 },
            { ...to, filter: 'opacity(0)', offset: 0.48, easing: 'ease-out' },
            { ...to, filter: 'none' },
          ],
          160,
        )
      }
      high = next
      actions.classList.toggle('high', high)
    }
  }
  function show(value?: number) {
    setText($('chartReadout'), '')
    if (value === undefined || !levelInput(chart.sym, value)) {
      if (document.activeElement && actions.contains(document.activeElement))
        chart.el.focus({ preventScroll: true })
      // A visual exit can outlive the pin. Disable every action immediately.
      actions.inert = true
      actions.hidden = true
      return
    }
    position()
    $('roomPin').hidden = !chart.room || !chart.pinned
    $('levelClose').setAttribute('aria-label', chart.pinned ? 'Unpin price' : 'Deselect drawing')
    setText($('levelPrice'), price(chart.sym, value))
    actions.inert = false
    actions.hidden = false
  }
  on('levelClose', () => {
    if (chart.pinned) chart.unpin()
    else chart.setTool('cross')
  })
  on('levelAlert', () => {
    const level = selectedLevel(chart)
    return level ? ticket.alertAt(level) : undefined
  })
  for (const id of ['levelBuy', 'levelSell'])
    on(id, () => {
      const level = selectedLevel(chart)
      if (level) ticket.orderAt(level, id === 'levelBuy')
    })
  return { position, show }
}
