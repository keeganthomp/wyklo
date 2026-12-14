import type { Chart } from '../chart/chart.ts'
import type { bindTicket } from './ticket.ts'
import { price, levelInput } from '../shared/format.ts'
import { $, on, setText } from './dom.ts'
import { choice, dialog, dismiss, toast } from './dialogs.ts'

// Keep one set of buttons and handlers for the lifetime of the chart. A touch
// pin offers both sides directly. Desktop drawing selections retain their menu.
export function bindLevels(chart: Chart, ticket: ReturnType<typeof bindTicket>) {
  const actions = $('levelActions')
  let high = false
  function selectedLevel() {
    if (chart.pinned) return chart.pinned[1]
    const selected = chart.selection
    if (selected?.anchor && !selected.moving) return selected.line.points[selected.anchor.y][1]
    return undefined
  }
  function position() {
    const level = selectedLevel()
    if (!level) return
    const y = chart.y(level)
    // Switch edges only when the current tray would cover the selected price.
    const next = high ? y > Math.min(98, chart.h / 2) : y > Math.max(chart.h - 105, chart.h / 2)
    if (high !== next) {
      high = next
      actions.classList.toggle('high', high)
    }
  }
  function show(value?: number) {
    actions.hidden = value === undefined || !levelInput(chart.sym, value)
    if (actions.hidden) return
    const pin = !!chart.pinned
    actions.classList.toggle('pinned', pin)
    $('levelBuy').hidden = $('levelSell').hidden = !pin
    $('levelOrder').hidden = pin
    $('levelClose').setAttribute('aria-label', pin ? 'Unpin price' : 'Deselect drawing')
    setText($('levelPrice'), price(chart.sym, value))
    position()
  }
  on('levelClose', () => (chart.pinned ? chart.unpin() : chart.setTool('cross')))
  on('levelAlert', () => {
    const level = selectedLevel()
    return level ? ticket.alertAt(level) : undefined
  })
  for (const id of ['levelBuy', 'levelSell'])
    on(id, () => {
      if (chart.pinned) ticket.orderAt(chart.pinned[1], id === 'levelBuy')
    })
  on('levelOrder', () => {
    const level = selectedLevel()
    if (!level || chart.pinned) return
    const current = chart.selection
    choice(
      chart.sym + ' at ' + price(chart.sym, level),
      [
        ['buy', 'Prepare buy order'],
        ['sell', 'Prepare sell order'],
      ],
      async (side) => {
        await dismiss(dialog)
        if (current !== chart.selection || selectedLevel() !== level) toast('Select the level again')
        else ticket.orderAt(level, side === 'buy')
      },
    )
  })
  return { position, show }
}
