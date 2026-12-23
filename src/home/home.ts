import { fresh, validUntil } from '../market/market.ts'
import { frames, isFrame, type Candle } from '../market/timeline.ts'
import { number, percent, price } from '../shared/format.ts'
import { SolPreview } from './preview.ts'
import { landscape, terrainMesh } from './terrain.ts'
// Older invites predate the dedicated workspace route.
function followInvite() {
  if (location.hash.startsWith('#room=')) location.replace('/app' + location.hash)
}
followInvite()
window.addEventListener('hashchange', followInvite)

const panel = document.querySelector<HTMLElement>('#preview')!
const quote = document.querySelector<HTMLElement>('#quote')!
const example = document.querySelector<HTMLElement>('#room-demo')!
const rooms = document.querySelector<HTMLButtonElement>('#rooms')!
const motion = matchMedia('(prefers-reduced-motion: no-preference)')
let demo: ReturnType<typeof import('./room-demo.ts').roomDemo> | undefined
let chosen = false
const showingRoom = () => rooms.getAttribute('aria-pressed') === 'true'
function illustrate(create: typeof import('./room-demo.ts').roomDemo) {
  demo ??= create(example, motion, (value) => price('SOL', value))
  demo.start()
  redraw()
}
const expand = document.querySelector<HTMLButtonElement>('#expand')!
const terminal = document.querySelector<HTMLElement>('.terminal')!
const controls = document.querySelectorAll<HTMLButtonElement>('.features button')
const intervals = document.querySelectorAll<HTMLButtonElement>('#frames button')
const amounts = quote.querySelectorAll('button')

function press(group: NodeListOf<HTMLButtonElement>, selected: HTMLButtonElement) {
  group.forEach((b) => b.setAttribute('aria-pressed', String(b === selected)))
}

// Allocate the backing store only on resize.
type Paint = (ctx: CanvasRenderingContext2D, w: number, h: number) => void
function surface(id: string, paint: Paint) {
  const el = document.querySelector<HTMLCanvasElement>(id)!
  const ctx = el.getContext('2d')!
  let width = 0,
    height = 0
  const redraw = () => {
    if (!width || !height) return
    ctx.clearRect(0, 0, width, height)
    paint(ctx, width, height)
  }
  new ResizeObserver(([entry]) => {
    width = entry.contentRect.width
    height = entry.contentRect.height
    const ratio = Math.min(devicePixelRatio, 2)
    el.width = Math.round(width * ratio)
    el.height = Math.round(height * ratio)
    ctx.scale(ratio, ratio)
    redraw()
  }).observe(el)
  return redraw
}

if (!location.hash.startsWith('#room=')) {
  const still = document.querySelector<HTMLCanvasElement>('#terrain')!
  const takeLandscape = landscape(still, motion)
  // First paint and navigation never wait for animation code or a GPU context.
  window.addEventListener('load', () => {
    if (!motion.matches || navigator.connection?.saveData) {
      takeLandscape()
      return
    }
    const start = async () => {
      if (!motion.matches || navigator.connection?.saveData) {
        takeLandscape()
        return
      }
      if (document.hidden) {
        document.addEventListener('visibilitychange', start, { once: true })
        return
      }
      try {
        const [{ mountains, roomDemo }, prepared] = await Promise.all([
          import('./room-demo.ts'),
          takeLandscape(),
        ])
        await mountains(still, terrainMesh, motion, prepared)
        // Give the terrain its first paint before starting the cursor.
        requestAnimationFrame(() => {
          if (!chosen && motion.matches) {
            press(controls, rooms)
            illustrate(roomDemo)
          }
        })
      } catch {
        // The original canvas remains usable offline and without GPU support.
      }
    }
    // Keep optional motion off the initial render path.
    setTimeout(() => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(start)
      else void start()
    }, 480)
  })
}

const market = new SolPreview()
const headline = document.querySelector('.bar b')!
const change = document.querySelector('.change')!
const feed = document.querySelector('.feed')!
const status = document.querySelector<HTMLElement>('#chart-status')!
const time = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
})
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

