import test from 'node:test'
import assert from 'node:assert/strict'
import {
  activityOf,
  describeActivity,
  isNews,
  isUnread,
  leaveMarket,
  lookAt,
  review,
} from '../src/chart/reviews.ts'
import { describeVisit, visits } from '../src/chart/visits.ts'
import { timeline } from '../src/market/timeline.ts'

const step = 900
// Closes in order, or [high, low, close] where a wick matters. The last candle is still moving.
const candles = (...rows) =>
  rows.map((row, i) => {
    const [high, low, close] = Array.isArray(row) ? row : [row, row, row]
    return [i * step, close, high, low, close, 1, 0]
  })
const line = (price, at = 1) => ({ kind: 'horizontal', points: [[0, price]], at })
// The provider answered once every candle but the last had finished.
const known = (bars, every = step, log = false) => ({
  bars,
  confirmed: (bars.at(-1)?.[0] ?? 0) * 1000 + 2000,
  axis: bars.length ? timeline(bars, every) : undefined,
  step: every,
  log,
})
const read = (bars, at) => visits(line(100, at), known(bars)).map((v) => [v.index, describeVisit(v)])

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
  const count = (confirmed) => visits(line(100), { ...known(bars), confirmed }).length
  assert.equal(count(2 * step * 1000 + 1999), 0)
  assert.equal(count(2 * step * 1000 + 2000), 1)
  assert.equal(count(undefined), 0)
  // A quiet market may not start another candle for hours.
  const quiet = { ...known(bars.slice(0, 2)), confirmed: 2 * step * 1000 + 2000 }
  assert.equal(visits(line(100), quiet).length, 1)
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
    visits(old, known(bars)).map((v) => v.index),
    [7],
  )
})

const story = (kind, points, scene) =>
  visits({ kind, points, at: 1 }, scene).map((v) => [v.index, v.level, describeVisit(v)])

test('a trend line is watched along its slope, past where it was drawn', () => {
  const rising = [
    [0, 100],
    [step, 101],
  ]
  const bars = candles(105, 106, 107, [108, 103, 107], 109, 109)
  assert.deepEqual(story('trend', rising, known(bars)), [[3, 103, 'Held above']])
  // Drawn from right to left, it is the same line.
  assert.deepEqual(story('trend', rising.toReversed(), known(bars)), [[3, 103, 'Held above']])
  // A flat price can close through a line that rises past it.
  assert.deepEqual(story('trend', rising, known(candles(103, 103, 103, 103, 103, 103))), [
    [4, 104, 'Closed below'],
  ])
  assert.deepEqual(story('trend', [rising[0], [0, 90]], known(bars)), [])
})

test('a trend line is straight on a log chart too, so its prices curve', () => {
  const doubling = [
    [0, 100],
    [step, 200],
  ]
  const bars = candles(500, 500, 500, [900, 800, 900], 5000, 9000)
  const [[index, level, words], ...rest] = story('trend', doubling, known(bars, step, true))
  assert.deepEqual([index, Math.round(level * 1e6) / 1e6, words], [3, 800, 'Held above'])
  assert.deepEqual(rest, [])
  assert.deepEqual(story('trend', doubling, known(bars)), [])
})

test('missing candles take no room, so a slope follows the candles and not the clock', () => {
  const bars = candles(105, 106, 107, [108, 103, 107], 109, 109)
  for (const bar of bars.slice(2)) bar[0] += 10 * step
  const points = [
    [0, 100],
    [step, 101],
  ]
  // The gap stretches the candle before it, which moves the end of the line.
  assert.deepEqual(story('trend', points, known(bars)), [[3, 103, 'Held above']])
})

test('a trend line that starts before the oldest candle waits until it can be placed', () => {
  const bars = candles(105, 106, [107, 101, 106], 107, 107, 107).map((b) => [
    b[0] + 90 * step,
    ...b.slice(1),
  ])
  const drawn = [
    [80 * step, 101],
    [91 * step, 101],
  ]
  assert.deepEqual(story('trend', drawn, known(bars)), [])
  assert.equal(story('trend', drawn, { ...known(bars), whole: true }).length, 1)
  // Too far back to read. Even spacing still says where it is, and gaps make it a guess.
  const ancient = [[-1e8, 101], drawn[1]]
  assert.equal(story('trend', ancient, known(bars)).length, 1)
  bars.at(-1)[0] += step
  assert.deepEqual(story('trend', ancient, known(bars)), [])
})

test('each edge of a box tells its own story', () => {
  const box = [
    [step, 100],
    [0, 98],
  ]
  assert.deepEqual(story('rect', box, known(candles(105, [105, 99, 99], [101, 99, 101], 105, 105))), [
    [2, 100, 'Back above box'],
  ])
  assert.deepEqual(story('rect', box, known(candles(105, 99, 97, 96, 95))), [
    [1, 100, 'Entered box'],
    [2, 98, 'Closed below box'],
  ])
  assert.deepEqual(story('rect', box, known(candles(99, 99, [99.5, 98, 99], 99, 99))), [
    [2, 98, 'Held inside box'],
  ])
  assert.equal(visits({ kind: 'fib', points: box, at: 1 }, known(candles(1, 2))), undefined)
})

