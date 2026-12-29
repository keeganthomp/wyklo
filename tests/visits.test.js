import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bandOf,
  describeVisit,
  hasNews,
  isNews,
  leaveMarket,
  newsFrom,
  replay,
  visits,
} from '../src/chart/visits.ts'

const step = 900
// Closes in order, or [high, low, close] where a wick matters. The last candle is still moving.
const candles = (...rows) =>
  rows.map((row, i) => {
    const [high, low, close] = Array.isArray(row) ? row : [row, row, row]
    return [i * step, close, high, low, close, 1, 0]
  })
const line = (price, at = 1) => ({ kind: 'horizontal', points: [[0, price]], at })
// The provider answered once every candle but the last had finished.
const known = (bars) => ({ bars, confirmed: (bars.at(-1)?.[0] ?? 0) * 1000 + 2000 })
const read = (bars, at) =>
  visits(line(100, at), known(bars), step).map((v) => [v.index, describeVisit(v)])

test('a wick to the line holds, from either side, and an exact touch counts', () => {
  assert.deepEqual(read(candles(105, [106, 99, 104], 105, 105)), [[1, 'Held above']])
  assert.deepEqual(read(candles(95, [100, 94, 96], 95, 95)), [[1, 'Held below']])
  assert.deepEqual(read(candles(105, [106, 100.01, 104], 105)), [])
})

test('a close through the line settles the visit where it happened', () => {
  assert.deepEqual(read(candles(105, [106, 99, 104], [104, 97, 98], 96, 95)), [[2, 'Closed below']])
  assert.deepEqual(read(candles(95, 101, 102, 103)), [[1, 'Closed above']])
  assert.deepEqual(read(candles(105, 98, 102, 103)), [[2, 'Broke below, came back']])
  // Closing exactly on the line takes no side.
  assert.deepEqual(read(candles(105, [105, 100, 100], 104, 104)), [[1, 'Held above']])
})

test('one visit lasts until price stays clear for four candles', () => {
  const touch = [106, 100, 105]
  assert.equal(read(candles(105, touch, 105, 105, 105, touch, 105)).length, 1)
  assert.equal(read(candles(105, touch, 105, 105, 105, 105, touch, 105)).length, 2)
})

test('a gap through the line counts, even when no candle reaches it', () => {
  assert.deepEqual(read(candles(105, [96, 94, 95], 95, 95)), [[1, 'Closed below']])
})

test('only finished candles that opened after the line was drawn count', () => {
  const touch = [106, 99, 105]
  assert.deepEqual(read(candles(105, touch)), [])
  assert.deepEqual(read(candles(105, touch, touch, 105), 1.5 * step * 1000), [[2, 'Held above']])
  // A line older than the loaded candles starts with the first side it can see.
  assert.deepEqual(read(candles(105, touch, 105).map((b) => [b[0] + 9e6, ...b.slice(1)]))[0], [
    1,
    'Held above',
  ])
  assert.deepEqual(read([]), [])
})

test('a candle counts only once the provider has answered after it finished', () => {
  const bars = candles(105, [106, 99, 105], 105)
  const count = (confirmed) => visits(line(100), { bars, confirmed }, step).length
  assert.equal(count(2 * step * 1000 + 1999), 0)
  assert.equal(count(2 * step * 1000 + 2000), 1)
  assert.equal(count(undefined), 0)
  // A quiet market may not start another candle for hours.
  const quiet = { bars: bars.slice(0, 2), confirmed: 2 * step * 1000 + 2000 }
  assert.equal(visits(line(100), quiet, step).length, 1)
})

test('a line snapped to the last close still knows which side price came from', () => {
  const bars = candles(105, 100, [106, 100, 105], 105)
  assert.deepEqual(read(bars, 1.5 * step * 1000), [[2, 'Held above']])
})

