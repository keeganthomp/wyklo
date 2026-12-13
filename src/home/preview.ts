import { assets } from '../market/assets.ts'
import { candles, fresh, intervalName, normalize, row, updateBar, usdPrices } from '../market/market.ts'
import { frames, type Candle, type Frame } from '../market/timeline.ts'

const mint = assets.SOL.mint

// Only the visible chart and one mint. Never seed the preview with a saved quote.
export class SolPreview {
  frame: Frame = '15m'
  tick?: { price: number; tickTime: number; change?: number }
  private slot = 0
  private polling = false
  private pending = new Set<Frame>()
  private history = new Map<Frame, { bars: Candle[]; updated: number }>()

  chartBars() {
    const entry = this.history.get(this.frame)
    if (!entry || Date.now() - entry.updated >= 90000) return
    const { bars } = entry
    const price = fresh(this.tick)
    if (price !== undefined) updateBar(bars, frames[this.frame], price, this.tick!.tickTime / 1000)
    return bars
  }

  async load() {
    const frame = this.frame
    const entry = this.history.get(frame)
    if (this.pending.has(frame) || (entry && Date.now() - entry.updated < 30000)) return
    this.pending.add(frame)
    try {
      const bars = (await candles('SOL', intervalName(frame), 200)).map(row)
      const step = frames[frame]
      if (normalize(bars, step)) {
        const age = Date.now() / 1000 - bars.at(-1)![0]
        if (age >= -1 && age < step + Math.min(120, step))
          this.history.set(frame, { bars, updated: Date.now() })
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
    const tickTime = Date.now()
    try {
      // Fall back to a timestamped close if Price V3 stalls or rate-limits.
      const p = await usdPrices(mint, 3500)
        .then((data) => data[mint])
        .catch(() => undefined)
      if (
        p &&
        Number.isFinite(p.usdPrice) &&
        p.usdPrice > 0 &&
        Number.isSafeInteger(p.blockId) &&
        p.blockId > this.slot
      ) {
        this.slot = p.blockId
        const change = p.priceChange24h
        this.tick = {
          price: p.usdPrice,
          tickTime,
          change: Number.isFinite(change) && change > -100 ? change : undefined,
        }
        return
      }
      if (this.tick && Date.now() - this.tick.tickTime < 9000) return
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
