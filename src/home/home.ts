import { roomHash } from '../shared/hosts.ts'
import { figure } from './figure.ts'
import { openHero } from './hero.ts'
import { strands } from './strands.ts'

// Older invites predate the dedicated workspace route.
function followInvite() {
  if (location.hash.startsWith(roomHash)) location.replace('/app' + location.hash)
}
followInvite()
window.addEventListener('hashchange', followInvite)

const motion = matchMedia('(prefers-reduced-motion: no-preference)')
const hero = document.querySelector<HTMLElement>('.hero')!

function field(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!
  const animated = () => motion.matches && !navigator.connection?.saveData
  const focus = { x: 0.5, strength: 0 }
  let aim = 0.5
  let near = 0
  let calm = 0
  let width = 0
  let height = 0
  let elapsed = 0
  let previous = 0
  let frame = 0
  let visible = true
  function paint() {
    ctx.clearRect(0, 0, width, height)
    strands(ctx, width, height, { time: elapsed, calm, focus })
  }
  function tick(now: number) {
    const dt = previous ? Math.min(64, Math.max(0, now - previous)) : 0
    previous = now
    elapsed += dt / 1000
    const follow = 1 - Math.exp(-dt / 260)
    calm += (Math.min(1, Math.max(0, scrollY / (hero.offsetHeight * 0.7))) - calm) * follow
    focus.x += (aim - focus.x) * follow
    focus.strength += (near - focus.strength) * follow
    paint()
    frame = requestAnimationFrame(tick)
  }
  function sync() {
    cancelAnimationFrame(frame)
    previous = 0
    if (!width || !height) return
    if (!animated()) paint()
    else if (visible && !document.hidden) frame = requestAnimationFrame(tick)
  }
  new ResizeObserver(([entry]) => {
    width = entry.contentRect.width
    height = entry.contentRect.height
    const ratio = Math.min(devicePixelRatio, 2)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    ctx.scale(ratio, ratio)
    if (width && height) paint()
    sync()
  }).observe(canvas)
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    sync()
  }).observe(canvas)
  hero.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return
    aim = e.clientX / innerWidth
    near = 1
  })
  hero.addEventListener('pointerleave', () => (near = 0))
  document.addEventListener('visibilitychange', sync)
  motion.addEventListener('change', sync)
}
// The page arrives with its chart drawn. Without one, the lines hold the space until it loads.
const lines = document.querySelector<HTMLCanvasElement>('#strands')!
if (!document.querySelector('#plot.drawn')) field(lines)
if (!navigator.connection?.saveData) openHero(() => lines.remove())

const steps = document.querySelectorAll<HTMLElement>('.step')
const pose = figure(document.querySelector('.figure svg')!, motion)
// The step crossing the reading line owns the drawing.
const reading = new IntersectionObserver(
  (entries) => {
    const entry = entries.find((e) => e.isIntersecting)
    if (!entry) return
    steps.forEach((step, i) => {
      const active = step === entry.target
      step.classList.toggle('active', active)
      if (active) pose(i)
    })
  },
  { rootMargin: '-58% 0px -41%' },
)
steps.forEach((step) => reading.observe(step))