test('lines from before this was released count from that day', () => {
  const day = Date.UTC(2026, 11, 29) / 1000
  const touch = [106, 99, 105]
  const bars = candles(105, touch, 105, 105, 105, 105, 105, touch, 105)
  const old = { kind: 'horizontal', points: [[0, 100]] }
  bars.forEach((bar, i) => (bar[0] = day + (i - 4) * step))
  assert.deepEqual(
    visits(old, known(bars), step).map((v) => v.index),
    [7],
  )
})

test('one replay follows sloped lines and boxes too', () => {
  const rising = replay((i) => [100 + i, 100 + i], candles(105, 106, [107, 101, 106], 107, 107), 1, 3)
  assert.deepEqual(
    rising.map((v) => [v.index, v.level, v.outcome]),
    [[2, 102, 'held']],
  )
  const box = () => [98, 100]
  const bars = candles(105, [105, 99, 99], [101, 99, 101], 105, 105)
  assert.deepEqual(
    replay(box, bars, 1, 3).map((v) => [v.index, v.level, v.outcome]),
    [[1, 100, 'held']],
  )
  assert.equal(replay(box, candles(105, 99, 97, 96, 95), 1, 3)[0].outcome, 'closed')
  assert.equal(
    bandOf({
      kind: 'trend',
      points: [
        [0, 1],
        [9, 2],
      ],
    }),
    undefined,
  )
})

test('coming back shows only what was missed, and a glance away keeps it', (t) => {
  const saved = new Map()
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  }
  t.after(() => delete globalThis.localStorage)
  let now = 10 * step * 1000
  t.mock.method(Date, 'now', () => now)
  assert.equal(newsFrom('SOL'), 0)
  leaveMarket('SOL', 0, now + 2000)
  now += 60_000
  assert.equal(newsFrom('SOL'), 0)
  now += 600_000
  assert.equal(newsFrom('SOL'), 10 * step * 1000)
  assert.equal(newsFrom('BTC'), 0)
  assert.equal(isNews({ last: 9 * step }, step, newsFrom('SOL')), false)
  assert.equal(isNews({ last: 10 * step }, step, newsFrom('SOL')), true)

  const bars = candles(...Array(12).fill(105), [106, 99, 105], 105)
  assert.equal(hasNews('SOL', known(bars), step), false)
  saved.set('wyklo:linesSOL', JSON.stringify([line(100)]))
  assert.equal(hasNews('SOL', known(bars), step), true)
  assert.equal(hasNews('SOL', known(bars.slice(0, 13)), step), false)

  // Leaving before its candles load, or before a finished one is confirmed, doesn't hide that visit.
  leaveMarket('SOL', newsFrom('SOL'), 0)
  assert.equal(hasNews('SOL', known(bars), step), true)
  leaveMarket('SOL', newsFrom('SOL'), 13 * step * 1000 + 1999)
  assert.equal(hasNews('SOL', known(bars), step), true)
  // Having just seen it puts the dot out at once.
  leaveMarket('SOL', newsFrom('SOL'), known(bars).confirmed)
  assert.equal(hasNews('SOL', known(bars), step), false)
})

test('a market is judged on the interval it opens at', (t) => {
  const drawn = JSON.stringify([line(100)])
  globalThis.localStorage = { getItem: (key) => (key === 'wyklo:linesSOL' ? drawn : null), setItem() {} }
  t.after(() => delete globalThis.localStorage)
  // Price broke the line and came back within the hour it was drawn in. The next hour stays clear.
  const quarters = candles(105, 98, 105, 105, 105, 105, 105, 105, 105)
  const hours = [
    [0, 105, 106, 97, 105, 1, 0],
    [3600, 105, 106, 104, 105, 1, 0],
    [7200, 105, 106, 104, 105, 1, 0],
  ]
  assert.equal(hasNews('SOL', known(quarters), 900), true)
  assert.equal(hasNews('SOL', known(hours), 3600), false)
  assert.deepEqual(visits(line(100), known(hours), 3600), [])
})
