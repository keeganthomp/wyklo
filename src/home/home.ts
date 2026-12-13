// Older invites predate the dedicated workspace route.
function followInvite() {
  if (location.hash.startsWith('#room=')) location.replace('/app' + location.hash)
}
followInvite()
window.addEventListener('hashchange', followInvite)

const panel = document.querySelector<HTMLElement>('#preview')!
const quote = document.querySelector<HTMLElement>('#quote')!
const pointers = document.querySelector<HTMLElement>('#pointers')!
const expand = document.querySelector<HTMLButtonElement>('#expand')!
const terminal = document.querySelector<HTMLElement>('.terminal')!
const controls = document.querySelectorAll<HTMLButtonElement>('.features button')
const intervals = document.querySelectorAll<HTMLButtonElement>('#frames button')
const amounts = quote.querySelectorAll('button')

function press(group: NodeListOf<HTMLButtonElement>, selected: HTMLButtonElement) {
  group.forEach((b) => b.setAttribute('aria-pressed', String(b === selected)))
}

function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

// Rasterize once per size. Scrolling and pointer movement do no canvas work.
type Paint = (ctx: CanvasRenderingContext2D, w: number, h: number) => void
function surface(id: string, paint: Paint) {
  const el = document.querySelector<HTMLCanvasElement>(id)!
  const ctx = el.getContext('2d')!
  let width = 0,
    height = 0
  const redraw = () => {
    if (!width || !height) return
    const ratio = Math.min(devicePixelRatio, 2)
    el.width = Math.round(width * ratio)
    el.height = Math.round(height * ratio)
    ctx.scale(ratio, ratio)
    paint(ctx, width, height)
  }
  new ResizeObserver(([entry]) => {
    width = entry.contentRect.width
    height = entry.contentRect.height
    redraw()
  }).observe(el)
  return redraw
}

surface('#terrain', (ctx, w, h) => {
  if (location.hash.startsWith('#room=')) return
  const rand = random(73)
  const { sin, cos, exp } = Math
  const count = Math.min(880, Math.floor(w / 1.85))
  ctx.fillStyle = '#e4e5ed'
  for (let row = 0; row < 174; row++) {
    const z = row / 174
    for (let i = -4; i < count + 4; i++) {
      const x = (i + ((row * 0.3) % 1)) / count
      const side = Math.min(1, Math.abs(2 * x - 1) * 1.4)
      const u = x + 0.045 * sin(z * 6 + x * 7) + 0.012 * cos(z * 11 + x * 12)
      const v = z + 0.065 * sin(10 * x + z * 3)
      const peak = (a: number, b: number, c: number, d: number) =>
        exp(-(((u - a) * c) ** 2 + ((v - b) * d) ** 2))
      const ridge =
        0.46 * peak(0.075, 0.26, 5, 4.3) +
        0.33 * peak(0.285, 0.6, 5.8, 4.4) +
        0.54 * peak(0.895, 0.24, 4.5, 4.5) +
        0.31 * peak(0.73, 0.58, 5, 4)
      const wave =
        0.041 * sin(u * 23 + v * 8) + 0.023 * cos(u * 45 - v * 10) + 0.009 * sin(u * 78 + v * 12)
      const y = 0.58 + 0.45 * z - ridge - wave * (side + 0.24)
      const dust = rand() ** 9
      const size = 0.55 + rand() * 0.82
      ctx.globalAlpha = (0.12 + rand() * 0.65) * (0.34 + ridge * 1.35) * (1 - z * 0.64)
      ctx.fillRect(x * w + dust * (rand() - 0.5) * 13, y * h - dust * rand() * 46, size, size)
    }
  }
})

