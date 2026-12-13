import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCanvas, Path2D } from '@napi-rs/canvas'
import { Chart } from '../src/chart/chart.ts'

function fixture() {
  const ink = createCanvas(100, 100).getContext('2d')
  return Object.assign(Object.create(Chart.prototype), {
    ink,
    W: 100,
    bottom: 100,
    points: [],
    tx: (t) => t,
    y: (v) => 100 - v,
  })
}

test('panning skips offscreen strokes but preserves crossings, turns and edge pixels', () => {
  const chart = fixture(),
    c = chart.ink
  const line = { kind: 'brush', points: Array.from({ length: 512 }, (_, i) => [i / 10, 50]) }
  let reads = 0
  chart.tx = (t) => {
    reads++
    return t - 200
  }
  chart.draw(c, line)
  assert.ok(reads <= 2)
  chart.tx = (t) => t
  chart.draw(c, line)
  chart.draw(c, {
    kind: 'trend',
    points: [
      [-10, 80],
      [110, 80],
    ],
  })
  chart.draw(c, {
    kind: 'brush',
    points: [
      [-10, 30],
      [60, 30],
      [-10, 30],
    ],
  })
  chart.draw(c, {
    kind: 'brush',
    points: [
      [-0.2, 0],
      [-0.2, 100],
    ],
  })
  for (const [x, y] of [
    [25, 50],
    [50, 20],
    [25, 70],
    [0, 10],
  ])
    assert.ok(c.getImageData(x, y, 1, 1).data[3])
})

test('a brush preview projects only appended points until the axes change', (t) => {
  const previous = globalThis.Path2D
  globalThis.Path2D = Path2D
  t.after(() => {
    if (previous) globalThis.Path2D = previous
    else delete globalThis.Path2D
  })
  const chart = fixture(),
    c = createCanvas(100, 100).getContext('2d')
  const stroke = { kind: 'brush', points: chart.points }
  let reads = 0
  chart.tx = (x) => {
    reads++
    return x
  }
  for (let i = 0; i < 64; i++) {
    chart.points.push([i, i])
    c.clearRect(0, 0, 100, 100)
    chart.draw(c, stroke)
  }
  assert.equal(reads, 64)
  chart.y = (v) => v
  c.clearRect(0, 0, 100, 100)
  chart.draw(c, stroke)
  assert.equal(reads, 128)
  chart.draw(chart.ink, { ...stroke, points: stroke.points.slice() })
  assert.deepEqual(c.getImageData(0, 0, 100, 100).data, chart.ink.getImageData(0, 0, 100, 100).data)
})

test('final direct previews bridge confirmation without entering the chart or bypassing access', async (t) => {
  const { pointers, sample } = await import('../src/rooms/pointers.ts')
  const queue = new Map()
  let id = 0
  Object.assign(globalThis, {
    requestAnimationFrame: (cb) => {
      queue.set(++id, cb)
      return id
    },
    cancelAnimationFrame: (k) => queue.delete(k),
    document: { createElement: () => Object.assign(createCanvas(100, 100), { remove() {} }) },
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: true }),
  })
  t.after(() => {
    overlay.close()
    for (const k of [
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'document',
      'devicePixelRatio',
      'matchMedia',
    ])
      delete globalThis[k]
  })
  const chart = Object.assign(fixture(), {
    sym: 'SOL',
    w: 100,
    h: 100,
    bars: [1],
    drawings: [],
    el: { append() {} },
    draw: t.mock.fn(),
  })
  const guest = { id: 'b', draw: 0, name: 'Guest' }
  const overlay = pointers(chart, { me: 'a', people: [guest] })
  const points = Array.from({ length: 200 }, (_, i) => [i, i])
  const line = { kind: 'brush', points: sample(points, 64), uid: crypto.randomUUID() }
  assert.deepEqual([line.points.length, line.points[0], line.points.at(-1)], [64, [0, 0], [199, 199]])
  const cursor = { p: [10, 12], symbol: 'SOL', line }
  assert.equal(overlay.receive('b', cursor).line, undefined)
  guest.draw = 1
  overlay.receive('b', cursor)
  overlay.receive('b', null)
  overlay.redraw(true)
  assert.equal(chart.draw.mock.callCount(), 1)
  assert.equal(chart.drawings.length, 0)
  chart.drawings = [line]
  overlay.reconcile()
  overlay.redraw(true)
  assert.equal(chart.draw.mock.callCount(), 1)
})
