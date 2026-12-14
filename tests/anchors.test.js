import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eachAnchor, hitAnchor, hitStroke, moveAnchor } from '../src/chart/anchors.ts'

const fixture = (...drawings) => ({
  W: 300,
  bottom: 200,
  drawings,
  tx: (t) => 2 * (t - 1000),
  y: (p) => 200 - 2 * p,
})
const line = (kind, ...points) => ({ kind, points })
const start = [1020, 80],
  end = [1120, 20]
const trend = line('trend', start, end)
const first = { index: 0, x: 0, y: 0 }
const handles = (chart, drawing) => {
  const result = []
  eachAnchor(chart, drawing, (...args) => result.push(args))
  return result
}

test('all four rectangle and ruler corners move independently, preserving the opposite corner', () => {
  for (const kind of ['rect', 'ruler']) {
    const shape = { ...line(kind, start, end), uid: 'stable', id: 'owner', rev: 4 }
    const chart = fixture(shape)
    assert.deepEqual(handles(chart, shape), [
      [40, 40, 0, 0],
      [240, 160, 1, 1],
      [40, 160, 0, 1],
      [240, 40, 1, 0],
    ])
    for (const [px, py, x, y] of handles(chart, shape)) {
      const anchor = hitAnchor(chart, [px, py], false)
      assert.deepEqual(anchor, { index: 0, x, y })
      const moved = moveAnchor(shape, anchor, [1100, 55])
      const expected = [
        [x ? 1020 : 1100, y ? 80 : 55],
        [x ? 1100 : 1120, y ? 55 : 20],
      ]
      assert.deepEqual(moved, { ...shape, points: expected })
      assert.deepEqual(shape.points, [
        [1020, 80],
        [1120, 20],
      ])
    }
  }
})

test('overlapping anchors prioritize distance, then topmost, then horizontal levels', () => {
  const chart = fixture(
    trend,
    line('fib', end, start),
    line('text', [1024, 80]),
    line('horizontal', [0, 80]),
  )
  assert.deepEqual(hitAnchor(chart, [40, 40], false), { index: 1, x: 1, y: 1 })
  assert.deepEqual(hitAnchor(chart, [44, 40], false), { index: 2, x: 0, y: 0 })
  assert.deepEqual(hitAnchor(chart, [43, 40], false), { index: 1, x: 1, y: 1 })
  assert.deepEqual(hitAnchor(chart, [140, 40], false), { index: 3, x: 0, y: 0 })
  chart.drawings.push(line('horizontal', [1000, 78]))
  assert.equal(hitAnchor(chart, [140, 42], false).index, 4)
  assert.equal(hitAnchor(chart, [140, 41], false).index, 3)
  assert.equal(hitAnchor(chart, [140, 34], false), null)
  assert.equal(hitAnchor(chart, [140, 34], true).index, 3)
})

test('mouse and touch radii work in screen pixels on log axes and ignore clipped handles', () => {
  const shape = line('trend', [1020, 1e-6], [1150, 1])
  const chart = fixture(shape)
  chart.y = (p) => -20 * Math.log10(p)
  assert.deepEqual(handles(chart, shape), [[40, 120, 0, 0]])
  assert.deepEqual(hitAnchor(chart, [46, 128], false), first)
  assert.equal(hitAnchor(chart, [47, 128], false), null)
  assert.deepEqual(hitAnchor(chart, [62, 120], true), first)
  assert.equal(hitAnchor(chart, [63, 120], true), null)
  assert.equal(hitAnchor(chart, [299, 0], true), null)
  chart.drawings = [line('trend', [999, 1e-6], [1120, 1e-10])]
  assert.deepEqual(handles(chart, chart.drawings[0]), [])
  assert.equal(hitAnchor(chart, [0, 120], true), null)
  assert.equal(hitAnchor(chart, [240, 199], true), null)
})

test('selecting a shared drawing requires current drawing access and authorship, even as host', () => {
  const chart = fixture({ ...trend, id: 'me' }, { ...trend, id: 'guest' }, trend)
  chart.room = { owner: true, allowed: true, me: 'me' }
  assert.deepEqual(hitAnchor(chart, [40, 40], false), first)
  assert.equal(hitStroke(chart, [140, 100], false), 0)
  for (const room of [{ allowed: true }, { allowed: true, me: 'other' }, { allowed: false, me: 'me' }]) {
    chart.room = room
    assert.deepEqual(handles(chart, chart.drawings[0]), [])
    assert.equal(hitAnchor(chart, [40, 40], true), null)
    assert.equal(hitStroke(chart, [140, 100], true), -1)
  }
})

