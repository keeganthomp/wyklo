import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sharedPoint } from '../src/home/room-demo.ts'
import { fixtureBars } from './fixtures.js'

const bars = fixtureBars().slice(-38)
const x = (i) => 4 + i * 7
const y = (price) => 80 - (price - 62) * 12

test('the room example marks a closed candle and preserves its price as the chart moves', () => {
  const point = sharedPoint(bars, x, y, 390, 210)
  const bar = bars.find(([time]) => point.time === time)
  assert.notEqual(bar, bars.at(-1))
  assert.equal(point.close, bar[4])
  const shifted = [...bars.slice(1), [bars.at(-1)[0] + 900, 65, 90, 62, 86, 2000]]
  const moved = sharedPoint(shifted, x, (v) => y(v) + 30, 740, 350, point)
  assert.equal(moved.time, point.time)
  assert.equal(moved.close, point.close)
  assert.equal(moved.left, point.left - 7)
  assert.equal(moved.top, point.top + 30)
})

test('the room example never invents a level or keeps one outside the new chart', () => {
  assert.equal(sharedPoint([], x, y, 390, 210), undefined)
  assert.equal(sharedPoint([bars[0]], x, y, 390, 210), undefined)
  assert.equal(
    sharedPoint(bars, x, () => -1, 390, 210),
    undefined,
  )
  const point = sharedPoint(bars, x, y, 390, 210)
  const replacement = sharedPoint(bars.slice(15), x, y, 390, 210, point)
  assert.notEqual(replacement.time, point.time)
  assert.ok(bars.slice(15, -1).some(([time]) => time === replacement.time))
})

test('a corrected close or a candle that is no longer closed invalidates the shared level', () => {
  const point = sharedPoint(bars, x, y, 390, 210)
  const i = bars.findIndex(([time]) => time === point.time)
  const corrected = structuredClone(bars)
  corrected[i][4] += 0.01
  const next = sharedPoint(corrected, x, y, 390, 210, point)
  assert.equal(next.close, corrected.find(([time]) => time === next.time)[4])
  assert.notEqual(next.close, point.close)
  const truncated = sharedPoint(bars.slice(0, i + 1), x, y, 390, 210, point)
  assert.notEqual(truncated?.time, point.time)
})
