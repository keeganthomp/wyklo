import type { Chart } from '../chart/chart.ts'
import { reducedMotion } from '../shared/motion.ts'
import { findScene, type Scene, type Spot } from './scene.ts'

type Pixel = [x: number, y: number]
interface Move {
  from: number
  to: number
  spot: Spot
  // Pixels away from the spot.
  aside?: Pixel
  draws?: keyof Scene | 'ring'
  // Keeps the name off the candles below, where there is room.
  above?: boolean
}

// Seconds. Everything is drawn by `rest`, fades from `fade`, and the next round starts at `round`.
const rest = 7.1
const fade = 8.6
const round = 9.2
// The labels at the top of the chart, and a name under them.
const headroom = 76
// Room for a name between the last drawing and the prices, in pixels.
const nameRoom = 70
// How long after a mouse leaves the chart the preview comes back.
const returnMs = 1200

// A circle drawn by hand, a little wide and closing past where it began. `turn` runs from 0 to 1.
function ring(turn: number): Pixel {
  const angle = 1 + turn * 6.8
  const size = 1 + 0.24 * turn
  return [20 * size * Math.cos(angle), 14 * size * Math.sin(angle)]
}

// One leads and draws the highs, and the other joins on the lows. The first circles where that line
// touched while the other boxes the quiet stretch.
const script = ({ highs, lows, box }: Scene): Move[][] => [
  [
    { from: 0.1, to: 1.2, spot: highs[0], above: true },
    { from: 1.35, to: 2.95, spot: highs[1], above: true, draws: 'highs' },
    { from: 4, to: 5.3, spot: lows[1], aside: ring(0) },
    { from: 5.4, to: 6.5, spot: lows[1], aside: ring(1), draws: 'ring' },
  ],
  [
    { from: 1.5, to: 2.7, spot: lows[0] },
    { from: 2.85, to: 4.45, spot: lows[1], draws: 'lows' },
    { from: 4.7, to: 5.9, spot: box[0] },
    { from: 6.05, to: 7.05, spot: box[1], draws: 'box' },
  ],
]
// Speeds up and slows down the way a hand does.
const glide = (t: number) => t ** 3 * (t * (6 * t - 15) + 10)
const between = (now: number, from: number, to: number) =>
  Math.min(1, Math.max(0, (now - from) / (to - from)))

// The arrow of a room's cursors. See rooms/pointers.ts.
const cursor = (name: string) =>
  `<span class="who"><svg viewBox="0 0 18 20"><path d="M2 2 6 18 10 11 17 8Z"/></svg><b>${name}</b></span>`

