import { parseLocation, describe, fragment, revealLocation } from '../chart/location.ts'
import type { Chart } from '../chart/chart.ts'
import { chartHash } from '../shared/hosts.ts'
import { notify } from '../ui/dialogs.ts'
import { icon } from '../ui/icons.ts'
import { blocked } from './follow.ts'

let clock: Intl.DateTimeFormat | undefined
// Store only the public chart fragment, so older room clients still see a
// readable market and level. Never turn arbitrary message text into a URL.
function attachment(text: string) {
  if (!text.startsWith(chartHash)) return
  const end = text.indexOf('\n')
  const level = parseLocation(text.slice(chartHash.length, end < 0 ? undefined : end))
  if (!level) return
  return { level, note: end < 0 ? '' : text.slice(end + 1) }
}

export function preview(text: string) {
  const item = attachment(text)
  return item ? describe(item.level) + (item.note ? ' · ' + item.note : '') : text
}

export function messageBody(
  text: string,
  chart: Chart,
  peek: () => void,
  draft: (level: number) => void,
) {
  const body = document.createElement('span')
  body.dir = 'auto'
  const item = attachment(text)
  if (!item) {
    body.textContent = text
    return body
  }
  const { level, note } = item
  const link = document.createElement('a')
  link.href = '/app' + fragment(level)
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.dir = 'ltr'
  link.innerHTML = icon('link')
  const title = document.createElement('strong')
  title.textContent = describe(level)
  const time = document.createElement('time')
  const date = new Date(level.time * 1000)
  time.dateTime = date.toISOString()
  // The chart runs on UTC, so the same candle has to read the same here.
  clock ??= new Intl.DateTimeFormat('en-GB', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })
  time.textContent = clock.format(date) + ' UTC'
  link.append(title, time)
  link.onclick = async (event) => {
    // A reference to another market opens independently of the shared board.
    if (
      chart.sym !== level.symbol ||
      chart.frame !== level.frame ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return
    event.preventDefault()
    if (blocked()) return
    // Whoever shared it may have scrolled back further.
    const reveal = () => revealLocation(chart, level)
    if (!reveal() && !((await chart.events.reach?.(level.time)) && reveal()))
      return notify('Candle unavailable in this chart')
    peek()
  }
  // Message text never supplies a side, amount, action or trading mode.
  const action = document.createElement('button')
  action.type = 'button'
  action.className = 'draftLevel'
  action.textContent = 'Draft'
  action.title = 'Private paper order'
  action.setAttribute('aria-label', 'Draft paper order at ' + describe(level))
  action.onclick = () => {
    if (blocked()) return
    if (chart.sym !== level.symbol || chart.frame !== level.frame)
      return notify('This level belongs to a different chart.')
    draft(level.price)
  }
  body.classList.add('sharedLevel')
  body.append(link, action)
  if (note) {
    const comment = document.createElement('bdi')
    comment.textContent = note
    body.append(comment)
  }
  return body
}
