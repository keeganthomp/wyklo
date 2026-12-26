import type { Candle } from '../market/timeline.ts'

export type Spot = [time: number, price: number]
export interface Scene {
  // Trend lines that rest on two highs and on two lows, with every candle between them.
  highs: [Spot, Spot]
  lows: [Spot, Spot]
  // The quietest stretch, corner to corner.
  box: [Spot, Spot]
}

// The outline of the highs or lows is a chain of straight lines that no candle crosses. The longest
// is the trend line a person would draw.
function trend(bars: Candle[], value: 2 | 3): [Spot, Spot] {
  const sign = value === 2 ? 1 : -1
  const outline: number[] = []
  const slope = (a: number, b: number) => (sign * (bars[b][value] - bars[a][value])) / (b - a)
  for (let i = 0; i < bars.length; i++) {
    while (outline.length > 1 && slope(outline.at(-2)!, i) >= slope(outline.at(-2)!, outline.at(-1)!))
      outline.pop()
    outline.push(i)
  }
  let end = 1
  for (let i = 2; i < outline.length; i++)
    if (outline[i] - outline[i - 1] > outline[end] - outline[end - 1]) end = i
  const spot = (i: number): Spot => [bars[i][0], bars[i][value]]
  return [spot(outline[end - 1]), spot(outline[end])]
}

// What two people would draw on these candles. Too few, or flat ones, have nothing to show.
export function findScene(bars: Candle[]): Scene | undefined {
  const count = bars.length
  if (count < 20) return undefined
  const high = (list: Candle[]) => Math.max(...list.map((b) => b[2]))
  const low = (list: Candle[]) => Math.min(...list.map((b) => b[3]))
  if (!(high(bars) > low(bars))) return undefined
  const highs = trend(bars, 2)
  const lows = trend(bars, 3)
  const width = Math.max(6, Math.round(count / 7))
  const circled = bars.findIndex((b) => b[0] === lows[1][0])
  let quiet = bars.slice(0, width)
  let least = Infinity
  for (let i = 0; i + width <= count; i++) {
    // The last low is circled. Keep the two people, and their names, apart.
    if (circled >= i - width && circled < i + 2 * width) continue
    const stretch = bars.slice(i, i + width)
    const range = high(stretch) - low(stretch)
    if (range >= least) continue
    least = range
    quiet = stretch
  }
  return {
    highs,
    lows,
    box: [
      [quiet[0][0], high(quiet)],
      [quiet.at(-1)![0], low(quiet)],
    ],
  }
}
