import { daySeconds } from '../market/timeline.ts'

const hour = 3600
const clockSteps = [
  60,
  120,
  300,
  600,
  900,
  1800,
  hour,
  2 * hour,
  3 * hour,
  4 * hour,
  6 * hour,
  12 * hour,
]
const daySteps = [1, 2, 3, 4, 7, 14]
const monthSteps = [1, 2, 3, 6, 12, 24, 60, 120]
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayOf = (t: number) => Math.floor(t / daySeconds)
const day = (d: Date) => d.getUTCDate() + ' ' + months[d.getUTCMonth()]
const clock = (d: Date) => d.toISOString().slice(11, 16)

// Which stretch of time a candle falls in. The first candle of each stretch gets a label.
type Stretch = (t: number) => number

function stretches(minimum: number, interval: number): Stretch {
  // A step has to hold whole candles, or its labels would be unevenly spaced.
  const seconds = clockSteps.find((s) => s >= minimum && s % interval === 0)
  if (seconds) return (t) => Math.floor(t / seconds)
  const days = daySteps.find((n) => n * daySeconds >= minimum)
  if (days) {
    // Count from the 1st, and let the last stretch of a month run long rather than start a short one.
    const last = Math.floor(28 / days) - 1
    return (t) => {
      const d = new Date(t * 1000)
      const month = d.getUTCFullYear() * 12 + d.getUTCMonth()
      return month * 32 + Math.min(last, Math.floor((d.getUTCDate() - 1) / days))
    }
  }
  const count = monthSteps.find((n) => n * 28 * daySeconds >= minimum) ?? monthSteps.at(-1)!
  return (t) => {
    const d = new Date(t * 1000)
    return Math.floor((d.getUTCFullYear() * 12 + d.getUTCMonth()) / count)
  }
}

function text(t: number, before: number, interval: number, monthly: boolean) {
  const d = new Date(t * 1000)
  if (interval < daySeconds) return dayOf(t) === dayOf(before) ? clock(d) : day(d)
  if (d.getUTCFullYear() !== new Date(before * 1000).getUTCFullYear()) return String(d.getUTCFullYear())
  return monthly ? months[d.getUTCMonth()] : day(d)
}

// Labels sit on round times, such as 09:30 or the 1st, so they hold still while the chart
// pans. Spacing is in seconds and is the least that fits between two labels.
export function timeLabels(
  first: number,
  last: number,
  interval: number,
  spacing: number,
  time: (i: number) => number,
) {
  const stretch = stretches(spacing, interval)
  const monthly = spacing > daySteps.at(-1)! * daySeconds
  const labels: [index: number, text: string][] = []
  // Missing candles bring labels together. Leave out any that would touch.
  const room = (0.6 * spacing) / interval
  let before = first > 0 ? time(first - 1) : time(first) - interval
  let previous = stretch(before)
  let labeled = -Infinity
  for (let i = first; i <= last; i++) {
    const t = time(i)
    const current = stretch(t)
    if (current !== previous && i - labeled >= room) {
      labels.push([i, text(t, before, interval, monthly)])
      labeled = i
    }
    before = t
    previous = current
  }
  return labels
}

// Candles go back years, so name any year but this one.
export function fullTime(t: number) {
  const d = new Date(t * 1000)
  const year = d.getUTCFullYear()
  const past = year === new Date().getUTCFullYear() ? '' : ' ’' + String(year).slice(2)
  return day(d) + past + '  ' + clock(d)
}
