import { smooth } from './strands.ts'

type Curve = (x: number) => number
type Range = [from: number, to: number]
interface Pose {
  main: Curve
  mainRange: Range
  other: Curve
  otherRange: Range
  // 0 is solid, 1 is dotted.
  dotted: number
  ring: number
}

const bump = (x: number, at: number, width: number) => Math.exp(-(((x - at) / width) ** 2))
const market: Curve = (x) =>
  0.58 - 0.26 * x + 0.24 * bump(x, 0.42, 0.13) - 0.12 * bump(x, 0.2, 0.1) - 0.08 * bump(x, 0.74, 0.1)
const low = Array.from({ length: 201 }, (_, i) => i / 200).reduce((a, b) =>
  market(b) > market(a) ? b : a,
)
const together: Curve = (x) => 0.5 - 0.14 * smooth(0.5, 1, x)
function join(from: number, phase: number): Curve {
  return (x) => {
    const near = smooth(0.04, 0.62, x)
    return (from + 0.05 * Math.sin(9 * x + phase)) * (1 - near) + together(x) * near
  }
}
const poses: Pose[] = [
  // A level resting on the low, a path not taken yet, then two people on one line.
  {
    main: market,
    mainRange: [0, 1],
    other: () => market(low),
    otherRange: [0, 1],
    dotted: 0,
    ring: low,
  },
  { main: market, mainRange: [0, 0.6], other: market, otherRange: [0.6, 1], dotted: 1, ring: 0.6 },
  {
    main: join(0.22, 0),
    mainRange: [0, 1],
    other: join(0.8, 2),
    otherRange: [0, 1],
    dotted: 0,
    ring: 0.62,
  },
]

const points = 97
const width = 600
const height = 420
function plot({ main, mainRange, other, otherRange, dotted, ring }: Pose) {
  const values: number[] = [dotted, ring * width]
  for (const [curve, [from, to]] of [
    [main, mainRange],
    [other, otherRange],
  ] as const)
    for (let i = 0; i < points; i++) {
      const x = from + ((to - from) * i) / (points - 1)
      values.push(x * width, curve(x) * height)
    }
  return values
}
function path(values: number[], from: number) {
  let d = ''
  for (let i = from; i < from + points * 2; i += 2)
    d += (d ? 'L' : 'M') + values[i].toFixed(1) + ' ' + values[i + 1].toFixed(1)
  return d
}
// The guides and social cards use the finished shapes.
export const sketches = poses.map((pose) => {
  const values = plot(pose)
  return {
    main: path(values, 2),
    other: path(values, 2 + points * 2),
    dotted: pose.dotted,
    ring: [pose.ring * width, pose.main(pose.ring) * height] as const,
  }
})
const plots = poses.map(plot)
const flat = plot({ ...poses[0], main: () => 0.5, other: () => 0.5 })

export const ease = (t: number) => (t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2)

// One drawing changes shape between the three descriptions.
export function figure(svg: SVGSVGElement, motion: MediaQueryList) {
  const [other, main] = svg.querySelectorAll('path')
  const ring = svg.querySelector('circle')!
  let current = flat
  let frame = 0
  function draw() {
    const [dotted, mark] = current
    // Ride the line that is on screen, not the straight path between two poses.
    const [start, end] = [current[2], current[points * 2]]
    const at = Math.min(1, (mark - start) / (end - start)) * (points - 1)
    const i = Math.min(points - 2, Math.floor(at)) * 2 + 2
    const along = (k: number) =>
      current[i + k] + (current[i + k + 2] - current[i + k]) * (at - (i - 2) / 2)
    main.setAttribute('d', path(current, 2))
    other.setAttribute('d', path(current, 2 + points * 2))
    other.style.strokeDasharray = dotted < 0.01 ? '' : 8 - 7.9 * dotted + ' ' + 8 * dotted
    ring.setAttribute('cx', along(0).toFixed(1))
    ring.setAttribute('cy', along(1).toFixed(1))
  }
  draw()
  return (index: number) => {
    cancelAnimationFrame(frame)
    const from = current
    const to = plots[index]
    if (!motion.matches) {
      current = to
      draw()
      return
    }
    const start = performance.now()
    function tick(now: number) {
      const t = Math.min(1, Math.max(0, (now - start) / 1100))
      const at = ease(t)
      current = t === 1 ? to : from.map((value, i) => value + (to[i] - value) * at)
      draw()
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }
}
