import test from 'node:test'
import assert from 'node:assert/strict'
import { findScene } from '../src/home/scene.ts'
import { fixtureBars } from './fixtures.js'

test('the homepage preview draws lines no candle crosses, on any market and any screen', () => {
  const bars = fixtureBars('BTC', '15m', 4000)
  for (const count of [20, 26, 38, 42, 120, 146, 195])
    for (let start = 0; start + count <= bars.length; start += 97) {
      const shown = bars.slice(start, start + count)
      const { highs, lows, box } = findScene(shown)
      const range = Math.max(...shown.map((b) => b[2])) - Math.min(...shown.map((b) => b[3]))
      for (const [[from, to], value, sign] of [
        [highs, 2, 1],
        [lows, 3, -1],
      ]) {
        assert.ok(to[0] > from[0])
        for (const bar of shown) {
          if (bar[0] < from[0] || bar[0] > to[0]) continue
          const line = from[1] + ((to[1] - from[1]) * (bar[0] - from[0])) / (to[0] - from[0])
          assert.ok((bar[value] - line) * sign <= range * 1e-9)
        }
      }
      const [[left, top], [right, bottom]] = box
      const boxed = shown.filter((b) => b[0] >= left && b[0] <= right)
      assert.ok(boxed.length >= 6)
      assert.ok(boxed.every((b) => b[2] <= top && b[3] >= bottom))
    }
})

test('its lines rest on the furthest apart highs and lows', () => {
  const bars = Array.from({ length: 30 }, (_, i) => [i * 900, 100, 101, 99, 100, 1])
  bars[5][2] = 110
  bars[24][2] = 108
  bars[3][3] = 90
  bars[20][3] = 92
  const { highs, lows, box } = findScene(bars)
  assert.deepEqual(highs, [
    [5 * 900, 110],
    [24 * 900, 108],
  ])
  assert.deepEqual(lows, [
    [3 * 900, 90],
    [20 * 900, 92],
  ])
  // Clear of the low that gets circled.
  assert.ok(box[1][0] < 20 * 900 || box[0][0] > 20 * 900)
})

test('a flat or empty chart gets no preview', () => {
  assert.equal(findScene([]), undefined)
  assert.equal(findScene(Array.from({ length: 60 }, (_, i) => [i, 100, 100, 100, 100, 1])), undefined)
})
