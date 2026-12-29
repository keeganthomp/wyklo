import { frames } from '../market/timeline.ts'
import { clamp } from '../shared/format.ts'
import type { Chart, Pixel } from './chart.ts'
import type { Drawing } from './drawings.ts'
import { describeVisit, isNews, type Visit } from './visits.ts'

export interface Dot {
  line: Drawing
  visit: Visit
  x: number
  y: number
  // It is further back than the screen shows, and this points the way.
  away?: boolean
}
const awayInset = 14
const nameOf = ({ key }: Drawing, { id }: Visit) => key + ':' + id

// What is new on every line, and everything on the selected one.
function visibleDots(chart: Chart): Dot[] {
  const { selection, first, last, bottom, W, frame, newsFrom, shown } = chart
  const dots: Dot[] = []
  let away: Dot | undefined
  for (const [line, list] of chart.lineVisits) {
    const selected = selection?.line === line
    if (selected && selection.moving) continue
    for (const visit of list) {
      const news = isNews(visit, frames[frame], newsFrom)
      if (news && visit.index < first && !shown.has(nameOf(line, visit))) {
        const y = clamp(chart.y(visit.level), awayInset, bottom - awayInset)
        if (!away || visit.last > away.visit.last) away = { line, visit, x: awayInset, y, away: true }
      }
      if (visit.index < first || visit.index > last || (!selected && !news)) continue
      const x = chart.x(visit.index)
      const y = chart.y(visit.level)
      if (x >= 0 && x < W && y >= 0 && y < bottom) dots.push({ line, visit, x, y })
    }
  }
  for (const { line, visit } of dots) shown.add(nameOf(line, visit))
  if (away && !selection) dots.push(away)
  return dots
}

// Drawings are watched past where they end. Show where, for the selected one and any with news.
function ahead({ selection, lineVisits, tx, y, W }: Chart, dots: Dot[]) {
  const lines = new Set(dots.map((dot) => dot.line))
  if (selection && !selection.moving && lineVisits.has(selection.line)) lines.add(selection.line)
  let path = ''
  for (const { kind, points } of lines) {
    if (!points[1]) continue
    const [[x, top], [end, bottom]] = points
      .map(([time, price]) => [tx(time), y(price)])
      .toSorted((a, b) => a[0] - b[0])
    if (end >= W || (kind === 'trend' && end === x)) continue
    if (kind === 'rect') path += `M${end} ${top}H${W}M${end} ${bottom}H${W}`
    else path += `M${end} ${bottom}L${W} ${bottom + ((bottom - top) / (end - x)) * (W - end)}`
  }
  return path
}

// Like trade markers, these are personal, so they stay off the canvas that images are saved from.
export function paintDots(chart: Chart) {
  const dots = (chart.dots = visibleDots(chart))
  const path = ahead(chart, dots)
  if (!dots.length && !path && !chart.dotLayer) return
  if (!chart.dotLayer) {
    chart.dotLayer = document.createElement('div')
    chart.dotLayer.className = 'dots'
    chart.dotLayer.innerHTML = '<svg><path/></svg>'
    chart.legend.before(chart.dotLayer)
  }
  const nodes = chart.dotLayer.children as HTMLCollectionOf<HTMLElement>
  const trail = nodes[0].firstElementChild!
  if (trail.getAttribute('d') !== path) trail.setAttribute('d', path)
  while (nodes.length > dots.length + 1) nodes[nodes.length - 1].remove()
  dots.forEach(({ line, visit, x, y, away }, i) => {
    const node = nodes[i + 1] ?? chart.dotLayer!.appendChild(document.createElement('span'))
    const chosen = chart.selection?.line === line && chart.chosenVisit === visit
    const name = away ? 'away' : (visit.outcome === 'closed' ? 'closed' : '') + (chosen ? ' chosen' : '')
    if (node.className !== name) node.className = name
    const label = describeVisit(visit)
    if (node.ariaLabel !== label) node.ariaLabel = label
    node.style.transform = `translate(${chart.align(x)}px,${chart.align(y)}px)`
  })
}

// The dot under a press. It is easier to hit than it looks, except over another drawing.
export function hitDot(chart: Chart, [x, y]: Pixel, touch: boolean, over?: Drawing) {
  let best = touch ? 22 : 10
  let hit: Dot | undefined
  for (const dot of chart.dots ?? []) {
    const distance = Math.hypot(dot.x - x, dot.y - y)
    if (distance > best || (over && over !== dot.line && distance > 6)) continue
    best = distance
    hit = dot
  }
  return hit
}
