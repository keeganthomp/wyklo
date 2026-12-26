import type { Chart } from '../chart/chart.ts'
import { findLevel } from './pair.ts'

// The arrow of a room's cursors. See rooms/pointers.ts.
const cursor = (name: string) =>
  `<span class="who"><svg viewBox="0 0 18 20"><path d="M2 2 6 18 10 11 17 8Z"/></svg><b>${name}</b></span>`

// Shows what a room is like on the homepage's own chart: a friend draws a level and you join them.
// It is only a drawing. There is no room, no connection and nothing on the chart itself. It plays
// once in CSS, which stands still for anyone who prefers less motion, and leaves at the first touch.
export function showTogether(chart: Chart, plot: HTMLElement) {
  const first = Math.max(0, Math.ceil(chart.start))
  const end = Math.min(chart.bars.length, Math.floor(chart.start + chart.visible))
  const level = findLevel(chart.bars.slice(first, end))
  if (!level) return
  const [from, to] = [level.from, level.to].map((i) => chart.bars[first + i][0])
  const preview = document.createElement('div')
  preview.id = 'together'
  preview.ariaHidden = 'true'
  preview.classList.toggle('above', level.above)
  preview.innerHTML = `<small>Preview of a room</small><div><i></i>${cursor('Friend')}${cursor('You')}</div>`
  const line = preview.querySelector('div')!
  // Prices keep moving the scale, and the line stays on its candles.
  function place() {
    const left = chart.tx(from)
    line.style.translate = `${left}px ${chart.y(level!.price)}px`
    line.style.setProperty('--length', chart.tx(to) - left + 'px')
  }
  place()
  chart.latest.before(preview)
  const leaving = new AbortController()
  function leave() {
    leaving.abort()
    preview.classList.add('gone')
    // Without motion there is no fade to wait for.
    void Promise.allSettled(preview.getAnimations().map((a) => a.finished)).then(() => preview.remove())
  }
  const { signal } = leaving
  for (const type of ['pointerdown', 'pointermove', 'wheel'])
    plot.addEventListener(type, leave, { signal, passive: true })
  document.addEventListener('keydown', leave, { signal })
  return place
}