test('a close through one edge outranks a wick to the other on the same candle', () => {
  const box = [
    [0, 98],
    [step, 100],
  ]
  const last = (...rows) => story('rect', box, known(candles(...rows))).at(-1)[2]
  assert.equal(last(99, 99, [103, 97, 102], 103), 'Closed above box')
  assert.equal(last(99, 99, [103, 95, 96], 95), 'Closed below box')
  // A breakout that fails is newer than the close through the other edge before it.
  assert.equal(last(97, 97, 101, [101, 97, 99], 99), 'Back inside box')
  assert.equal(last(101, 101, 97, [101, 97, 99], 99), 'Back inside box')
  // Another touch of the bottom doesn't make the close through it newer than the failed breakout.
  assert.equal(last(97, 97, 101, 99, [99, 97.5, 99], 99), 'Back inside box')
  // Straight through both, the far edge says where price ended up.
  assert.equal(last(105, 105, [105, 95, 96], 95), 'Closed below box')
  assert.equal(last(95, 95, [105, 95, 104], 105), 'Closed above box')
})

function storage(t) {
  const saved = new Map()
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  }
  // Reviews are written after a frame. Run that now, so nothing is left for the next test.
  let write
  globalThis.requestAnimationFrame = (cb) => (write = cb)
  const flush = () => {
    const { setTimeout } = globalThis
    globalThis.setTimeout = (cb) => cb()
    write?.()
    globalThis.setTimeout = setTimeout
  }
  t.after(() => {
    flush()
    delete globalThis.localStorage
    delete globalThis.requestAnimationFrame
  })
  return { saved, flush }
}

test('reviewed activity goes on the next look, and a glance away keeps it', (t) => {
  const { saved, flush } = storage(t)
  let now = 100 * step * 1000
  t.mock.method(Date, 'now', () => now)
  const drawn = { ...line(100), key: 'mine' }
  saved.set('wyklo:linesSOL', JSON.stringify([drawn]))
  const scene = known(candles(...Array(12).fill(105), [106, 99, 105], 105))
  const [visit] = visits(drawn, scene)
  const look = lookAt('SOL')
  assert.equal(isUnread(look, drawn, '15m', visit), true)
  // Leaving without having seen it changes nothing.
  leaveMarket(look)
  assert.equal(!!activityOf('SOL', '15m', scene).activity, true)
  review(look, drawn, '15m', visit)
  assert.equal(isNews(look, drawn, '15m', visit), true)
  leaveMarket(look)
  assert.equal(!!activityOf('SOL', '15m', scene).activity, false)
  now += 60_000
  assert.equal(isNews(lookAt('SOL'), drawn, '15m', visit), true)
  now += 600_000
  assert.equal(isNews(lookAt('SOL'), drawn, '15m', visit), false)
  // Looks from before each visit was kept still count, on every interval.
  saved.set('wyklo:looks', JSON.stringify({ BTC: { from: 0, left: now, seen: 13 * step * 1000 } }))
  assert.equal(isUnread(lookAt('BTC'), drawn, '15m', visit), false)
  assert.equal(isUnread(lookAt('BTC'), drawn, '15m', { ...visit, last: 13 * step }), true)
  flush()
  // Damaged storage costs nothing but the reviews.
  saved.set('wyklo:reviewsSOL', '{"mine:15m:":[7]}')
  assert.equal(isUnread(lookAt('SOL'), drawn, '15m', visit), true)
})

test('each drawing, interval, edge and visit is reviewed on its own', (t) => {
  storage(t)
  const look = lookAt('SOL')
  const [mine, other] = [
    { ...line(100), key: 'mine' },
    { ...line(100), key: 'other' },
  ]
  const at = (start, last = start, time = start, edge) => ({ start, last, time, edge })
  const [older, newer] = [at(step), at(20 * step)]
  review(look, mine, '15m', newer)
  const unread = (drawing, frame, visit) => isUnread(lookAt('SOL'), drawing, frame, visit)
  assert.equal(unread(mine, '15m', newer), false)
  // Seeing the newer one leaves the older one, and seeing that brings nothing back.
  assert.equal(unread(mine, '15m', older), true)
  review(look, mine, '15m', older)
  assert.equal(unread(mine, '15m', older), false)
  assert.equal(unread(mine, '15m', newer), false)
  assert.equal(unread(other, '15m', newer), true)
  assert.equal(unread(mine, '1h', newer), true)
  assert.equal(unread(mine, '15m', at(20 * step, 20 * step, 20 * step, 'top')), true)
  // Another touch is the same story. A close through the line afterwards is a new one.
  assert.equal(unread(mine, '15m', at(20 * step, 22 * step)), false)
  const closed = at(20 * step, 23 * step, 23 * step)
  assert.equal(unread(mine, '15m', closed), true)
  review(look, mine, '15m', closed)
  assert.equal(unread(mine, '15m', closed), false)
  assert.equal(unread(mine, '15m', older), false)
  // The list stays bounded, and what falls off never comes back.
  for (let i = 0; i < 600; i++) review(look, mine, '15m', at((30 + i * 10) * step))
  assert.equal(lookAt('SOL').reviews['mine:15m:'].length, 500)
  assert.equal(unread(mine, '15m', older), false)
  assert.equal(unread(mine, '15m', at(6020 * step)), false)
  assert.equal(unread(mine, '15m', at(6040 * step)), true)
})

