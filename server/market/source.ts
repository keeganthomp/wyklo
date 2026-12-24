import type { Ticker } from '../../src/market/assets.ts'
import type { Candle, Frame } from '../../src/market/timeline.ts'
import type { Scales } from './shares.ts'

// A provider implements one of these. index.ts chooses which provider the charts use.
// Both price one whole token. The server turns that into the price of one share.

export interface LiveSource {
  // How many shares each stock token counts as.
  scales(): Promise<Scales>
  // Runs until the signal aborts. Rejects when the connection is lost.
  stream(
    signal: AbortSignal,
    on: {
      price(symbol: Ticker, usd: number): void
      // Proof that the connection is current, even when no price moved.
      alive(): void
    },
  ): Promise<void>
}

export interface HistorySource {
  // Oldest first, in seconds and US dollars. Intervals without trades are missing.
  candles(symbol: Ticker, frame: Frame, from: number, to: number): Promise<Candle[]>
  // What one request for this many candles costs, and what one server may spend a day.
  cost(candles: number): number
  dailyBudget: number
}
