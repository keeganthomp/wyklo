import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shareChart } from '../src/chart/location.ts'
import { defaults } from '../src/chart/options.ts'
import { longest, lookOf, readSnapshot, simplify, writeSnapshot } from '../src/chart/snapshot.ts'
import { viewEnd } from '../src/chart/view.ts'
import { chartAddress } from '../src/shared/hosts.ts'

const look = { type: 'line', log: true, enabled: ['fast', 'rsi'] }
const view = { from: 1766700000, to: 1766790000, scale: 1.25, panY: -0.5, live: false }
const lines = [
  {
    kind: 'trend',
    points: [
      [1766700300, 61.25],
      [1766780000, 58.001],
    ],
  },
  { kind: 'horizontal', points: [[1766600000, 60]] },
  { kind: 'text', points: [[1766750000, 59.5]], text: 'Breakout? ~ _ 📈' },
]
// Drawings arrive with no more than these.
const plain = (list) => list.map(({ kind, points, text }) => ({ kind, points, ...(text && { text }) }))

test('a link carries the look, the view and every drawing', () => {
  const text = writeSnapshot('SOL', { look, view, lines })
  assert.match(text, /^[\w~-]+$/)
  const read = readSnapshot('SOL', text)
  assert.deepEqual({ ...read, lines: plain(read.lines) }, { look, view, lines })
  assert.equal(chartAddress('/chart/SOL/1h/' + text).snapshot, text)
  // Tiny prices keep every digit they are quoted in.
  const [tiny] = readSnapshot(
    'BONK',
    writeSnapshot('BONK', { look, view, lines: [{ kind: 'horizontal', points: [[1, 1e-9]] }] }),
  ).lines
  assert.equal(tiny.points[0][1], 1e-9)
})

test('an ordinary chart needs no more than its address', () => {
  const ordinary = lookOf(defaults)
  assert.equal(writeSnapshot('SOL', { look: ordinary, lines: [] }), '')
  const text = writeSnapshot('SOL', { look, lines: [] })
  assert.deepEqual(readSnapshot('SOL', text), { look, lines: [] })
})

test('a made-up link is refused whole', () => {
  const good = 'candles_slow~tqg3bd_72a5'
  assert.ok(readSnapshot('SOL', good + '~horizontal_1_1bnx'))
  for (const text of [
    '',
    'bars_slow',
    'candles_constructor',
    'candles_slow_slow',
    'candles~',
    'candles~-1_5',
    'candles~5_0',
    'candles~5_5_0_0',
    'candles~5_5_1',
    good + '~',
    good + '~cross_1_1',
    good + '~trend_1_1',
    good + '~trend_1_1_1',
    good + '~horizontal_1_0',
    good + '~horizontal_1_zzzzzzzzzzzz',
    good + '~horizontal_-zzzzzzzz_1',
    good + '~text_1',
    good + '~text_*_1_1bnx',
    good + '~text_' + 'QUFB'.repeat(28) + '_1_1bnx',
    good + '~horizontal_1_1bnx'.repeat(longest / 16),
  ])
    assert.equal(readSnapshot('SOL', text), undefined, text)
})

const flat = [(t) => t, (p) => p]
test('a freehand stroke loses only points nobody could see', () => {
  const wave = Array.from({ length: 400 }, (_, i) => [i, 50 + 20 * Math.sin(i / 30)])
  const fewer = simplify(wave, flat, 0.5)
  assert.ok(fewer.length < 60)
  assert.deepEqual([fewer[0], fewer.at(-1)], [wave[0], wave.at(-1)])
  for (const [x, y] of wave) {
    const i = Math.max(
      1,
      fewer.findIndex(([t]) => t >= x),
    )
    const [[a, b], [c, d]] = [fewer[i - 1], fewer[i]]
    assert.ok(Math.abs(b + ((d - b) * (x - a)) / (c - a) - y) < 0.8)
  }
})

const chartWith = (drawings, more) => ({
  sym: 'SOL',
  frame: '1h',
  opts: defaults,
  bars: [[1766700000]],
  drawings,
  start: 0,
  visible: 100,
  axisTime: { time: (i) => 1766700000 + i * 3600 },
  tx: (t) => (t - 1766700000) / 360,
  y: (p) => p,
  offset: 0,
  scale: 1,
  panY: 0,
  ...more,
})
test('sharing says what the link holds, and hidden drawings never leave', () => {
  assert.deepEqual(shareChart(chartWith([])), { link: '/chart/SOL/1h', note: 'SOL · 1h' })
  assert.equal(shareChart(chartWith(lines, { hidden: true })).link, '/chart/SOL/1h')
  assert.equal(shareChart(chartWith(lines)).note, 'SOL · 1h · 3 drawings')
  assert.equal(shareChart(chartWith(lines.slice(1, 2))).note, 'SOL · 1h · 1 drawing')
  const { link, note } = shareChart(chartWith(Array.from({ length: 200 }, () => lines[0])))
  const { snapshot } = chartAddress(link)
  assert.ok(snapshot.length <= longest)
  const { length } = readSnapshot('SOL', snapshot).lines
  assert.ok(length > 40)
  assert.equal(note, `SOL · 1h · newest ${length} of 200 drawings`)
})

test('a live view takes in what came after, until that would squeeze what was shared', () => {
  const live = { ...view, live: true }
  assert.deepEqual(readSnapshot('SOL', writeSnapshot('SOL', { look, view: live, lines })).view, live)
  const later = (part) => view.to + part * (view.to - view.from)
  assert.equal(viewEnd(live, later(0.4)), later(0.4))
  assert.equal(viewEnd(live, later(0.6)), view.to)
  assert.equal(viewEnd(view, later(0.4)), view.to)
})
test('every part of a link ends in a letter or number, whatever the note', () => {
  for (const text of ['?', '>>>', '???', 'ÿÿ', '~', '—'])
    assert.match(writeSnapshot('SOL', { look, view, lines: [{ ...lines[2], text }] }), /[a-z0-9]$/)
})