// Shows what a room is like on the homepage's own chart: two people draw and answer each other, then
// swap parts. It is only a drawing. There is no room, no connection and nothing on the chart itself.
// It steps aside for a mouse, stops for good once someone uses the chart, and stands still for
// anyone who prefers less motion.
export function showTogether(chart: Chart, plot: HTMLElement) {
  function look() {
    const first = Math.max(0, Math.ceil(chart.start) + 1)
    const bars = chart.bars.slice(first, Math.floor(chart.start + chart.visible))
    return findScene(bars.filter((b) => chart.tx(b[0]) < chart.W - nameRoom))
  }
  const found = look()
  if (!found) return
  let scene = found
  let parts = script(scene)
  const still = reducedMotion()
  const preview = document.createElement('div')
  preview.id = 'together'
  preview.ariaHidden = 'true'
  preview.innerHTML = `<small>Preview of a room</small><i></i><i></i><i class="box"></i><svg class="ring"><path/></svg>${cursor('Friend')}${cursor('You')}`
  const [highs, lows, box] = preview.querySelectorAll('i')
  const circle = preview.querySelector<SVGElement>('.ring')!
  const shapes = { highs, lows, box, ring: circle }
  const people = [...preview.querySelectorAll<HTMLElement>('.who')]
  let time = still ? rest : 0
  let swapped = false
  // Where each person ended the last round.
  let before: Move[] = []
  const pixel = ({ spot: [t, price], aside: [x, y] = [0, 0] }: Move): Pixel => [
    chart.tx(t) + x,
    chart.y(price) + y,
  ]

  function draw(name: keyof Scene, [x, y]: Pixel, [toX, toY]: Pixel) {
    const { style } = shapes[name]
    if (name === 'box') {
      style.translate = `${Math.min(x, toX)}px ${Math.min(y, toY)}px`
      style.width = Math.abs(toX - x) + 'px'
      style.height = Math.abs(toY - y) + 'px'
    } else {
      style.translate = `${x}px ${y}px`
      style.rotate = Math.atan2(toY - y, toX - x) + 'rad'
      style.width = Math.hypot(toX - x, toY - y) + 'px'
    }
  }
  function circleTo(done: number, [x, y]: Pixel): Pixel {
    const points = Array.from({ length: 49 }, (_, i) => ring((done * i) / 48))
    circle.style.translate = `${x}px ${y}px`
    circle.firstElementChild!.setAttribute('d', 'M' + points.join('L'))
    const [aside, down] = points.at(-1)!
    return [x + aside, y + down]
  }
  // Prices keep moving the scale, and everything stays on its candles.
  function place() {
    const shown = still ? 1 : 1 - between(time, fade, round - 0.1)
    for (const [part, moves] of parts.entries()) {
      const who = people[swapped ? 1 - part : part]
      const start = before[part]
      const [x, y] = pixel(moves[0])
      let at: Pixel = start ? pixel(start) : [x - 90, y + 36]
      for (const move of moves) {
        const { from, to, draws, above } = move
        if (time <= from) break
        const done = glide(between(time, from, to))
        if (draws) shapes[draws].style.opacity = String(shown)
        const end = pixel(move)
        who.classList.toggle('above', !!above && end[1] > headroom)
        const [dx, dy] = [end[0] - at[0], end[1] - at[1]]
        // A free hand moves in a slight curve, and a drawing one follows its line.
        const bow = draws ? 0 : 0.12 * Math.sin(Math.PI * done)
        let hand: Pixel = [at[0] + dx * done - dy * bow, at[1] + dy * done + dx * bow]
        if (draws === 'ring') hand = circleTo(done, pixel({ ...move, aside: undefined }))
        else if (draws) draw(draws, at, hand)
        at = hand
      }
      who.style.transform = `translate(${at[0]}px, ${at[1]}px)`
    }
  }
  function next() {
    time -= round
    // The same two cursors carry on, in each other's part.
    before = parts.map((moves) => moves.at(-1)!).reverse()
    swapped = !swapped
    scene = look() ?? scene
    parts = script(scene)
    for (const { style } of Object.values(shapes)) style.opacity = '0'
  }
  let last: number | undefined
  let request = 0
  function tick(now: number) {
    // A page that was hidden or busy carries on from where it was.
    time += Math.min(50, now - (last ?? now)) / 1000
    last = now
    if (time >= round) next()
    place()
    request = requestAnimationFrame(tick)
  }
  let seen = true
  let away = false
  function sync() {
    preview.classList.toggle('gone', away)
    cancelAnimationFrame(request)
    last = undefined
    if (!still && seen && !away) request = requestAnimationFrame(tick)
  }
  place()
  chart.latest.before(preview)
  sync()

  const watcher = new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting
    sync()
  })
  watcher.observe(plot)
  const leaving = new AbortController()
  const { signal } = leaving
  let returning: ReturnType<typeof setTimeout>
  function hide() {
    clearTimeout(returning)
    if (away) return
    away = true
    sync()
  }
  function comeBack() {
    clearTimeout(returning)
    returning = setTimeout(() => {
      away = false
      sync()
    }, returnMs)
  }
  function leave() {
    leaving.abort()
    watcher.disconnect()
    hide()
    // Without motion there is no fade to wait for.
    void Promise.allSettled(preview.getAnimations().map((a) => a.finished)).then(() => preview.remove())
  }
  for (const type of ['pointerdown', 'pointermove']) plot.addEventListener(type, hide, { signal })
  // A touch that scrolls the page is canceled, so it never counts as using the chart.
  for (const type of ['pointerleave', 'pointercancel']) plot.addEventListener(type, comeBack, { signal })
  plot.addEventListener('pointerup', leave, { signal })
  document.addEventListener('keydown', leave, { signal })
  return place
}
