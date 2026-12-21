import {
  candles,
  fresh,
  intervalName,
  normalize,
  recentHistory,
  rememberBars,
  row,
  updateBar,
} from '../market/market.ts'
import { frames, type Candle, type Frame } from '../market/timeline.ts'

// Only the visible chart and one mint. Never seed the preview with a saved quote.
export class SolPreview {
  frame: Frame = '15m'
  tick?: { price: number; tickTime: number }
  private polling = false
  private pending = new Set<Frame>()
  private history = new Map<Frame, { bars: Candle[]; updated: number }>()

  // Reuse the original chart for a 24h comparison at 15-minute resolution.
  // Gaps must never silently shift the reference to a different interval.
  change() {
    const tick = this.tick
    if (!tick || !fresh(tick)) return
    const step = frames['15m']
    const start = Math.floor(tick.tickTime / 1000 / step) * step - 86400
    const open = this.history.get('15m')?.bars.find(([time]) => time === start)?.[1]
    return open ? (tick.price / open - 1) * 100 : undefined
  }

  chartBars() {
    const entry = this.history.get(this.frame)
    if (!entry || Date.now() - entry.updated >= 90000) return
    const { bars } = entry
    const price = fresh(this.tick)
    if (price === undefined) return bars
    // Project the tick without rewriting the history used after expiry.
    const projected = bars.slice()
    projected[projected.length - 1] = [...bars.at(-1)!]
    updateBar(projected, frames[this.frame], price, this.tick!.tickTime / 1000)
    return projected
  }

  async load() {
    const frame = this.frame
    const entry = this.history.get(frame)
    if (this.pending.has(frame) || (entry && Date.now() - entry.updated < 30000)) return
    this.pending.add(frame)
    try {
      const bars = (await candles('SOL', intervalName(frame), 200)).map(row)
      if (recentHistory(bars, frames[frame])) {
        this.history.set(frame, { bars, updated: Date.now() })
        if (frame === this.frame) void rememberBars('SOL', frame, bars)
      }
    } catch {
      // Keep recent history during a brief outage.
    } finally {
      this.pending.delete(frame)
    }
    return frame === this.frame
  }

  async poll() {
    if (this.polling) return
    this.polling = true
    try {
      // Use the same timestamped close as the workspace. Request time alone
      // cannot establish the age of a cached price.
      const bars = (await candles('SOL', '1_SECOND', 2, Date.now(), 3000)).map(row)
      if (!normalize(bars, 1)) return
      const [time, , , , price] = bars.at(-1)!
      const age = Date.now() - time * 1000
      if (age >= -1000 && age < 8000 && time * 1000 > (this.tick?.tickTime ?? 0))
        this.tick = { price, tickTime: time * 1000 }
    } catch {
      // Expiry is independent of network timeouts.
    } finally {
      this.polling = false
    }
  }
}
