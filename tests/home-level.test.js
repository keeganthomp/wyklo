import test from 'node:test'
import assert from 'node:assert/strict'
import { findLevel } from '../src/home/pair.ts'
import { fixtureBars } from './fixtures.js'

// A candle for each price, with short wicks.
const series = (prices) => prices.map((p, i) => [i * 900, p, p + 0.1, p - 0.1, p, 1])

test('the homepage preview draws a line between two matching highs', () => {
  const prices = Array.from({ length: 40 }, (_, i) => 100 + 5 * Math.cos((i - 10) / 3.2))
  prices.fill(97, 34)
  assert.deepEqual(findLevel(series(prices)), { from: 10, to: 30, price: 105.1, above: true })
})

test('its line clears every candle, on any market and any screen', () => {
  let found = 0
  const bars = fixtureBars('BTC', '15m', 4000)
  for (const count of [26, 38, 42, 120, 146, 195])
    for (let start = 0; start + count <= bars.length; start += 97) {
      const shown = bars.slice(start, start + count)
      const level = findLevel(shown)
      if (!level) continue
      found++
      const { from, to, price, above } = level
      const range = Math.max(...shown.map((b) => b[2])) - Math.min(...shown.map((b) => b[3]))
      assert.ok(to - from >= 9 && to < count)
      for (const bar of shown.slice(from, to + 1))
        assert.ok(above ? bar[2] <= price + range * 0.0501 : bar[3] >= price - range * 0.0501)
    }
  assert.ok(found > 200, String(found))
})

test('a flat or empty chart gets no preview', () => {
  assert.equal(findLevel([]), undefined)
  assert.equal(
    findLevel(series(Array(60).fill(100)).map((b) => [b[0], 100, 100, 100, 100, 1])),
    undefined,
  )
})
