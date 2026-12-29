import { frames } from '../market/timeline.ts'
import type { Chart, Pixel } from './chart.ts'
import type { Drawing } from './drawings.ts'
import { describeVisit, isNews, type Visit } from './visits.ts'

export interface Dot {
  line: Drawing
  visit: Visit
  x: number
  y: number
}

// What is new on every line, and everything on the selected one.
function visibleDots(chart: Chart): Dot[] {
  const { selection, first, last, bottom, W, frame, newsFrom } = chart
  const dots: Dot[] = []
  for (const [line, list] of chart.lineVisits) {
    const selected = selection?.line === line
    if (selected && selection.moving) continue
    for (const visit of list) {
      if (visit.index < first || visit.index > last) continue
      if (!selected && !isNews(visit, frames[frame], newsFrom)) continue
      const x = chart.x(visit.index)
      const y = chart.y(visit.level)
      if (x >= 0 && x < W && y >= 0 && y < bottom) dots.push({ line, visit, x, y })
    }
  }
  return dots
}

// Like trade markers, these are personal, so they stay off the canvas that images are saved from.
export function paintDots(chart: Chart) {
  const dots = (chart.dots = visibleDots(chart))
  if (!dots.length && !chart.dotLayer) return
  if (!chart.dotLayer) {
    chart.dotLayer = document.createElement('div')
    chart.dotLayer.className = 'dots'
    chart.legend.before(chart.dotLayer)
  }
  const nodes = chart.dotLayer.children as HTMLCollectionOf<HTMLElement>
  while (nodes.length > dots.length) nodes[nodes.length - 1].remove()
  dots.forEach(({ line, visit, x, y }, i) => {
    const node = nodes[i] ?? chart.dotLayer!.appendChild(document.createElement('span'))
    const chosen = chart.selection?.line === line && chart.chosenVisit === visit
    const name = (visit.outcome === 'closed' ? 'closed' : '') + (chosen ? ' chosen' : '')
    if (node.className !== name) node.className = name
    const label = describeVisit(visit)
    if (node.ariaLabel !== label) node.ariaLabel = label
    node.style.transform = `translate(${chart.align(x)}px,${chart.align(y)}px)`
  })
}

// The dot under a press on this line. It is easier to hit than it looks.
export function hitDot(chart: Chart, line: Drawing, [x, y]: Pixel, touch: boolean) {
  let best = touch ? 22 : 10
  let hit: Visit | undefined
  for (const dot of chart.dots ?? []) {
    const distance = Math.hypot(dot.x - x, dot.y - y)
    if (dot.line !== line || distance > best) continue
    best = distance
    hit = dot.visit
  }
  return hit
}
