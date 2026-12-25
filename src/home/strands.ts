import { palette } from '../shared/palette.ts'

function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

const { sin, exp, max } = Math
export function smooth(from: number, to: number, x: number) {
  const t = Math.min(1, max(0, (x - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

const rand = random(73)
const between = (low: number, high: number) => low + rand() * (high - low)
const seeds = Array.from({ length: 46 }, () => ({
  swell: [between(-0.2, 0.2), between(3, 8), between(0, 6.3), between(0.1, 0.24)],
  wave: [between(0.02, 0.085), between(12, 25), between(0, 6.3), between(-0.34, 0.34)],
  grain: [between(0.002, 0.014), between(48, 105), between(0, 6.3), between(-0.6, 0.6)],
}))

interface Mood {
  time?: number
  // 0 leaves the noise on the left. 1 quiets the full width.
  calm?: number
  // The noise also settles around a pointer, in fractions of the width.
  focus?: { x: number; strength: number }
  // Another line to become, in pixels, and how far along that is from 0 to 1.
  target?: { line: (x: number) => number; part: number }
}

// The line every strand resolves into, as a fraction of the height.
const course = (u: number, time = 0) =>
  0.56 - 0.13 * u + 0.075 * sin(5.2 * u + 0.6 - time * 0.11) + 0.028 * sin(11 * u - 1 + time * 0.16)

export function noise(u: number, { calm = 0, focus }: Mood = {}) {
  const spread = (1 - smooth(-0.12, 0.7, u)) ** 1.3 * (1 - 0.9 * calm)
  return focus ? spread * (1 - 0.72 * focus.strength * exp(-(((u - focus.x) / 0.13) ** 2))) : spread
}

export function strand(index: number, u: number, time = 0) {
  let y = 0
  for (const [height, frequency, phase, speed] of Object.values(seeds[index]))
    y += height * sin(frequency * u + phase + speed * time)
  return y
}

type Surface = Pick<
  CanvasRenderingContext2D,
  'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'globalAlpha' | 'lineWidth'
> & {
  strokeStyle: unknown
  createLinearGradient(...area: [number, number, number, number]): {
    addColorStop(at: number, color: string): void
  }
}

// The homepage, reduced-motion view and social card share one seeded drawing.
export function strands(ctx: Surface, w: number, h: number, mood: Mood = {}) {
  const { time = 0, target } = mood
  const step = 4
  const count = Math.ceil(w / step) + 1
  const middle = new Float32Array(count)
  const spread = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const u = (i * step) / w
    middle[i] = course(u, time) * h
    spread[i] = noise(u, mood) * h
    if (!target) continue
    middle[i] += (target.line(i * step) - middle[i]) * target.part
    spread[i] *= 1 - target.part
  }
  const fade = ctx.createLinearGradient(0, 0, w, 0)
  fade.addColorStop(0, palette.ink + '38')
  fade.addColorStop(0.36, palette.ink + '2b')
  fade.addColorStop(0.68, palette.ink + '00')
  const clear = ctx.createLinearGradient(0, 0, w, 0)
  clear.addColorStop(0, palette.ink + '40')
  clear.addColorStop(0.62, palette.ink)
  ctx.globalAlpha = 1
  function line(offset?: number) {
    ctx.beginPath()
    for (let i = 0; i < count; i++) {
      const lift = offset === undefined ? 0 : spread[i] * strand(offset, (i * step) / w, time)
      if (i) ctx.lineTo(i * step, middle[i] + lift)
      else ctx.moveTo(0, middle[i] + lift)
    }
    ctx.stroke()
  }
  ctx.strokeStyle = fade
  ctx.lineWidth = 0.8
  for (let i = 0; i < seeds.length; i++) line(i)
  // One separate stroke keeps the resolved line antialiased where strands overlap.
  ctx.strokeStyle = clear
  ctx.lineWidth = 1.4
  line()
}
