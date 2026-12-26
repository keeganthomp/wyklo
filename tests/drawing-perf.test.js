import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCanvas, Path2D } from '@napi-rs/canvas'
import { Chart } from '../src/chart/chart.ts'

function fixture() {
  const ink = createCanvas(100, 100).getContext('2d')
  return Object.assign(Object.create(Chart.prototype), {
    dpr: 1,
    ink,
    W: 100,
    bottom: 100,
    points: [],
    tx: (t) => t,
    y: (v) => 100 - v,
  })
}

test('panning skips offscreen strokes but preserves crossings, turns and edge pixels', () => {
  const chart = fixture()
  const c = chart.ink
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

test('offscreen levels skip canvas work without clipping labels that reach into the pane', (t) => {
  const chart = fixture()
  chart.y = (v) => v
  chart.dx = 8
  const ink = chart.ink
  const reference = createCanvas(100, 100).getContext('2d')
  for (const c of [ink, reference]) {
    c.font = '12px sans-serif'
    c.textBaseline = 'middle'
  }
  const stroke = t.mock.method(ink, 'stroke')
  const label = t.mock.method(ink, 'fillText')
  const measure = t.mock.method(ink, 'measureText')
  for (const kind of ['fib', 'ruler', 'horizontal']) {
    chart.draw(ink, {
      kind,
      points: [
        [20, 150],
        [80, 175],
      ],
    })
  }
  chart.draw(ink, {
    kind: 'fib',
    points: [
      [-90, 20],
      [-70, 65],
    ],
  })
  assert.deepEqual(
    [stroke, label, measure].map((fn) => fn.mock.callCount()),
    [0, 0, 0],
  )

  for (const [kind, from, to] of [
    ['fib', [-4, 20], [-12, 90]],
    ['fib', [80, 109], [5, 103]],
    ['ruler', [180, 10], [120, 50]],
    ['ruler', [10, 110], [40, 124]],
    ['horizontal', [120, 99.8]],
  ]) {
    const line = { kind, points: to ? [from, to] : [from] }
    for (const c of [ink, reference]) {
      c.clearRect(0, 0, 100, 100)
      chart.draw(c, line)
    }
    const expected = reference.getImageData(0, 0, 100, 100).data
    assert.ok(expected.some(Boolean), kind)
    assert.deepEqual(ink.getImageData(0, 0, 100, 100).data, expected)
  }
})

test('a brush preview projects only appended points until the axes change', (t) => {
  const previous = globalThis.Path2D
  globalThis.Path2D = Path2D
  t.after(() => {
    if (previous) globalThis.Path2D = previous
    else delete globalThis.Path2D
  })
  const chart = fixture()
  const c = createCanvas(100, 100).getContext('2d')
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
  const { pointers } = await import('../src/rooms/pointers.ts')
  const { sample } = await import('../src/chart/drawings.ts')
  const queue = new Map()
  let id = 0
  const reduced = { matches: true }
  Object.assign(globalThis, {
    requestAnimationFrame: (cb) => {
      queue.set(++id, cb)
      return id
    },
    cancelAnimationFrame: (k) => queue.delete(k),
    document: { createElement: () => Object.assign(createCanvas(100, 100), { remove() {} }) },
    devicePixelRatio: 1,
    matchMedia: () => reduced,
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
  // A line in someone's hand moves with their cursor, and letting go keeps the cursor on screen.
  reduced.matches = false
  const drag = (x, extra) => {
    const held = {
      kind: 'trend',
      points: [
        [0, 0],
        [x, 9],
      ],
      ...extra,
    }
    overlay.receive('b', { p: [x, 9], symbol: 'SOL', line: held, t: performance.now() + x })
    overlay.redraw(true)
    return chart.draw.mock.calls.at(-1).arguments[1].points
  }
  drag(20)
  const [start, end] = drag(60)
  assert.deepEqual(start, [0, 0])
  assert.ok(end[0] < 60, String(end))
  assert.deepEqual(drag(80, { uid: crypto.randomUUID() }).at(-1), [80, 9])
  assert.equal(overlay.count(), 1)
})
