import { clamp } from '../shared/format.ts'
import type { Point } from '../chart/drawings.ts'

// Past this wait the hand has stopped, and what follows is a new move.
const pauseMs = 100
// Samples without a time are timed as they arrive, from polls of the server, which are far apart.
const pollMs = 300
const firstLagMs = 24

// Replays another person's motion as they made it. Samples arrive unevenly and some are lost, so
// showing each on arrival looks jerky. This runs just far enough behind that the next sample is
// nearly always here before it is needed, and adapts to the connection.
export function playback() {
  const samples: { t: number; p: Point }[] = []
  // Both are our clock minus the sender's, so the two clocks never need to agree.
  let lag = 0
  let target = 0
  let shown = 0
  function push(p: Point, now: number, sent?: number) {
    const t = sent ?? now
    const last = samples.at(-1)
    // The sender's clock restarts with its page.
    if (!last || Math.abs(now - t - target) > 1000) {
      samples.length = 0
      samples.push({ t, p })
      lag = target = now - t + firstLagMs
      return
    }
    const gap = t - last.t
    if (gap <= 0) return
    const resting = samples.length === 1
    if (gap > (sent === undefined ? pollMs : pauseMs)) {
      // Leave from where it rested, instead of drifting across the pause.
      if (resting) lag = target
      samples.push({ t: t - 50, p: last.p })
    } else if (p[0] !== last.p[0] || p[1] !== last.p[1]) {
      // To pass the last sample without stopping, this one had to be here by now.
      const needed = now - last.t
      target = needed > target ? Math.min(needed, target + 100) : target + (needed - target) * 0.005
    }
    samples.push({ t, p })
  }
  // Where to show it now, and whether there is more to play.
  function at(now: number): { p: Point; moving: boolean } {
    const elapsed = clamp(now - shown, 0, 100)
    shown = now
    // Change pace slightly to reach a new lag. Nobody sees that, but everyone sees a jump.
    lag += clamp(target - lag, -0.05 * elapsed, 0.25 * elapsed)
    const head = now - lag
    while (samples.length > 1 && samples[1].t <= head) samples.shift()
    const [from, to] = samples
    if (!to) return { p: from.p, moving: false }
    const k = clamp((head - from.t) / (to.t - from.t), 0, 1)
    return {
      p: [from.p[0] + (to.p[0] - from.p[0]) * k, from.p[1] + (to.p[1] - from.p[1]) * k],
      moving: true,
    }
  }
  return { push, at, latest: () => samples.at(-1)!.p }
}