const redraw = surface('#candles', (ctx, w, h) => {
  const bars = market.chartBars()
  status.hidden = !!bars
  if (!bars) {
    example.hidden = true
    return
  }
  const plot = w - 76
  const count = Math.min(bars.length, Math.max(12, Math.round(plot / 8)))
  const step = (plot * 0.95) / count
  const body = Math.max(2, Math.min(8, Math.round(0.66 * step)))
  const floor = h - 58
  const visible = bars.slice(-count)
  let low = Infinity,
    high = -Infinity,
    volume = 1
  for (const bar of visible) {
    low = Math.min(low, bar[3])
    high = Math.max(high, bar[2])
    volume = Math.max(volume, bar[5])
  }
  const middle = (high + low) / 2
  const span = Math.max(high - low, 0.006)
  const y = (value: number) => 17 + (floor - 17) * (0.5 - (value - middle) / span)
  const x = (i: number) => Math.round((i + 0.5) * step)
  const last = visible.at(-1)!
  const live = last[4] === fresh(market.tick) && market.tick!.tickTime >= last[0] * 1000
  const level = y(last[4])
  ctx.font = '12px Inter, sans-serif'
  ctx.textAlign = 'right'
  ctx.fillStyle = '#96969d'
  for (let i = -2; i <= 2; i++) {
    const value = middle + (i * span) / 4
    if (!live || Math.abs(y(value) - level) > 23)
      ctx.fillText(value.toFixed(span < 1 ? 3 : 2), w - 13, y(value) + 4)
  }
  const labels = Math.max(2, Math.floor(plot / 105))
  const format = frames[market.frame] >= 14400 ? date : time
  ctx.textAlign = 'center'
  for (let i = 0; i < Math.min(labels, count); i++) {
    const index = Math.round((count - 1) * ((i + 0.5) / labels))
    ctx.fillText(format.format(visible[index][0] * 1000), x(index), h - 11)
  }
  const color = (bar: Candle) => (bar[4] >= bar[1] ? '#54c59c' : '#eb7981')
  for (let i = 0; i < count; i++) {
    const bar = visible[i]
    const top = y(Math.max(bar[1], bar[4]))
    const bottom = y(Math.min(bar[1], bar[4]))
    ctx.fillStyle = color(bar)
    ctx.fillRect(x(i), y(bar[2]), 1, Math.max(1, y(bar[3]) - y(bar[2])))
    ctx.fillRect(x(i) - Math.floor(body / 2), top, body, Math.max(bottom - top, 1.4))
    ctx.globalAlpha = 0.27
    ctx.fillRect(x(i) - Math.floor(body / 2), h - 31, body, (-22 * bar[5]) / volume)
    ctx.globalAlpha = 1
  }
  if (live) {
    ctx.fillStyle = color(last)
    ctx.globalAlpha = 0.5
    for (let i = 0; i < plot; i += 6) ctx.fillRect(i, level, 3, 1)
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.roundRect(plot, level - 11, 71, 22, 5)
    ctx.fill()
    ctx.fillStyle = '#080809'
    ctx.fillText(number(last[4], 3), plot + 35, level + 4)
  }
  if (live && showingRoom()) demo?.project(visible, x, y, w, floor)
  else example.hidden = true
})

function estimate() {
  const current = fresh(market.tick)
  const button = quote.querySelector('button[aria-pressed="true"]')!
  const dollars = Number(button.textContent.slice(1))
  quote.querySelector('output')!.value = current ? number(dollars / current, 4) + ' SOL' : '—'
  quote.querySelector('small')!.textContent = current
    ? 'Estimated at ' + price('SOL', current) + ' per SOL'
    : 'Waiting for price'
}

let near = false,
  timer = 0,
  expiry = 0
let displayed: typeof market.tick
function render(historyChanged = false) {
  const current = fresh(market.tick)
  const delta = market.change()
  headline.textContent = price('SOL', current)
  change.textContent = delta === undefined ? '' : percent(delta)
  change.classList.toggle('down', (delta ?? 0) < 0)
  const label = current ? 'Live' : 'Offline'
  if (feed.textContent !== label) feed.textContent = label
  const tick = current ? market.tick : undefined
  if (historyChanged || tick !== displayed) {
    displayed = tick
    estimate()
    redraw()
  }
  clearTimeout(expiry)
  if (current) expiry = window.setTimeout(render, validUntil(market.tick) - Date.now())
}

async function refreshChart() {
  if (await market.load()) {
    render(true)
    if (!status.hidden) {
      status.classList.remove('loading')
      status.textContent = 'Chart unavailable'
    }
  }
}
function refresh() {
  void refreshChart()
  market.poll().then(() => render())
}
function schedule() {
  clearInterval(timer)
  if (!near || document.hidden) return
  if (market.tick) render()
  if (!fresh(market.tick)) feed.textContent = 'Sync'
  refresh()
  timer = window.setInterval(refresh, 5000)
}
new IntersectionObserver(
  ([entry]) => {
    near = entry.isIntersecting
    schedule()
  },
  { rootMargin: '180px' },
).observe(terminal)
document.addEventListener('visibilitychange', schedule)

intervals.forEach((button) => {
  button.onclick = () => {
    const frame = button.textContent
    if (!isFrame(frame) || frame === market.frame) return
    chosen = true
    if (quote.hidden) press(controls, controls[0])
    example.hidden = true
    press(intervals, button)
    market.frame = frame
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a.start, a.open'))
      link.href = '/app?frame=' + frame
    status.classList.add('loading')
    status.textContent = 'Loading chart…'
    redraw()
    void refreshChart()
  }
})
amounts.forEach((button) => {
  button.onclick = () => {
    press(amounts, button)
    estimate()
  }
})
async function feature(button: HTMLButtonElement) {
  chosen = true
  press(controls, button)
  quote.hidden = button.id !== 'trading'
  example.hidden = true
  panel.scrollIntoView({ block: 'start' })
  if (button !== rooms) return
  try {
    const { roomDemo } = await import('./room-demo.ts')
    if (showingRoom()) illustrate(roomDemo)
  } catch {
    if (showingRoom()) press(controls, controls[0])
  }
}
controls.forEach((button) => (button.onclick = () => feature(button)))
document.querySelectorAll<HTMLAnchorElement>('nav a').forEach((link) => {
  const target = Array.from(controls).find((b) => '#' + b.id === link.hash)
  if (target)
    link.onclick = (e) => {
      e.preventDefault()
      feature(target)
    }
})
function fullscreen(active: boolean) {
  terminal.classList.toggle('full', active)
  expand.setAttribute('aria-pressed', String(active))
  expand.setAttribute('aria-label', active ? 'Reduce chart' : 'Expand chart')
  document
    .querySelectorAll<HTMLElement>('header,.hero,.features,#faq,footer')
    .forEach((section) => (section.inert = active))
}
expand.onclick = () => fullscreen(!terminal.classList.contains('full'))
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') fullscreen(false)
})
