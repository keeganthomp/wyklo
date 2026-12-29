import { reducedMotion } from '../shared/motion.ts'
import type { Chart } from '../chart/chart.ts'
import type { bindTicket } from './ticket.ts'
import { price, levelInput } from '../shared/format.ts'
import { describeVisit } from '../chart/visits.ts'
import { fullTime } from '../chart/time-axis.ts'
import { serverTime } from '../shared/clock.ts'
import { $, on, setText } from './dom.ts'

const dayOf = (seconds: number) => Math.floor(seconds / 86400)

export function bindLevels(chart: Chart, ticket: ReturnType<typeof bindTicket>) {
  const actions = $('levelActions')
  const story = $('levelStory') as HTMLButtonElement
  const bell = $('levelAlert')
  let high = false
  // The price the tray is about: a pinned one, a selected horizontal line, or the visit being read
  // on any other drawing.
  function current() {
    if (chart.pinned) return chart.pinned[1]
    const { line, moving } = chart.selection ?? {}
    if (moving) return undefined
    return line?.kind === 'horizontal' ? line.points[0][1] : chart.chosenVisit?.level
  }
  // A room names its own lines. Others can move those, so their alert stays where it was set.
  function lineKey() {
    const line = chart.pinned ? undefined : chart.selection?.line
    return line?.key ?? line?.uid
  }
  // A line says what price last did there, and one tap on its bell is enough.
  function describe(level: number) {
    const lined = !chart.pinned
    const visit = lined ? chart.chosenVisit : undefined
    const key = lineKey()
    const set = !!key && ticket.hasAlert(key, level)
    actions.classList.toggle('lined', lined)
    // An alert needs one price, which a sloped line or a box doesn't have.
    bell.hidden = lined && chart.selection?.line.kind !== 'horizontal'
    bell.classList.toggle('set', set)
    if (lined) bell.ariaPressed = String(set)
    else bell.removeAttribute('aria-pressed')
    bell.ariaHasPopup = lined ? null : 'dialog'
    bell.title = lined ? 'Alert at this line' : 'Set price alert (A)'
    $('levelPrice').hidden = !!visit
    story.hidden = !visit
    if (!visit) return
    const away = visit.index < chart.first ? 'before' : visit.index > chart.last ? 'after' : ''
    if (story.dataset.away !== away) story.dataset.away = away
    story.disabled = !away
    const [words, time] = story.children as HTMLCollectionOf<HTMLElement>
    setText(words, describeVisit(visit))
    const today = dayOf(visit.time) === dayOf(serverTime() / 1000)
    setText(time, today ? fullTime(visit.time).slice(-5) : fullTime(visit.time))
  }
  function position() {
    const level = current()
    if (!level) return
    describe(level)
    const y = chart.y(level)
    // Switch edges only when the current tray would cover the selected price.
    const next = high ? y > Math.min(98, chart.h / 2) : y > Math.max(chart.h - 105, chart.h / 2)
    if (high !== next) {
      // An open tray switches edges while transparent, without crossing candles.
      if (actions.offsetWidth && !reducedMotion()) {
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
  function show() {
    const level = current()
    setText($('chartReadout'), '')
    if (level === undefined || !levelInput(chart.sym, level)) {
      if (document.activeElement && actions.contains(document.activeElement))
        chart.el.focus({ preventScroll: true })
      // A visual exit can outlive the price. Disable every action immediately.
      actions.inert = true
      actions.hidden = true
      return
    }
    position()
    $('roomPin').hidden = !chart.room || !chart.pinned
    setText($('levelPrice'), price(chart.sym, level))
    actions.inert = false
    actions.hidden = false
  }
  on('levelClose', () => {
    if (chart.pinned) return chart.unpin()
    chart.deselect()
    chart.hover()
  })
  on('levelAlert', async () => {
    const level = current()
    if (!level) return
    if (chart.pinned) return ticket.alertAt(level)
    const key = lineKey()
    if (key) await ticket.toggleAlert(key, level)
  })
  on('levelStory', () => chart.showVisit())
  for (const id of ['levelBuy', 'levelSell'])
    on(id, () => {
      const level = chart.pinned?.[1]
      if (level) ticket.orderAt(level, id === 'levelBuy')
    })
  return { position, show }
}