test('hit-testing excludes hidden layers, axes, brushes and unseen lines', () => {
  const chart = fixture(trend)
  chart.hidden = true
  assert.deepEqual(handles(chart, trend), [])
  assert.equal(hitAnchor(chart, [40, 40], true), null)
  assert.equal(hitStroke(chart, [140, 100], true), -1)
  chart.hidden = false
  chart.drawings = [
    line('brush', start, end),
    line('horizontal', [1120, 101]),
    line('trend', [1000, 0], [1120, 0]),
  ]
  for (const p of [
    [40, 40],
    [140, 100],
    [1, 0],
    [2, 199],
  ]) {
    assert.equal(hitAnchor(chart, p, true), null)
    assert.equal(hitStroke(chart, p, true), -1)
  }
  chart.drawings = [line('trend', [996, 99], [1001, 104])]
  assert.equal(hitStroke(chart, [0, 0], true), -1)
  chart.drawings = [line('horizontal', [1100, 1])]
  for (const p of [
    [-1, 198],
    [300, 198],
    [10, 200],
  ]) {
    assert.equal(hitAnchor(chart, p, true), null)
    assert.equal(hitStroke(chart, p, true), -1)
  }
})

test('stroke selection follows the visible line and box edges, leaving empty areas pannable', () => {
  const chart = fixture(trend)
  assert.equal(hitStroke(chart, [140, 100], false), 0)
  assert.equal(hitStroke(chart, [140, 108], false), -1)
  assert.equal(hitStroke(chart, [140, 108], true), 0)
  assert.equal(hitStroke(chart, [270, 178], true), -1)
  chart.drawings.push(line('trend', [1070, 200], [1070, -10]))
  assert.equal(hitStroke(chart, [140, 100], false), 1)
  assert.equal(hitStroke(chart, [144, 102], false), 0)
  for (const kind of ['rect', 'ruler']) {
    chart.drawings = [line(kind, end, start)]
    for (const p of [
      [140, 40],
      [140, 160],
      [40, 100],
      [240, 100],
    ]) {
      assert.equal(hitStroke(chart, p, false), 0)
    }
    assert.equal(hitStroke(chart, [140, 100], true), -1)
  }
})

test('Fibonacci uses projected horizontal levels and annotation hits match measured text width', () => {
  const chart = fixture(line('fib', [1020, 1], [1120, 1e-8]))
  chart.y = (p) => -20 * Math.log10(p)
  for (const ratio of [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]) {
    assert.equal(hitStroke(chart, [130, 160 * ratio], false), 0)
  }
  assert.equal(hitStroke(chart, [130, 20], true), -1)
  chart.drawings = [{ kind: 'text', points: [[1020, 1e-4]], text: 'Test' }]
  chart.ink = { measureText: (text) => ({ width: text.length * 7 }) }
  assert.equal(hitStroke(chart, [65, 80], false), 0)
  assert.equal(hitStroke(chart, [74, 80], false), -1)
  assert.equal(hitStroke(chart, [30, 80], false), -1)
})

test('horizontal corrections change only price, text keeps its label and trends share untouched points', () => {
  const level = line('horizontal', [-1, 75])
  const chart = fixture(level)
  assert.deepEqual(handles(chart, level), [[150, 50, 0, 0]])
  chart.cursor = [90, 55]
  assert.deepEqual(handles(chart, level), [[90, 50, 0, 0]])
  chart.snapped = { x: 92 }
  assert.deepEqual(handles(chart, level), [[92, 50, 0, 0]])
  assert.equal(moveAnchor(level, first, [1002, 75]), level)
  assert.deepEqual(moveAnchor(level, first, [1100, 78]).points, [[-1, 78]])
  const text = { ...line('text', start), text: 'Watch this' }
  assert.deepEqual(moveAnchor(text, first, end), { ...text, points: [end] })
  const moved = moveAnchor(trend, first, [1120, 1e-8])
  assert.equal(moved.points[1], trend.points[1])
  assert.deepEqual(moved.points[0], [1120, 1e-8])
  assert.notEqual(moveAnchor(trend, first, [1150, 20]), trend)
})

test('invalid, unchanged and collapsed moves preserve the original drawing by identity', () => {
  for (const p of [
    start,
    end,
    [Infinity, 30],
    [1e12, 30],
    [1021, 0],
    [1021, -1],
    [1021, NaN],
    [1021, 1e12],
  ]) {
    assert.equal(moveAnchor(trend, first, p), trend)
  }
  assert.equal(moveAnchor(trend, { ...first, y: 1 }, [1023, 30]), trend)
  assert.equal(moveAnchor(trend, { ...first, x: 3 }, [1023, 30]), trend)
  const brush = line('brush', start, end)
  assert.equal(moveAnchor(brush, first, [1050, 50]), brush)
  for (const kind of ['fib', 'rect']) {
    const shape = line(kind, start, end)
    assert.equal(moveAnchor(shape, first, [1120, 90]), shape)
    assert.equal(moveAnchor(shape, first, [1000, 20]), shape)
  }
})