let interval = 2
const redraw = surface('#candles', (ctx, w, h) => {
  const rand = random(112 + interval)
  const n = Math.max(14, Math.round((w - 60) / 7.6))
  const step = (w - 62) / n
  const floor = h - 45
  const path = [
    0.16, 0.29, 0.22, 0.43, 0.39, 0.51, 0.56, 0.38, 0.3, 0.45, 0.35, 0.48, 0.68, 0.62, 0.83, 0.74, 0.69,
    0.56, 0.6, 0.78, 0.71, 0.85, 0.81, 0.88,
  ]
  const y = (value: number) => floor - (floor - 16) * value
  ctx.font = '12px Inter, sans-serif'
  ctx.textAlign = 'right'
  for (let i = 0; i < 5; i++) {
    const level = y(0.88 - (i - 0.38) * 0.18)
    ctx.fillStyle = '#ffffff0c'
    ctx.fillRect(0, level, w - 62, 1)
    ctx.fillStyle = '#96969d'
    if (i > 0 || h > 346) ctx.fillText((149 - i).toFixed(2), w - 14, level + 4)
  }
  ctx.fillStyle = '#54c59c'
  ctx.globalAlpha = 0.5
  for (let x = 0; x < w - 62; x += 6) ctx.fillRect(x, y(0.88), 3, 1)
  ctx.globalAlpha = 1
  const end = Math.floor(n * 0.945)
  const minutes = [1, 5, 15, 60, 240, 1440][interval]
  const labels = Math.max(2, Math.floor(w / 122))
  const date = new Intl.DateTimeFormat(
    'en-US',
    minutes >= 240
      ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
      : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' },
  )
  ctx.fillStyle = '#929298'
  ctx.textAlign = 'center'
  for (let i = 0; i < labels; i++) {
    const index = Math.round(5 + ((end - 10) * i) / (labels - 1))
    ctx.fillText(
      date.format(Date.UTC(2026, 4, 12, 16, (index - end) * minutes)),
      (index + 0.5) * step,
      h - 13,
    )
  }
  ctx.textAlign = 'right'
  let prev = 0.16
  for (let i = 0; i <= end; i++) {
    const t = (i / end) ** (0.72 + interval * 0.14) * (path.length - 1)
    const a = Math.floor(t)
    const price =
      path[a] + ((path[a + 1] ?? path[a]) - path[a]) * (t - a) + (i === end ? 0 : (rand() - 0.5) * 0.099)
    const x = Math.round((i + 0.5) * step)
    const top = y(Math.max(prev, price)),
      bottom = y(Math.min(prev, price))
    const wick = rand() * 12
    ctx.fillStyle = price >= prev ? '#54c59c' : '#eb7981'
    ctx.fillRect(x - 0.5, top - wick, 1, bottom - top + wick + rand() * 11)
    ctx.fillRect(x - 2.5, top, 5, Math.max(bottom - top, 1.6))
    ctx.globalAlpha = 0.24
    ctx.fillRect(x - 2.5, floor + 8, 5, -(rand() * 13 + Math.abs(price - prev) * 140))
    ctx.globalAlpha = 1
    prev = price
  }
  ctx.fillStyle = '#54c59c'
  ctx.beginPath()
  ctx.roundRect(w - 60, y(0.88) - 11, 55, 22, 5)
  ctx.fill()
  ctx.fillStyle = '#07150f'
  ctx.fillText('148.62', w - 13, y(0.88) + 4)
  if (!pointers.hidden) {
    ctx.strokeStyle = '#fafafa'
    ctx.lineWidth = 1.4
    ctx.beginPath()
    ctx.moveTo(w * 0.23, y(0.11))
    ctx.lineTo(w * 0.85, y(0.66))
    ctx.stroke()
  }
})
intervals.forEach(
  (button, i) =>
    (button.onclick = () => {
      press(intervals, button)
      interval = i
      redraw()
    }),
)
amounts.forEach(
  (button) =>
    (button.onclick = () => {
      press(amounts, button)
      quote.querySelector('output')!.value =
        (Number(button.innerText.slice(1)) / 148.62).toFixed(4) + ' SOL'
    }),
)
function feature(button: HTMLButtonElement) {
  press(controls, button)
  quote.hidden = button.id !== 'trading'
  pointers.hidden = button.id !== 'rooms'
  redraw()
  panel.scrollIntoView({ block: 'start' })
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
