import type { Candle } from '../market/timeline.ts'

interface Level {
  // Candles the line runs between, counted in the list it was found in.
  from: number
  to: number
  price: number
  // Whether it rests on highs, with every candle in between below it.
  above: boolean
}
const sides = [
  { value: 2, sign: 1 },
  { value: 3, sign: -1 },
] as const
// Candles on each side that a high or low has to stand out from.
const reach = 3

// A level worth pointing at: two highs, or two lows, at nearly the same price with nothing through
// the line between them. A quiet stretch may not have one, so the furthest high or low stands in.
export function findLevel(bars: Candle[]): Level | undefined {
  const count = bars.length
  // Long enough for both names to fit.
  const least = Math.max(9, Math.round(count / 15))
  if (count < least + 2 * reach) return undefined
  const last = bars[count - 1][4]
  const range = Math.max(...bars.map((b) => b[2])) - Math.min(...bars.map((b) => b[3]))
  if (!(range > 0)) return undefined
  let best: Level | undefined
  let lowest = Infinity
  let single: Level | undefined
  let furthest = 0
  for (const { value, sign } of sides) {
    const past = (i: number, price: number) => (bars[i][value] - price) * sign
    const turns: number[] = []
    for (let i = reach; i < count - reach; i++) {
      const near = bars.slice(i - reach, i + reach + 1)
      if (near.every((b) => (b[value] - bars[i][value]) * sign <= 0)) turns.push(i)
    }
    for (const from of turns) {
      const price = bars[from][value]
      const above = sign > 0
      const distance = Math.abs(price - last) / range
      // Leave the current price and its line alone.
      if (distance < 0.13) continue
      let clear = from + 1
      while (clear < count && past(clear, price) <= range * 0.02) clear++
      const end = Math.min(count - 1 - reach, from + Math.max(least, Math.round(count / 4)), clear - 1)
      if (end - from >= least && distance > furthest) {
        furthest = distance
        single = { from, to: end, price, above }
      }
      for (const to of turns) {
        const miss = Math.abs(past(to, price)) / range
        if (to - from < least || to >= clear || miss > 0.05) continue
        // Closer is better, then longer, then nearer to where the price is now.
        const score = 6 * miss - (3 * (to - from)) / count + distance - (above ? 0.3 : 0)
        if (score >= lowest) continue
        lowest = score
        best = { from, to, price, above }
      }
    }
  }
  return best ?? single
}