test('reviews in another tab are kept, and a drawing keeps its own for as long as it lives', (t) => {
  const { saved } = storage(t)
  let now = 1e12
  t.mock.method(Date, 'now', () => now)
  const visit = { start: step, last: step, time: step }
  const [kept, gone] = [
    { ...line(100), key: 'kept' },
    { ...line(100), key: 'gone' },
  ]
  const [one, two] = [lookAt('SOL'), lookAt('SOL')]
  review(one, kept, '15m', visit)
  review(two, gone, '15m', visit)
  assert.deepEqual(Object.keys(lookAt('SOL').reviews), ['kept:15m:', 'gone:15m:'])
  saved.set('wyklo:linesSOL', JSON.stringify([kept]))
  now += 40 * 86_400_000
  review(two, kept, '1h', visit)
  assert.deepEqual(Object.keys(lookAt('SOL').reviews), ['kept:15m:', 'kept:1h:'])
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
  assert.equal(!!activityOf('SOL', '15m', known(quarters)).activity, true)
  assert.equal(!!activityOf('SOL', '1h', known(hours, 3600)).activity, false)
  assert.deepEqual(visits(line(100), known(hours, 3600)), [])
})

test('a box says where price ended up, even when one candle spans it', () => {
  const box = {
    kind: 'rect',
    points: [
      [0, 98],
      [step, 100],
    ],
    at: 1,
  }
  // Prices wander on a coarse grid, so candles often touch, cross and span both edges.
  let seed = 7
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n
  let close = 99
  const bars = candles(
    ...Array.from({ length: 5000 }, () => {
      close = Math.min(108, Math.max(90, close + (next(5) - 2) / 2 + (next(40) ? 0 : 3 - next(7))))
      return [close + next(4) / 2, close - next(4) / 2, close]
    }),
  )
  const found = visits(box, known(bars))
  const words = new Set()
  for (const visit of found) {
    const settled = bars[visit.index][4]
    const place = settled > 100 ? 'above' : settled < 98 ? 'below' : 'inside'
    assert.equal(visit.place, place)
    assert.ok(describeVisit(visit).includes(place) || describeVisit(visit) === 'Entered box')
    words.add(describeVisit(visit))
  }
  assert.ok(words.size === 9, [...words].join())
})

test('a row names the newest unread event across a market’s drawings', (t) => {
  const { saved } = storage(t)
  const drawing = (key, kind, ...points) => ({ kind, points, at: 1, key })
  const top = drawing('top', 'horizontal', [0, 142.5])
  const low = drawing('low', 'horizontal', [0, 138])
  const box = drawing('box', 'rect', [step, 138], [2 * step, 142])
  const slope = drawing('slope', 'trend', [0, 138], [step, 138.01])
  const scene = known(candles(140, 140, [140, 137.9, 139], 139, 143, 143, 143))
  const tell = (...lines) => {
    saved.set('wyklo:linesSOL', JSON.stringify(lines))
    const { activity } = activityOf('SOL', '15m', scene)
    return activity && describeActivity('SOL', activity)
  }
  assert.equal(tell(low), 'Held above $138.00')
  assert.equal(tell(slope), 'Held above trendline')
  assert.equal(tell(box), 'Closed above box')
  assert.equal(tell(top, low), 'Closed above $142.50')
  assert.equal(tell(low, top), 'Closed above $142.50')
  // Once that is seen, the older one is still waiting.
  const { activity } = activityOf('SOL', '15m', scene)
  review(lookAt('SOL'), top, activity.frame, activity.visit)
  assert.equal(tell(low, top), 'Held above $138.00')
  // What came before an event already seen at the same drawing may no longer be true.
  const broken = known(candles(140, [140, 137.9, 139], 139, 139, 139, 139, 139, 137, 137))
  saved.set('wyklo:linesSOL', JSON.stringify([low]))
  const [held, closed] = visits(low, broken)
  assert.equal(describeVisit(held), 'Held above')
  review(lookAt('SOL'), low, '15m', closed)
  assert.equal(isUnread(lookAt('SOL'), low, '15m', held), true)
  assert.equal(activityOf('SOL', '15m', broken).activity, undefined)
  assert.equal(tell(top), undefined)
  assert.equal(tell(), undefined)
  const say = (drawn, ...rows) =>
    describeActivity('SOL', { line: drawn, visit: visits(drawn, known(candles(...rows))).at(-1) })
  assert.equal(say({ ...low, points: [[0, 138.125]] }, 140, [139, 138, 139], 139), 'Held above $138.125')
  assert.equal(say(low, 140, 137, 139, 139), 'Broke below $138.00, came back')
  assert.equal(say(box, 145, 145, 140, 140), 'Entered $138.00–$142.00 box')
  assert.equal(say(box, 140, 140, 143, 140, 140), 'Back inside box')
})
