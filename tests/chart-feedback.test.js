import { test } from 'node:test'
import { palette } from '../src/shared/palette.ts'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { bindControls, snapTarget } from '../src/chart/controls.ts'
import { position } from '../src/rooms/pointers.ts'
import { Chart } from '../src/chart/chart.ts'
import { paintDots } from '../src/chart/dots.ts'
import { activityOf, describeActivity, isUnread, lookAt } from '../src/chart/reviews.ts'
import { describeVisit } from '../src/chart/visits.ts'
import { read, saveLater } from '../src/shared/storage.ts'
import { fixtureBars } from './fixtures.js'
import { studies } from '../src/chart/indicators.ts'

function frames(t) {
  const queue = new Map()
  let id = 0
  globalThis.requestAnimationFrame = (cb) => {
    queue.set(++id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (k) => queue.delete(k)
  t.after(() => {
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
  })
  return () => {
    const list = [...queue.values()]
    queue.clear()
    list.forEach((cb) => cb(0))
    return list.length
  }
}

test('touch has immediate price feedback and distinguishes pan from held inspection', (t) => {
  const flush = frames(t)
  const el = { setPointerCapture() {} }
  const chart = {
    el,
    bars: Array(60),
    x: () => 1,
    W: 480,
    bottom: 180,
    visible: 40,
    dx: 10,
    scale: 1,
    offset: 1,
    points: [],
    tool: 'cross',
    stopMotion() {},
    render: t.mock.fn(),
    hover: t.mock.fn(),
  }
  bindControls(chart)
  const tap = (offsetX, timeStamp) => ({
    target: el,
    offsetX,
    offsetY: 80,
    timeStamp,
    pointerId: 1,
    pointerType: 'touch',
  })
  el.onpointerdown(tap(80, 0))
  assert.deepEqual(chart.cursor, [80, 80])
  assert.equal(chart.hover.mock.callCount(), 1)
  el.onpointermove(tap(130, 12))
  assert.equal(chart.cursor, null)
  assert.equal(chart.offset, 6)
  el.onpointerup(tap(130, 100))
  el.onpointerdown(tap(80, 200))
  el.onpointermove(tap(130, 410))
  el.onpointermove(tap(140, 411))
  assert.equal(flush(), 1)
  assert.deepEqual(chart.cursor, [140, 80])
  assert.equal(chart.offset, 6)
})

function drawingGesture(t, tool) {
  const el = { setPointerCapture() {} }
  const chart = {
    el,
    bars: [1],
    x: () => 1,
    timeAt: (x) => x,
    value: (y) => y,
    points: [],
    tool,
    stopMotion() {},
    hover: t.mock.fn(),
    zoom: t.mock.fn(),
    add: t.mock.fn(),
    events: { text: t.mock.fn() },
  }
  bindControls(chart)
  const touch = (offsetX, pointerId = 1) => ({
    target: el,
    pointerType: 'touch',
    pointerId,
    offsetX,
    offsetY: 80,
  })
  return { chart, el, touch }
}

test('brush captures inter-frame pen samples but submits one preview per frame', (t) => {
  const flush = frames(t)
  const { chart, el } = drawingGesture(t, 'brush')
  chart.timeAt = (x) => 2 * x
  const e = {
    target: el,
    pointerType: 'pen',
    pointerId: 7,
    offsetX: 2,
    offsetY: 3,
    clientX: 12,
    clientY: 13,
  }
  el.onpointerdown(e)
  el.onpointermove({
    ...e,
    offsetX: 6,
    clientX: 16,
    getCoalescedEvents: () => [
      { clientX: 14, clientY: 12 },
      { clientX: 16, clientY: 13 },
    ],
  })
  el.onpointermove({ ...e, offsetX: 8, clientX: 18 })
  assert.equal(flush(), 1)
  assert.deepEqual(chart.points, [
    [4, 3],
    [8, 2],
    [12, 3],
    [16, 3],
  ])
  assert.equal(chart.hover.mock.callCount(), 2)
})

test('pinching, cancellation and unexpected capture loss discard unfinished strokes', (t) => {
  const flush = frames(t)
  for (const interrupt of ['pinch', 'onpointercancel', 'onlostpointercapture']) {
    const { chart, el, touch } = drawingGesture(t, 'brush')
    el.onpointerdown(touch(10))
    el.onpointermove(touch(20))
    if (interrupt === 'pinch') {
      el.onpointerdown(touch(60, 2))
      el.onpointermove(touch(100, 2))
      assert.deepEqual(chart.zoom.mock.calls[0].arguments, [0.5, 40, 60])
      el.onpointerup(touch(100, 2))
    } else el[interrupt](touch(20))
    el.onpointermove(touch(30))
    el.onpointerup(touch(30))
    assert.equal(flush(), 0)
    assert.equal(chart.tool, 'brush')
    assert.deepEqual(chart.points, [])
    assert.equal(chart.preview, null)
    assert.equal(chart.cursor, null)
    el.onpointerdown(touch(50))
    el.onpointerup(touch(70))
    assert.equal(chart.add.mock.callCount(), 1)
    assert.deepEqual(chart.add.mock.calls[0].arguments[0].points, [
      [50, 80],
      [70, 80],
    ])
  }
})

test('a pinch cannot commit a tool or open the text editor on the first finger down', (t) => {
  for (const tool of ['horizontal', 'text', 'trend']) {
    const { chart, el, touch } = drawingGesture(t, tool)
    if (tool === 'trend') {
      el.onpointerdown(touch(10))
      el.onpointerup(touch(10))
    }
    el.onpointerdown(touch(20))
    el.onpointerdown(touch(80, 2))
    el.onpointerup(touch(80, 2))
    el.onpointerup(touch(20))
    assert.equal(chart.add.mock.callCount(), 0)
    assert.equal(chart.events.text.mock.callCount(), 0)
    assert.deepEqual(chart.points, [])
  }
})

test('single-point tools commit at release and normal capture loss preserves a first anchor', (t) => {
  for (const tool of ['horizontal', 'text', 'trend']) {
    const { chart, el, touch } = drawingGesture(t, tool)
    if (tool === 'trend') {
      el.onpointerdown(touch(10))
      el.onpointerup(touch(10))
      el.onlostpointercapture(touch(10))
    }
    el.onpointerdown(touch(20))
    el.onpointerup(touch(21))
    if (tool === 'text') chart.events.text.mock.calls[0].arguments[0]('note')
    assert.equal(chart.add.mock.callCount(), 1)
    const [drawing] = chart.add.mock.calls[0].arguments
    assert.equal(drawing.kind, tool)
    assert.deepEqual(
      drawing.points,
      tool === 'trend'
        ? [
            [10, 80],
            [21, 80],
          ]
        : [[21, 80]],
    )
  }
})

test('drawing writes coalesce after the frame and read back immediately', (t) => {
  const flush = frames(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const writes = []
  globalThis.localStorage = { setItem: (k, v) => writes.push([k, v]) }
  t.after(() => delete globalThis.localStorage)
  saveLater('linesSOL', [1])
  saveLater('linesSOL', [1, 2])
  assert.deepEqual(read('linesSOL', []), [1, 2])
  assert.equal(flush(), 1)
  assert.equal(writes.length, 0)
  t.mock.timers.tick(1)
  assert.deepEqual(writes, [['wyklo:linesSOL', '[1,2]']])
})

function renderedChart(bars = fixtureBars(), w = 780, h = 450) {
  function context() {
    const c = createCanvas(w, h).getContext('2d')
    c.font = '12px sans-serif'
    c.textBaseline = 'middle'
    return c
  }
  const chart = Object.assign(Object.create(Chart.prototype), {
    dpr: 1,
    c: context(),
    o: context(),
    opts: { type: 'candles', grid: true, enabled: Object.keys(studies) },
    rail: 46,
    ticks: new Map(),
    w,
    h,
    offset: 0,
    scale: 1,
    panY: 0,
    events: {},
    latest: {},
    tool: 'cross',
    pinned: null,
    points: [],
    legend: { style: { setProperty() {} }, classList: { toggle() {} } },
    dotLayer: {
      children: [
        {
          firstElementChild: {
            d: '',
            getAttribute: () => undefined,
            setAttribute(_, d) {
              this.d = d
            },
          },
        },
      ],
    },
    values: Array.from({ length: 12 }, () => ({})),
    render() {},
  })
  chart.setData('SOL', '15m', bars)
  chart.legendStudies = chart.activeStudies
  chart.keys = ['fast', 'slow', 'sma', 'vwap', 'bands', 'volume']
  chart.paint()
  return { chart, context }
}

function historyChart(t) {
  const flush = frames(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chart } = renderedChart()
  chart.o = null
  chart.paintDrawings = chart.events.tool = () => {}
  chart.events.history = (undo, redo) => {
    chart.available = [undo, redo]
  }
  t.after(() => {
    flush()
    t.mock.timers.tick(1)
  })
  return chart
}

test('private undo and redo restore clear-all in one step and discard the abandoned branch', (t) => {
  const chart = historyChart(t)
  t.mock.method(Date, 'now', () => 5000)
  // A horizontal line remembers when it was drawn.
  const a = { kind: 'horizontal', points: [[1, 40]], at: 5000, key: 'a' }
  const b = {
    kind: 'brush',
    points: [
      [1, 40],
      [2, 60],
    ],
    key: 'b',
  }
  chart.add(a)
  chart.add(b)
  chart.remove(true)
  assert.deepEqual(chart.drawings, [])
  assert.deepEqual(chart.available, [true, false])
  chart.remove()
  assert.deepEqual(chart.drawings, [a, b])
  assert.equal(chart.drawings[1].points, b.points)
  chart.remove()
  assert.deepEqual(chart.drawings, [a])
  chart.redo()
  assert.deepEqual(chart.drawings, [a, b])
  chart.redo()
  assert.deepEqual(chart.drawings, [])
  chart.remove()
  chart.remove()
  chart.add({ kind: 'horizontal', points: [[3, 45]] })
  chart.redo()
  assert.deepEqual(chart.available, [true, false])
  assert.deepEqual(
    chart.drawings.map((line) => line.kind),
    ['horizontal', 'horizontal'],
  )
  assert.equal(read('linesSOL', []), chart.drawings)
})

test('only the line that moved reports it, through undo, redo and lines at the same price', (t) => {
  const chart = historyChart(t)
  const moved = t.mock.fn()
  chart.events = { ...chart.events, moved }
  const last = () => moved.mock.calls.at(-1)?.arguments
  chart.add({ kind: 'horizontal', points: [[1, 40]] })
  chart.add({ kind: 'horizontal', points: [[1, 40]] })
  const [a, b] = chart.drawings
  assert.notEqual(a.key, b.key)
  chart.storeDrawings([a, { ...b, points: [[1, 45]] }])
  assert.deepEqual(last(), [b.key, 40, 45])
  chart.remove()
  assert.deepEqual(last(), [b.key, 45, 40])
  chart.redo()
  assert.deepEqual(last(), [b.key, 40, 45])
  // Removing a line, or bringing it back, moves nothing.
  chart.storeDrawings([chart.drawings[1]])
  chart.remove()
  assert.equal(moved.mock.callCount(), 3)
})

test('news stays new until it has been on screen, and an arrow points to it meanwhile', (t) => {
  const flush = frames(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chart } = renderedChart()
  const saved = new Map()
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  }
  chart.dotLayer.appendChild = () => ({ style: {} })
  let dialog = null
  globalThis.document = { createElement() {}, querySelector: () => dialog }
  chart.paintDrawings = () => {}
  chart.look = lookAt('SOL')
  chart.rail = 0
  t.after(() => {
    flush()
    t.mock.timers.tick(1)
    delete globalThis.localStorage
    delete globalThis.document
  })
  const { bars } = chart
  const [time, , high, low] = bars.at(-3)
  chart.drawings = [
    { kind: 'horizontal', points: [[time, (high + low) / 2]], at: (time - 1) * 1000, key: 'mine' },
  ]
  chart.confirmed = bars.at(-1)[0] * 1000 + 2000
  chart.updateDrawings()
  const [visit] = chart.lineVisits.get(chart.drawings[0])
  // Clocks from here on move only when told to.
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  const look = (offset, ms = 250) => {
    chart.offset = offset
    chart.paint()
    now += ms
    paintDots(chart)
    return {
      away: chart.dots.map((dot) => dot.away),
      unread: isUnread(lookAt('SOL'), chart.drawings[0], '15m', visit),
    }
  }
  assert.deepEqual(look(60), { away: ['right'], unread: true })
  // Behind a dialog, being on screen doesn't count.
  dialog = {}
  assert.equal(look(0).unread, true)
  dialog = null
  assert.deepEqual(look(0), { away: [undefined], unread: false })
  // Panning back again points nowhere, because it has been seen.
  assert.deepEqual(look(60).away, [])

  // The open drawing toolbar covers the left edge. What is behind it stays unread, and the arrow
  // moves clear of it.
  look(0)
  const index = bars.findIndex((_, i) => chart.x(i) > 10)
  assert.ok(chart.x(index) < 50)
  const drawing = { ...chart.drawings[0], key: 'edge' }
  const hidden = { ...visit, index, start: bars[index][0], time: bars[index][0], last: bars[index][0] }
  chart.drawings = [drawing]
  chart.replayed = new Map([[drawing, [hidden]]])
  const arrow = () => chart.dots.map(({ away, x }) => [away, x])
  chart.rail = 50
  look(0)
  assert.deepEqual(arrow(), [['left', 64]])
  assert.equal(isUnread(lookAt('SOL'), drawing, '15m', hidden), true)
  chart.rail = 0
  look(0)
  assert.deepEqual(arrow(), [[undefined, chart.x(index)]])
  assert.equal(isUnread(lookAt('SOL'), drawing, '15m', hidden), false)

  // A row in the watchlist leads to its event. What is in view already stays where it is.
  chart.events = { ...chart.events, custom: t.mock.fn(), select: t.mock.fn(), tool() {} }
  const reveal = (seen, offset) => {
    chart.replayed = new Map([[drawing, [seen]]])
    chart.offset = offset
    chart.reveal({ frame: '15m', line: { ...drawing }, visit: seen, confirmed: chart.confirmed })
    chart.paint()
  }
  reveal(hidden, 0)
  assert.equal(chart.chosenVisit, hidden)
  assert.equal(chart.offset, 0)
  assert.equal(chart.events.select.mock.callCount() > 0, true)
  // Otherwise it goes there at the same zoom.
  const { visible } = chart
  reveal(hidden, 60)
  assert.equal(chart.visible, visible)
  assert.ok(Math.abs(chart.x(hidden.index) - chart.W / 2) < chart.dx || chart.offset === 0)
  // A stretched price scale could leave it out of sight there, so prices fit themselves again.
  chart.scale = 6
  chart.panY = 1
  reveal(hidden, 60)
  assert.equal(chart.scale, 1)
  assert.equal(chart.panY, 0)
  // A gesture before its candles arrive calls it off, and so does deleting the drawing.
  for (const cancel of [() => chart.stopMotion(), () => (chart.drawings = [])]) {
    chart.reveal({ frame: '15m', line: drawing, visit: { ...hidden, time: 1e12 }, confirmed: 1 })
    chart.paint()
    assert.ok(chart.arriving)
    cancel()
    chart.paint()
    assert.equal(chart.arriving, undefined)
  }
  chart.deselect()

  // Whatever flies past in a swipe or a jump hasn't been seen, however many frames it was on screen.
  const passed = { ...drawing, key: 'passed' }
  chart.drawings = [passed]
  chart.replayed = new Map([[passed, [hidden]]])
  const unread = () => isUnread(lookAt('SOL'), passed, '15m', hidden)
  for (let offset = 0; offset < 0.5; offset += 0.01) look(offset, 16)
  assert.equal(chart.dots[0].line, passed)
  assert.equal(unread(), true)
  // It has once the chart comes to rest, even if nothing else would paint again.
  const { mock } = (chart.render = t.mock.fn())
  look(0, 100)
  assert.equal(unread(), true)
  t.mock.timers.tick(250)
  assert.equal(mock.callCount(), 1)
  now += 250
  chart.paint()
  assert.equal(unread(), false)

  // Of two, the arrow leads to the one that happened last, not the one touched last.
  const [third, second] = [bars.at(-3)[0], bars.at(-2)[0]]
  const older = { ...visit, start: third, time: third, last: bars.at(-1)[0] }
  const newer = { ...visit, start: second, time: second, last: second }
  chart.drawings = ['newer', 'older'].map((key) => ({ ...chart.drawings[0], key }))
  chart.replayed = new Map([
    [chart.drawings[0], [newer]],
    [chart.drawings[1], [older]],
  ])
  assert.deepEqual(look(60).away, ['right'])
  assert.equal(chart.dots[0].line.key, 'newer')
})

test('a candle that closes on the way there never changes where a row leads', (t) => {
  frames(t)
  const { chart } = renderedChart()
  const saved = new Map()
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  }
  chart.dotLayer.appendChild = () => ({ style: {} })
  globalThis.document = { createElement() {}, querySelector: () => null }
  chart.paintDrawings = () => {}
  chart.events = { ...chart.events, custom() {}, select() {}, tool() {} }
  chart.look = lookAt('SOL')
  chart.rail = 0
  t.after(() => {
    clearTimeout(chart.restTimer)
    delete globalThis.localStorage
    delete globalThis.document
  })
  // Price holds above 100, then the next candle closes below it.
  const { bars } = chart
  const n = bars.length
  const set = (i, high, low, close) => bars[i].splice(1, 4, close, high, low, close)
  bars.forEach((_, i) => set(i, 106, 104, 105))
  set(n - 3, 106, 99, 104)
  set(n - 2, 104, 97, 98)
  set(n - 1, 98, 96, 97)
  const drawing = { kind: 'horizontal', points: [[bars[0][0], 100]], at: 1, key: 'mine' }
  saved.set('wyklo:linesSOL', JSON.stringify([drawing]))
  const answered = (i) => bars[i][0] * 1000 + 2000
  const scene = { ...chart.scene, confirmed: answered(n - 2) }
  const { activity } = activityOf('SOL', '15m', scene)
  assert.equal(describeActivity('SOL', activity), 'Held above $100.00')

  chart.drawings = [drawing]
  chart.confirmed = answered(n - 1)
  chart.replayed = undefined
  chart.reveal(activity)
  chart.paint()
  assert.equal(chart.chosenVisit.index, n - 3)
  assert.equal(describeVisit(chart.chosenVisit), 'Held above')
  // The one being read keeps its dot, and what happened since gets its own.
  const dots = () => chart.dots.map(({ visit, chosen }) => [visit.index, describeVisit(visit), chosen])
  assert.deepEqual(dots(), [
    [n - 2, 'Closed below', false],
    [n - 3, 'Held above', true],
  ])

  // Once all of it is old, dots only show while the line is selected. Pressing one still reads it,
  // and pressing the one being read keeps it, though its visit has moved on.
  chart.look.before = Infinity
  chart.el = { style: {}, setPointerCapture() {} }
  bindControls(chart)
  const press = (index) => {
    const { x, y } = chart.dots.find(({ visit }) => visit.index === index)
    const at = { target: chart.el, offsetX: x, offsetY: y, timeStamp: 0, pointerId: 1, button: 0 }
    chart.el.onpointerdown(at)
    chart.el.onpointerup(at)
    return chart.chosenVisit.index
  }
  for (const index of [n - 3, n - 2]) assert.equal(press(index), index)
  // Selecting the line instead reads the newest.
  chart.selection = { line: drawing, anchor: null, moving: false }
  chart.paint()
  assert.deepEqual(dots(), [[n - 2, 'Closed below', true]])
})

test('looks are remembered for a person’s own chart, never for the homepage or a room', (t) => {
  const chart = historyChart(t)
  const saved = new Map()
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  }
  t.after(() => delete globalThis.localStorage)
  const looked = () => {
    chart.look = lookAt('SOL')
    chart.leave()
    return 'SOL' in read('looks', {})
  }
  chart.room = {}
  assert.equal(looked(), false)
  chart.room = null
  chart.inPage = () => {}
  assert.equal(looked(), false)
  chart.inPage = undefined
  assert.equal(looked(), true)
})

test('undo cancels a draft without touching redo, and changing market drops redo', (t) => {
  const chart = historyChart(t)
  const line = { kind: 'horizontal', points: [[1, 40]] }
  chart.drawings = [line]
  chart.remove()
  assert.deepEqual(chart.available, [false, true])
  chart.setTool('trend')
  chart.points = [[1, 20]]
  chart.hover()
  assert.deepEqual(chart.available, [true, false])
  chart.redo()
  assert.deepEqual(chart.drawings, [])
  chart.remove()
  assert.deepEqual(chart.points, [])
  assert.deepEqual(chart.available, [false, true])
  chart.redo()
  assert.deepEqual(chart.drawings, [line])
  chart.remove()
  chart.setData('ETH', '15m', fixtureBars('ETH'))
  chart.setData('SOL', '15m', fixtureBars())
  chart.redo()
  assert.deepEqual(chart.available, [false, false])
  assert.deepEqual(chart.drawings, [])
})

test('private interval switches reuse strokes and undo until another tab changes the market', async (t) => {
  const flush = frames(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const view = new EventTarget()
  const saved = new Map()
  const storage = {
    getItem: t.mock.fn((key) => saved.get(key) ?? null),
    setItem: (key, value) => saved.set(key, value),
  }
  globalThis.document = {
    defaultView: view,
    fonts: { ready: Promise.resolve() },
    getElementById: () => ({}),
  }
  globalThis.ResizeObserver = class {
    observe() {}
  }
  globalThis.localStorage = storage
  t.after(() => {
    delete globalThis.document
    delete globalThis.ResizeObserver
    delete globalThis.localStorage
  })
  const chart = new Chart({ enabled: [] }, {})
  await document.fonts.ready
  function switchTo(frame) {
    chart.setData('SOL', frame, fixtureBars('SOL', frame))
    flush()
    t.mock.timers.tick(1)
  }
  const changed = (key) => view.dispatchEvent(Object.assign(new Event('storage'), { key }))
  switchTo('15m')
  chart.add({ kind: 'horizontal', points: [[1, 40]] })
  const [line] = chart.drawings
  flush()
  t.mock.timers.tick(1)
  const reads = storage.getItem.mock.callCount()
  assert.ok(chart.selection)
  changed('wyklo:linesBTC')
  switchTo('1m')
  assert.equal(chart.selection, undefined)
  assert.equal(chart.drawings[0], line)
  chart.remove()
  switchTo('5m')
  chart.redo()
  switchTo('15m')
  assert.equal(chart.drawings[0], line)
  assert.equal(storage.getItem.mock.callCount(), reads)

  const replacement = { ...line, points: [[1, 42]] }
  saved.set('wyklo:linesSOL', JSON.stringify([replacement]))
  changed('wyklo:linesSOL')
  assert.equal(chart.drawings[0], line)
  switchTo('5m')
  assert.deepEqual(chart.drawings, [replacement])
  chart.remove()
  switchTo('15m')
  assert.ok(chart.canRedo)
  saved.clear()
  changed(null)
  switchTo('1m')
  assert.deepEqual(chart.drawings, [])
  assert.equal(chart.canRedo, false)
})

test('same-market room transitions isolate history and reflect only the current author’s strokes', (t) => {
  const chart = historyChart(t)
  const line = { kind: 'horizontal', points: [[1, 40]] }
  chart.add(line)
  chart.remove()
  const edit = t.mock.fn()
  chart.setRoom({ me: 'host', owner: true, allowed: true, edit })
  chart.drawings = [{ ...line, id: 'guest' }]
  chart.updateDrawings()
  assert.deepEqual(chart.available, [false, false])
  chart.remove()
  chart.drawings = [...chart.drawings, { ...line, id: 'host' }]
  chart.updateDrawings()
  assert.deepEqual(chart.available, [true, false])
  chart.redo()
  chart.remove()
  assert.deepEqual(
    edit.mock.calls.map((call) => call.arguments),
    [['undo']],
  )
  chart.setRoom(null)
  chart.updateDrawings()
  chart.redo()
  assert.deepEqual(chart.available, [false, false])
  assert.deepEqual(chart.drawings, [])
})

test('new bars preserve a panned viewport through rollovers, history refreshes and a return to latest', () => {
  const bars = fixtureBars()
  const next = bars.pop()
  const { chart } = renderedChart(bars)
  Object.assign(chart, { count: 33, offset: 10.25, scale: 1.4, panY: 0.1 })
  chart.paint()
  const anchor = chart.timeAt(220)
  chart.glide = { offset: 8 }
  bars.push(next)
  chart.setData('SOL', '15m', bars)
  chart.paint()
  assert.equal(chart.timeAt(220), anchor)
  assert.equal(chart.glide.offset, 9)
  const refreshed = bars.slice(1)
  refreshed.push([next[0] + 1800, ...next.slice(1)])
  chart.setData('SOL', '15m', refreshed)
  chart.paint()
  assert.equal(chart.timeAt(220), anchor)
  assert.equal(chart.latest.hidden, false)
  chart.goLatest()
  chart.paint()
  assert.equal(chart.glide, null)
  assert.equal(chart.latest.hidden, true)
  assert.deepEqual([chart.offset, chart.count, chart.scale, chart.panY], [0, 33, 1.4, 0.1])
  chart.setData('SOL', '15m', bars)
  assert.equal(chart.offset, 0)
  chart.latest.hidden = false
  chart.legend.replaceChildren = () => {}
  chart.setData('ETH', '15m', [])
  chart.paint()
  assert.equal(chart.latest.hidden, true)
})

// Align the end of each interval's history, like a switch on a live feed.
function switchFrame(chart, frame, step) {
  const bars = fixtureBars()
  const last = bars.at(-1)[0]
  chart.changeInterval()
  chart.setTool('cross')
  chart.setData(
    'SOL',
    frame,
    step ? bars.map((bar, i) => [last - (bars.length - 1 - i) * step, ...bar.slice(1)]) : [],
  )
  // The canvas fixture reuses its prebuilt legend nodes across empty states.
  chart.legendStudies = chart.activeStudies
  chart.paint()
}

test('intervals preserve historical time and zoom while the latest view keeps following', () => {
  const { chart } = renderedChart()
  Object.assign(chart, { tool: 'cross', count: 36, offset: 64.25, scale: 1.4, panY: 0.12 })
  chart.paint()
  const time = chart.timeAt(chart.W / 2)
  switchFrame(chart, '5m', 300)
  assert.ok(Math.abs(chart.tx(time) - chart.W / 2) < 0.01)
  assert.deepEqual([chart.count, chart.scale, chart.panY], [36, 1.4, 0.12])
  switchFrame(chart, '15m', 900)
  assert.ok(Math.abs(chart.offset - 64.25) < 0.01)
  chart.goLatest()
  chart.paint()
  switchFrame(chart, '1h', 3600)
  assert.equal(chart.offset, 0)
  assert.equal(chart.latest.hidden, true)
  assert.equal(chart.count, 36)
})

test('a pin survives slow switching and a coarser round trip at the same price', () => {
  const { chart } = renderedChart()
  chart.tool = 'cross'
  chart.offset = 111
  chart.paint()
  chart.pin([420, 95])
  const [time, value] = chart.pinned
  const x = chart.tx(time)
  chart.legend.replaceChildren = () => {}
  switchFrame(chart, '5m')
  assert.equal(chart.backdrop, '15m')
  assert.equal(chart.pinned, null)
  assert.equal(chart.bars.length, 0)
  switchFrame(chart, '1h', 3600)
  assert.equal(chart.backdrop, undefined)
  assert.equal(chart.pinned[1], value)
  assert.ok(chart.pinned[0] <= time && chart.pinned[0] + 3600 > time)
  assert.ok(Math.abs(chart.tx(chart.pinned[0]) - x) < 0.01)
  switchFrame(chart, '15m', 900)
  assert.deepEqual(chart.pinned, [time, value])
  assert.ok(Math.abs(chart.tx(time) - x) < 0.01)
})

test('a new hourly candle does not replace a more precise timestamp on the return trip', () => {
  const { chart } = renderedChart()
  chart.tool = 'cross'
  chart.offset = 131
  chart.count = 36
  chart.paint()
  const pin = [chart.bars.at(-150)[0], 60]
  chart.pinPrice(...pin)
  switchFrame(chart, '1h', 3600)
  assert.notEqual(chart.pinned[0], pin[0])
  assert.ok(chart.offset > 0)
  const last = chart.bars.at(-1)
  chart.setData('SOL', '1h', [...chart.bars.slice(1), [last[0] + 3600, ...last.slice(1)]])
  chart.paint()
  switchFrame(chart, '15m', 900)
  assert.deepEqual(chart.pinned, pin)
})

test('100 market round trips restore the exact candle, price, zoom and pan on each chart', () => {
  const { chart } = renderedChart()
  const sol = chart.bars
  const eth = fixtureBars('ETH')
  function visit(symbol, bars) {
    chart.changeMarket(symbol)
    chart.setData(symbol, '15m', bars)
    assert.equal(chart.pinned, null)
    chart.paint()
  }
  Object.assign(chart, { count: 42, offset: 83.25, scale: 1.4, panY: 0.12 })
  chart.paint()
  chart.pin([281, 103])
  const pin = chart.pinned
  const x = chart.tx(pin[0])
  visit('ETH', eth)
  assert.deepEqual([chart.offset, chart.scale, chart.panY, chart.pinned], [0, 1, 0, null])
  Object.assign(chart, { count: 60, offset: 28.75 })
  chart.paint()
  const center = chart.timeAt(chart.W / 2)
  const next = sol.at(-1)
  sol.shift()
  sol.push([next[0] + 900, ...next.slice(1)])
  for (let i = 0; i < 100; i++) {
    visit('SOL', sol)
    assert.deepEqual(chart.pinned, pin)
    assert.ok(Math.abs(chart.tx(pin[0]) - x) < 0.01)
    assert.deepEqual([chart.count, chart.scale, chart.panY], [42, 1.4, 0.12])
    visit('ETH', eth)
    assert.equal(chart.pinned, null)
    assert.equal(chart.count, 60)
    assert.ok(Math.abs(chart.timeAt(chart.W / 2) - center) < 0.001)
  }
})

test('watchlist returns to each market’s own interval, except inside a shared chart', () => {
  const { chart } = renderedChart()
  const sol = chart.bars
  Object.assign(chart, { count: 36, offset: 48 })
  chart.paint()
  chart.pin([320, 105])
  const pin = chart.pinned
  assert.equal(chart.marketFrame('ETH'), '15m')
  chart.changeMarket('ETH')
  chart.setData('ETH', '15m', fixtureBars('ETH'))
  chart.paint()
  chart.changeInterval()
  chart.setData('ETH', '1h', fixtureBars('ETH', '1h'))
  chart.paint()
  assert.equal(chart.marketFrame('SOL'), '15m')
  assert.equal(chart.marketFrame('ETH'), '1h')
  assert.equal(chart.marketFrame('BTC'), '1h')
  chart.changeMarket('SOL')
  chart.setData('SOL', chart.marketFrame('SOL'), sol)
  chart.paint()
  assert.equal(chart.count, 36)
  assert.deepEqual(chart.pinned, pin)
  assert.equal(chart.marketFrame('ETH'), '1h')
  chart.setRoom({ redraw() {} })
  assert.equal(chart.marketFrame('ETH'), '15m')
  chart.setRoom(null)
  assert.equal(chart.marketFrame('ETH'), '1h')
})

test('switches before paint preserve the last real view and dropped history never pins a different bar', () => {
  const { chart } = renderedChart()
  const sol = chart.bars
  chart.offset = 100
  chart.paint()
  chart.pin([232, 120])
  const pin = chart.pinned
  chart.changeMarket('ETH')
  chart.setData('ETH', '15m', [])
  chart.changeMarket('SOL')
  chart.setData('SOL', '15m', sol)
  chart.changeMarket('ETH')
  chart.setData('ETH', '15m', fixtureBars('ETH'))
  chart.paint()
  chart.changeMarket('SOL')
  chart.setData('SOL', '15m', sol)
  chart.paint()
  assert.deepEqual(chart.pinned, pin)
  chart.changeMarket('ETH')
  chart.setData('ETH', '15m', fixtureBars('ETH'))
  chart.paint()
  chart.changeMarket('SOL')
  chart.setData('SOL', '15m', sol.slice(-90))
  chart.paint()
  assert.equal(chart.pinned, null)
  chart.goLatest()
  chart.paint()
  assert.equal(chart.offset, 0)
})

test('leaving while an interval loads preserves a private pin without detaching from latest', () => {
  const { chart } = renderedChart()
  const sol = chart.bars
  chart.pin([chart.x(chart.first + 3), 95])
  const pin = chart.pinned
  assert.ok(pin)
  chart.changeInterval()
  chart.setData('SOL', '5m', [])
  chart.changeMarket('ETH')
  chart.setData('ETH', '15m', fixtureBars('ETH'))
  chart.paint()
  chart.changeMarket('SOL')
  assert.ok(chart.restoringTime)
  chart.setData('SOL', '15m', sol)
  chart.paint()
  assert.deepEqual(chart.pinned, pin)
  assert.equal(chart.offset, 0)
  assert.equal(chart.latest.hidden, true)
  assert.equal(chart.restoringTime, undefined)
})

test('a pending pin cannot open the price bar over a drawing tool', (t) => {
  const { chart } = renderedChart()
  chart.events.tool = () => {}
  chart.pin([232, 120])
  chart.changeInterval()
  chart.setTool('trend')
  chart.events.level = t.mock.fn()
  chart.paint()
  assert.equal(chart.pinned, null)
  assert.equal(chart.events.level.mock.callCount(), 0)
})

test('joining a room during projection cancels a pending private pin', () => {
  const { chart } = renderedChart()
  chart.pin([232, 120])
  chart.changeInterval()
  assert.ok(chart.restoringTime)
  chart.setRoom({ redraw() {} })
  assert.equal(chart.restoringTime, undefined)
  chart.paint()
  assert.equal(chart.pinned, null)
})

test('a cached market cannot take input against the prior market’s axes', () => {
  const { chart } = renderedChart()
  const el = { setPointerCapture() {} }
  Object.assign(chart, { el, tool: 'cross', pinned: null })
  bindControls(chart)
  chart.reset()
  chart.setData('ETH', '15m', fixtureBars('ETH', '15m'))
  const click = { target: el, offsetX: 240, offsetY: 100, pointerType: 'mouse', pointerId: 1 }
  el.onpointerdown(click)
  el.onpointerup(click)
  el.onkeydown({ target: el, key: 'Enter' })
  assert.equal(chart.pinned, null)
  chart.paint()
  el.onpointerdown(click)
  el.onpointerup(click)
  assert.equal(chart.pinned[1], chart.value(100))
})

test('unavailable history shows the nearest edge, with no false pin or carryover to another market', () => {
  const { chart } = renderedChart()
  const notices = []
  chart.events.unavailable = (f) => notices.push(f)
  chart.tool = 'cross'
  chart.offset = 120
  chart.paint()
  chart.pin([280, 130])
  const pin = chart.pinned
  switchFrame(chart, '1m', 60)
  assert.deepEqual(notices, ['1m'])
  assert.equal(chart.first, 0)
  assert.equal(chart.pinned, null)
  switchFrame(chart, '15m', 900)
  assert.deepEqual(chart.pinned, pin)
  chart.reset()
  chart.setData('ETH', '1h', fixtureBars('ETH', '1h'))
  chart.paint()
  assert.equal(chart.pinned, null)
  assert.equal(chart.offset, 0)
  assert.equal(chart.backdrop, undefined)
})

test('manual scale tracks the pointer one-for-one with volume and studies visible', () => {
  const { chart } = renderedChart()
  const el = { setPointerCapture() {} }
  Object.assign(chart, { el, scale: 1.5, offset: 10, tool: 'cross' })
  bindControls(chart)
  const press = { target: el, pointerId: 1, pointerType: 'mouse', offsetX: 180, offsetY: 120 }
  for (const log of [false, true]) {
    chart.opts.log = log
    chart.paint()
    const price = chart.value(120)
    el.onpointerdown(press)
    el.onpointermove({ ...press, offsetY: 220 })
    chart.paint()
    assert.ok(Math.abs(chart.y(price) - 220) < 1e-8)
    el.onpointerup(press)
  }
})

test('partial crosshair clears match a fresh overlay at edges and indicator panels', () => {
  const { chart, context } = renderedChart()
  const { w, h } = chart
  const overlay = chart.o
  chart.tool = 'trend'
  chart.snap = true
  const wick = [chart.x(chart.last), chart.y(chart.bars[chart.last][2])]
  for (const cursor of [[4, 1], [350, 77.2], wick, [660, 202], [370, 350], [700, 401], null]) {
    chart.cursor = cursor
    chart.hover()
    chart.o = context()
    chart.cross = null
    chart.overlayDirty = false
    chart.hover()
    assert.ok(
      Buffer.from(overlay.getImageData(0, 0, w, h).data).equals(
        Buffer.from(chart.o.getImageData(0, 0, w, h).data),
      ),
    )
    chart.o = overlay
  }
})

test('narrow and wide price digits keep every candle stationary on the phone chart', (t) => {
  const { chart } = renderedChart(undefined, 390)
  const bars = fixtureBars('BTC')
  // Simulate proportional figures even on machines with a tabular default font.
  const measure = t.mock.method(chart.c, 'measureText', (s) => ({
    width: s.length * 8 - (s.split('1').length - 1) * 4,
  }))
  function update(mark) {
    bars.at(-1)[4] = mark
    chart.setData('BTC', '15m', bars)
    chart.paint()
    return chart.x(chart.last)
  }
  const first = update(61111.11)
  assert.ok(chart.axis >= chart.lastPrice.length * 8)
  assert.equal(update(68888.88), first)
  assert.equal(update(61001.01), first)
  assert.equal(measure.mock.callCount(), 1)
  chart.setData('SOL', '15m', fixtureBars())
  chart.paint()
  assert.ok(chart.x(chart.last) > first)
})

const rgba = (hex) => [...Buffer.from(hex.slice(1), 'hex'), 255]

test('crossing the live price fades its badge before contact without shifting either line', (t) => {
  for (const w of [390, 780]) {
    const { chart } = renderedChart(undefined, w)
    const last = chart.bars.at(-1)[4]
    chart.tool = 'cross'
    chart.panY = (110 - chart.y(last)) / chart.priceHeight
    chart.paint()
    const paint = t.mock.method(chart, 'paint')
    const pixels = (c) => Buffer.from(c.getImageData(0, 0, w, chart.h).data)
    const base = pixels(chart.c)
    const axis = (y) => Array.from(chart.o.getImageData(chart.W + 2, y, 1, 1).data)
    for (const delta of [36, 28, 20, 8, 0, -8, -20, -28, -36]) {
      const y = 110 + delta
      chart.cursor = [120, y]
      chart.hover()
      assert.equal(chart.cross[1], y)
      assert.deepEqual(axis(y), rgba(palette.raise))
      if (Math.abs(delta) === 36) assert.equal(axis(110)[3], 0)
      if (Math.abs(delta) === 28) assert.ok(Math.abs(axis(110)[3] - 128) <= 1)
      if (Math.abs(delta) === 20) assert.deepEqual(axis(110), rgba(palette.bg))
    }
    chart.cursor = null
    chart.hover()
    assert.equal(paint.mock.callCount(), 0)
    assert.ok(base.equals(pixels(chart.c)))
    assert.ok(!pixels(chart.o).some(Boolean))
  }
})

test('pinned prices mask the clamped badge at either edge and uncover it cleanly', () => {
  const { chart } = renderedChart(undefined, 320)
  const last = chart.bars.at(-1)[4]
  chart.opts.log = true
  chart.paint()
  const pixel = (y) => Array.from(chart.o.getImageData(chart.W + 2, y, 1, 1).data)
  for (const top of [true, false]) {
    const edge = top ? 1 : chart.bottom - 1
    const badge = top ? 12 : chart.bottom - 12
    const y = badge + (top ? 17 : -17)
    chart.panY += (edge - chart.y(last)) / chart.priceHeight
    chart.paint()
    chart.pin([125, y])
    chart.hover()
    assert.equal(chart.pinned[1], chart.value(y))
    assert.deepEqual(pixel(y), rgba(palette.ink))
    assert.deepEqual(pixel(badge), rgba(palette.bg))
    chart.unpin()
    assert.equal(pixel(badge)[3], 0)
    assert.equal(pixel(y)[3], 0)
  }
})

test('empty space below zero never shows a negative price', (t) => {
  const { chart } = renderedChart()
  const axis = t.mock.method(chart.c, 'fillText')
  const cursor = t.mock.method(chart.o, 'fillText')
  chart.scale = 0.02
  chart.paint()
  chart.cursor = [100, chart.bottom - 20]
  assert.ok(chart.value(chart.bottom - 20) < 0)
  chart.hover()
  const text = [axis, cursor].flatMap((m) => m.mock.calls.map(({ arguments: [value] }) => value))
  assert.ok(text.some((value) => value.startsWith('$')))
  assert.ok(!text.some((value) => value.startsWith('-$')))
})

test('the cursor clears whole tick labels even when the live price is off screen', (t) => {
  const { chart } = renderedChart()
  const text = t.mock.method(chart.c, 'fillText')
  chart.panY = 2
  chart.paint()
  assert.ok(chart.y(chart.bars.at(-1)[4]) > chart.bottom)
  const tick = text.mock.calls.find(({ arguments: [, x, y] }) => x === chart.w - 9 && y > 40)
  const y = tick.arguments[2]
  chart.cursor = [100, y - 15]
  chart.hover()
  const alpha = () => chart.o.getImageData(chart.w - 15, y + 4, 1, 1).data[3]
  assert.equal(alpha(), 255)
  chart.cursor = [100, y - 36]
  chart.hover()
  assert.equal(alpha(), 0)
})

function priceChart(t, tool) {
  const fixture = drawingGesture(t, tool)
  Object.assign(fixture.chart, {
    snap: true,
    opts: { type: 'candles' },
    bars: [
      [1000, 60, 100, 20, 80, 999],
      [1900, 75, 95, 10, 40, 999],
    ],
    W: 130,
    bottom: 240,
    start: 0,
    dx: 40,
    first: 0,
    last: 1,
    x: (i) => 20 + i * 40,
    y: (v) => 240 - 2 * v,
    value: (y) => (240 - y) / 2,
    timeAt: (x) => 1000 + (900 * (x - 20)) / 40,
  })
  return fixture
}

test('magnet targets the visible body and wick prices, on linear and logarithmic scales', (t) => {
  const { chart } = priceChart(t, 'trend')
  for (const y of [chart.y, (v) => 240 - 50 * Math.log(v)]) {
    chart.y = y
    for (const [i, label] of ['Open', 'High', 'Low', 'Close'].entries()) {
      const v = chart.bars[0][i + 1]
      const hit = snapTarget(chart, [22, y(v) + 1])
      assert.equal(hit.level, label)
      assert.deepEqual(hit.point, [1000, v])
    }
  }
})

test('magnet ranks visible body edges against wicks by distance in both axes', (t) => {
  const { chart } = priceChart(t, 'trend')
  chart.bars[0] = [1000, 99, 100, 20, 21, 999]
  for (const [price, wick, body] of [
    [100, 'High', 'Open'],
    [20, 'Low', 'Close'],
  ]) {
    assert.equal(snapTarget(chart, [20, chart.y(price)]).level, wick)
    assert.equal(snapTarget(chart, [31, chart.y(price)]).level, body)
    chart.touching = true
    assert.equal(snapTarget(chart, [2, chart.y(price)]).level, body)
    chart.touching = false
  }
})

test('snap respects hit area, visible prices and free placement', (t) => {
  const { chart } = priceChart(t, 'horizontal')
  assert.equal(snapTarget(chart, [20, 30]), null)
  chart.touching = true
  assert.equal(snapTarget(chart, [20, 30]).level, 'High')
  for (const p of [
    [20, 5],
    [97, 50],
    [132, 40],
    [-1, 120],
    [20, 240],
  ])
    assert.equal(snapTarget(chart, p), null)
  for (const type of ['area', 'line']) {
    chart.opts.type = type
    assert.equal(snapTarget(chart, [20, 40]), null)
    assert.equal(snapTarget(chart, [20, 80]).level, 'Close')
  }
  for (const tool of ['brush', 'text', 'cross'])
    assert.equal(snapTarget({ ...chart, tool }, [20, 80]), null)
  assert.equal(snapTarget({ ...chart, snap: false }, [20, 80]), null)
  assert.equal(snapTarget({ ...chart, bypass: true }, [20, 80]), null)
})

test('preview, room cursor, and release agree for touch, mouse, and two-tap tools', (t) => {
  const flush = frames(t)
  for (const tool of ['trend', 'rect', 'fib', 'ruler', 'horizontal']) {
    for (const pointerType of ['mouse', 'touch']) {
      const { chart, el, touch } = priceChart(t, tool)
      const start = { ...touch(21), pointerType, offsetY: 41 }
      const end = { ...touch(62), pointerType, offsetY: 161 }
      const o = createCanvas(250, 280).getContext('2d')
      Object.assign(chart, {
        o,
        w: 250,
        h: 280,
        H: 240,
        sym: 'SOL',
        ind: {},
        legendKey: 0,
        tx: (time) => 20 + ((time - 1000) / 900) * 40,
        dpr: 1,
        hair: 1,
        align: Chart.prototype.align,
        hairAt: Chart.prototype.hairAt,
        across: Chart.prototype.across,
        upright: Chart.prototype.upright,
        hover: Chart.prototype.hover,
        draw: Chart.prototype.draw,
        legend: { classList: { toggle() {} }, style: { setProperty() {} } },
        values: Array.from({ length: 5 }, () => ({})),
        readouts: [],
        keys: [],
        room: { move() {} },
      })
      el.onpointerdown(start)
      assert.deepEqual(chart.points[0], [1000, 100])
      if (pointerType === 'touch' && tool !== 'horizontal') {
        el.onpointerup(start)
        el.onpointerdown(end)
      } else {
        el.onpointermove(end)
        flush()
      }
      const expected =
        tool === 'horizontal'
          ? [[1900, 40]]
          : [
              [1000, 100],
              [1900, 40],
            ]
      assert.deepEqual(chart.preview, [1900, 40])
      const remote = position(chart)
      assert.deepEqual(remote.p, chart.preview)
      assert.deepEqual(remote.line.points, expected)
      el.onpointerup(end)
      assert.deepEqual(chart.add.mock.calls[0].arguments[0].points, expected)
    }
  }
})

test('Alt bypasses the magnet and a second tap on the same anchor never saves an empty line', (t) => {
  const { chart, el, touch } = priceChart(t, 'trend')
  const tap = { ...touch(22), offsetY: 42 }
  for (let i = 0; i < 2; i++) {
    el.onpointerdown(tap)
    el.onpointerup(tap)
  }
  assert.equal(chart.add.mock.callCount(), 0)
  const free = { ...tap, altKey: true }
  el.onpointerdown(free)
  el.onpointerup(free)
  assert.deepEqual(chart.add.mock.calls[0].arguments[0].points, [
    [1000, 100],
    [1045, 99],
  ])
})

function editableChart(t, pointerType = 'mouse') {
  const flush = frames(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { chart, context } = renderedChart()
  chart.ink = context()
  chart.tool = 'cross'
  chart.snap = true
  chart.el = { setPointerCapture() {} }
  chart.events.tool = () => {}
  chart.events.level = t.mock.fn()
  const at = (x, y) => [chart.timeAt(x), chart.value(y)]
  chart.drawings = [
    { kind: 'trend', points: [at(70, 70), at(240, 155)] },
    { kind: 'rect', points: [at(350, 135), at(560, 185)] },
  ]
  chart.paintDrawings()
  chart.el.style = {}
  bindControls(chart)
  const pointer = (offsetX, offsetY, extra = {}) => ({
    target: chart.el,
    offsetX,
    offsetY,
    pointerId: 1,
    pointerType,
    timeStamp: 10,
    ...extra,
  })
  t.after(() => {
    flush()
    t.mock.timers.tick(1)
  })
  return { chart, el: chart.el, flush, pointer, at }
}

test('wheel boundaries clear pins and handles without repainting an unchanged chart', (t) => {
  const { chart, el, flush, pointer } = editableChart(t)
  chart.render = Chart.prototype.render
  chart.events.custom = () => {}
  const wheel = (deltaX, deltaY = 0, x = 200) =>
    el.onwheel(pointer(x, 80, { deltaX, deltaY, preventDefault() {} }))
  const overlay = () => chart.o.getImageData(0, 0, chart.w, chart.h).data.some(Boolean)

  chart.pin([200, 80])
  chart.hover()
  assert.ok(overlay())
  wheel(90)
  assert.equal(chart.pinned, null)
  assert.equal(overlay(), false)
  chart.selection = { line: chart.drawings[0], anchor: null, moving: false }
  chart.hover()
  assert.ok(overlay())
  for (let i = 0; i < 18; i++) wheel(90)
  assert.equal(chart.selection, undefined)
  assert.equal(overlay(), false)
  assert.equal(flush(), 0)

  wheel(-chart.dx)
  wheel(-chart.dx)
  assert.equal(flush(), 1)
  assert.equal(chart.offset, 2)
  wheel(0, 250)
  wheel(-1e6)
  assert.equal(chart.offset, chart.bars.length - chart.count)
  assert.equal(flush(), 1)
  wheel(-30)
  assert.equal(flush(), 0)
  wheel(30)
  assert.equal(flush(), 1)

  for (const delta of [-4000, 4000]) {
    wheel(0, delta, chart.W + 10)
    assert.equal(flush(), 1)
    assert.equal(chart.scale, delta < 0 ? 6 : 0.3)
    wheel(0, delta, chart.W + 10)
    assert.equal(flush(), 0)
  }
  for (const count of [chart.bars.length, 12]) {
    chart.count = count
    chart.offset = count === 12 ? 2.3 : 0
    chart.paint()
    wheel(0, count === 12 ? -90 : 90)
    assert.equal(flush(), 0)
  }
  chart.zoom(0.5, 180, 220)
  assert.equal(chart.count, 12)
  assert.ok(chart.offset > 2.3)
  assert.equal(flush(), 1)
})

test('a selected trend line or box shows where it is still watched, straight on from its end', (t) => {
  const { chart } = editableChart(t)
  const trail = chart.dotLayer.children[0].firstElementChild
  chart.updateDrawings()
  const numbers = (line) => {
    chart.selection = { line, anchor: null, moving: false }
    trail.d = ''
    chart.selected()
    return trail.d.match(/-?[\d.]+/g)?.map(Number) ?? []
  }
  const [trend, box] = chart.drawings
  const [x, y, right, end] = numbers(trend)
  assert.ok(Math.hypot(x - 240, y - 155) < 0.5)
  assert.equal(right, chart.W)
  assert.ok(Math.abs((end - y) / (right - x) - (155 - 70) / (240 - 70)) < 0.01)
  assert.equal(numbers(box).length, 6)
  chart.selection.moving = true
  trail.d = 'old'
  chart.selected()
  assert.equal(trail.d, '')
})

test('one drag moves only the grabbed endpoint, snaps to a wick and undoes in one step', (t) => {
  const { chart, el, flush, pointer } = editableChart(t, 'touch')
  const before = chart.drawings
  const index = chart.first + 35
  const [time, , high] = chart.bars[index]
  const destination = pointer(chart.x(index), chart.y(high) - 1)
  el.onpointerdown(pointer(69, 72))
  el.onpointermove(pointer(140, 125))
  el.onpointermove(destination)
  flush()
  assert.equal(chart.drawings, before)
  assert.equal(chart.painted.omit, before[0])
  assert.deepEqual(chart.snapped.point, [time, high])
  assert.equal(chart.offset, 0)
  el.onpointerup(destination)
  flush()
  assert.equal(chart.painted.omit, undefined)
  assert.equal(chart.cursor, null)
  assert.deepEqual(chart.drawings[0].points, [[time, high], before[0].points[1]])
  assert.equal(chart.drawings[1], before[1])
  assert.equal(chart.events.level.mock.callCount(), 0)
  const changed = chart.drawings
  chart.remove()
  assert.equal(chart.drawings, before)
  assert.equal(chart.selection, undefined)
  chart.redo()
  assert.equal(chart.drawings, changed)
})

test('a tap selects without rewriting, Alt moves a mixed corner freely, and a bare pan still works', (t) => {
  const { chart, el, pointer, at } = editableChart(t)
  const before = chart.drawings
  el.onpointerdown(pointer(155, 112))
  el.onpointerup(pointer(155, 112))
  assert.equal(chart.selection.line, before[0])
  assert.equal(chart.selection.anchor, null)
  el.onpointerdown(pointer(352, 187))
  el.onpointerup(pointer(353, 188))
  assert.equal(chart.drawings, before)
  assert.equal(chart.past.length, 0)
  const index = chart.first + 16
  const x = chart.x(index) + 1
  const y = chart.y(chart.bars[index][2]) - 1
  el.onpointerdown(pointer(350, 185))
  el.onpointerup(pointer(x, y, { altKey: true }))
  const [time, value] = at(x, y)
  assert.deepEqual(chart.drawings[1].points, [
    [time, before[1].points[0][1]],
    [before[1].points[1][0], value],
  ])
  assert.equal(chart.past.length, 1)
  el.onpointerdown(pointer(260, 50))
  el.onpointermove(pointer(290, 50))
  el.onpointerup(pointer(290, 50))
  assert.equal(chart.selection, undefined)
  assert.ok(chart.offset > 0)
})

test('pinch, capture loss, escape, pointer cancellation and out-of-plot releases leave no edit residue', (t) => {
  const { chart, el, flush, pointer } = editableChart(t, 'touch')
  const before = chart.drawings
  const pixels = () => Buffer.from(chart.ink.getImageData(0, 0, chart.w, chart.h).data)
  const original = pixels()
  for (const action of ['pinch', 'onlostpointercapture', 'onpointercancel', 'escape', 'outside']) {
    el.onpointerdown(pointer(70, 70))
    el.onpointermove(pointer(160, 150))
    flush()
    assert.ok(chart.selection.moving)
    if (action === 'pinch') {
      const second = pointer(210, 150, { pointerId: 2 })
      el.onpointerdown(second)
      el.onpointerup(second)
    } else if (action === 'escape') chart.setTool('cross')
    else if (action !== 'outside') el[action](pointer(160, 150))
    el.onpointerup(pointer(action === 'outside' ? -5 : 160, 150))
    flush()
    assert.equal(chart.selection, undefined)
    assert.equal(chart.drawings, before)
    assert.equal(chart.past.length, 0)
    assert.ok(pixels().equals(original))
  }
})

test('room redraws preserve a drag across unrelated changes and cancel it on conflicting revisions', (t) => {
  const { chart, el, pointer, flush } = editableChart(t)
  const original = { ...chart.drawings[0], uid: 'a', id: 'me', rev: 1 }
  const other = { ...chart.drawings[1], uid: 'b', id: 'other' }
  const room = { me: 'me', allowed: true, move() {}, edit: t.mock.fn() }
  chart.setRoom(room)
  chart.drawings = [original, other]
  chart.updateDrawings()
  el.onpointerdown(pointer(70, 70))
  el.onpointermove(pointer(180, 190))
  chart.drawings = [other, structuredClone(original)]
  chart.updateDrawings()
  flush()
  assert.equal(chart.selection.moving, true)
  const competing = {
    ...original,
    rev: 2,
    points: [original.points[0], [chart.timeAt(310), chart.value(165)]],
  }
  chart.drawings = [other, competing]
  chart.updateDrawings()
  el.onpointerup(pointer(180, 190))
  flush()
  assert.equal(chart.selection, undefined)
  assert.equal(room.edit.mock.callCount(), 0)
  el.onpointerdown(pointer(70, 70))
  el.onpointerup(pointer(190, 130))
  assert.equal(room.edit.mock.callCount(), 1)
  const [op, line] = room.edit.mock.calls[0].arguments
  assert.deepEqual([op, line.uid, line.rev], ['replace', 'a', 2])
  assert.equal(line.points[1], competing.points[1])
})

test('an optimistic move and its competing server result repaint even with equal IDs and revisions', (t) => {
  const { chart, at } = editableChart(t)
  const line = { kind: 'horizontal', uid: 'same', id: 'host', rev: 1, points: [at(340, 80)] }
  const pixel = (y) => chart.ink.getImageData(330, y, 1, 1).data[3]
  chart.drawings = [line]
  chart.paintDrawings()
  assert.ok(pixel(80))
  chart.drawings = [{ ...line, points: [at(340, 145)] }]
  chart.paintDrawings()
  assert.equal(pixel(80), 0)
  assert.ok(pixel(145))
})

test('a stationary touch pins the candle and exact price locally, then a tap clears the overlay', (t) => {
  const { chart, el, pointer } = editableChart(t, 'touch')
  const start = pointer(260, 87.5)
  const moves = []
  chart.room = { move: () => moves.push(position(chart)) }
  const time = chart.bars[Math.floor(chart.start + start.offsetX / chart.dx)][0]
  const value = chart.value(start.offsetY)
  el.onpointerdown(start)
  el.onpointerup({ ...start, timeStamp: 185 })
  el.onlostpointercapture(start)
  el.onpointerleave()
  assert.deepEqual(chart.pinned, [time, value])
  assert.equal(chart.events.level.mock.calls[0].arguments[0], value)
  assert.equal(chart.cursor, null)
  assert.equal(position(chart), null)
  assert.ok(chart.cross)
  assert.equal(moves.length, 2)
  assert.equal(moves[1], null)
  chart.hover()
  assert.equal(moves.length, 2)
  el.onpointerdown(pointer(235, 85))
  el.onpointerup(pointer(235, 85, { timeStamp: 184 }))
  assert.equal(chart.pinned, null)
  assert.equal(chart.cross, null)
  assert.deepEqual(
    chart.events.level.mock.calls.map((c) => c.arguments),
    [[value], []],
  )
  assert.ok(!chart.o.getImageData(0, 0, chart.w, chart.h).data.some(Boolean))
})

test('held inspection coalesces a pointer storm, uses the release sample, and follows live projections', (t) => {
  const { chart, el, pointer, flush } = editableChart(t, 'touch')
  const bars = fixtureBars('BONK')
  chart.ink = null
  chart.drawings = []
  chart.setData('BONK', '15m', bars)
  chart.opts.log = true
  chart.paint()
  const paint = t.mock.method(chart, 'paint')
  const hover = t.mock.method(chart, 'hover')
  const start = pointer(80, 95)
  el.onpointerdown(start)
  el.onpointermove(pointer(82, 96, { timeStamp: 40 }))
  for (let i = 0; i < 10000; i++)
    el.onpointermove(pointer(80 + (i % 200), 95 + (i % 20), { timeStamp: 200 + i }))
  assert.equal(flush(), 1)
  assert.equal(hover.mock.callCount(), 2)
  assert.equal(paint.mock.callCount(), 0)
  assert.equal(chart.offset, 0)
  const end = pointer(302, 117.75, { timeStamp: 10200 })
  const bar = bars[Math.floor(chart.start + end.offsetX / chart.dx)]
  const value = chart.value(end.offsetY)
  el.onpointermove(pointer(300, 114, { timeStamp: 10199.5 }))
  el.onpointerup(end)
  assert.equal(flush(), 0)
  assert.deepEqual(chart.pinned, [bar[0], value])
  assert.equal(chart.events.level.mock.callCount(), 1)
  const before = chart.cross
  const next = bars.at(-1).slice()
  next[0] += 900
  next[2] *= 1.04
  chart.setData('BONK', '15m', [...bars.slice(1), next])
  chart.paint()
  assert.deepEqual(chart.pinned, [bar[0], value])
  assert.ok(chart.cross[0] < before[0])
  assert.ok(Math.abs(chart.cross[0] - chart.tx(bar[0])) <= 0.5)
  assert.ok(Math.abs(chart.cross[1] - chart.y(value)) <= 0.5)
  assert.equal(chart.events.level.mock.callCount(), 1)
  chart.setData('SOL', '15m', fixtureBars())
  assert.equal(chart.pinned, null)
  assert.deepEqual(chart.events.level.mock.calls[1].arguments, [])
})

test('pins never come from interrupted gestures, a paused pan, another pane, or a stale chart', (t) => {
  const { chart, el, pointer } = editableChart(t, 'touch')
  chart.drawings = []
  chart.events.custom = () => {}
  const start = pointer(155, 96)
  const release = pointer(155, 96, { timeStamp: 600 })
  for (const cancel of ['onlostpointercapture', 'onpointercancel']) {
    el.onpointerdown(start)
    el[cancel](start)
    el.onpointerup(release)
  }
  el.onpointerdown(start)
  el.onpointermove(pointer(175, 96, { timeStamp: 30 }))
  el.onpointermove(pointer(176, 96, { timeStamp: 420 }))
  el.onpointerup(release)
  assert.ok(chart.offset > 0)
  el.onpointerdown(start)
  const second = pointer(280, 85, { pointerId: 2, timeStamp: 220 })
  el.onpointerdown(second)
  el.onpointerup(second)
  el.onpointerup(release)
  for (const p of [pointer(100, chart.bottom), pointer(chart.W, 85), pointer(-1, 88)]) {
    el.onpointerdown(p)
    el.onpointerup(release)
    el.onpointerdown(start)
    el.onpointerup({ ...p, timeStamp: 500 })
  }
  el.onpointerdown(start)
  chart.unpin()
  el.onpointerup(release)
  assert.equal(chart.cursor, null)
  el.onpointerdown(start)
  chart.setData('ETH', '15m', fixtureBars('ETH'))
  el.onpointermove(release)
  el.onpointerup(release)
  assert.equal(chart.cursor, null)
  assert.ok(!chart.pinned)
  assert.equal(chart.events.level.mock.callCount(), 0)
})

test('placing, moving and deselecting a horizontal line never offers a trade', (t) => {
  const { chart, el, pointer } = editableChart(t)
  chart.snap = false
  chart.setTool('horizontal')
  el.onpointerdown(pointer(260, 50))
  el.onpointerup(pointer(260, 50))
  assert.equal(chart.selection.line.kind, 'horizontal')
  el.onkeydown({ key: 'ArrowUp', target: el, preventDefault: assert.fail })
  el.onpointerdown(pointer(260, 50))
  el.onpointermove(pointer(260, 90))
  assert.ok(chart.selection.moving)
  el.onpointerup(pointer(260, 90))
  assert.equal(chart.selection.line.points[0][1], chart.value(90))
  const blank = pointer(300, 44)
  el.onpointerdown(blank)
  el.onpointerup(blank)
  assert.equal(chart.selection, undefined)
  assert.equal(chart.pinned, null)
  assert.equal(chart.events.level.mock.callCount(), 0)
  el.onpointerdown(blank)
  el.onpointerup(blank)
  assert.equal(chart.pinned[1], chart.value(44))
})

test('a fresh touch hold pins a price, but pens, handles and deselection do not', (t) => {
  const { chart, el, pointer } = editableChart(t, 'touch')
  el.onpointerdown(pointer(200, 44, { pointerType: 'pen' }))
  el.onpointerup(pointer(200, 44, { pointerType: 'pen', timeStamp: 500 }))
  assert.ok(!chart.pinned)
  el.onpointerdown(pointer(70, 70))
  el.onpointerup(pointer(70, 70, { timeStamp: 500 }))
  assert.ok(!chart.pinned)
  assert.equal(chart.selection.line, chart.drawings[0])
  el.onpointerdown(pointer(200, 44))
  el.onpointerup(pointer(200, 44, { timeStamp: 500 }))
  assert.equal(chart.selection, undefined)
  assert.equal(chart.events.level.mock.callCount(), 0)
  el.onpointerdown(pointer(200, 44))
  el.onpointerup(pointer(200, 44, { timeStamp: 500 }))
  assert.ok(chart.pinned)
  chart.setTool('trend')
  assert.equal(chart.pinned, null)
  assert.equal(chart.cross, null)
})

test('mouse click pins the visible level without panning, and double-click still resets', (t) => {
  const { chart, el, pointer } = editableChart(t)
  const press = pointer(260, 87)
  const x = 261
  const y = 88
  const candle = chart.bars[Math.floor(chart.start + x / chart.dx)]
  el.onpointerdown(press)
  el.onpointermove(pointer(x, y))
  el.onpointerup(pointer(x, y))
  assert.deepEqual(chart.pinned, [candle[0], chart.value(y)])
  assert.equal(chart.offset, 0)
  assert.equal(chart.cursor, null)
  assert.equal(chart.events.level.mock.callCount(), 1)
  el.onpointermove(pointer(100, 72))
  el.onpointerleave()
  assert.deepEqual(chart.pinned, [candle[0], chart.value(y)])
  chart.events.custom = t.mock.fn()
  el.ondblclick(press)
  assert.equal(chart.pinned, null)
  assert.equal(chart.events.custom.mock.callCount(), 1)
})

test('mouse drags, axis interaction, cancellation and stale clicks cannot create a pin', (t) => {
  const { chart, el, pointer } = editableChart(t)
  const press = pointer(260, 87)
  el.onpointerdown(press)
  el.onpointermove(pointer(330, 85))
  el.onpointermove(press)
  el.onpointerup(press)
  el.onpointerdown(press)
  el.onpointerup(pointer(290, 100))
  for (const start of [
    pointer(chart.W, 87),
    pointer(260, chart.bottom),
    pointer(260, 87, { ctrlKey: true }),
    pointer(260, 87, { button: 2 }),
  ]) {
    el.onpointerdown(start)
    el.onpointerup(start)
  }
  el.onpointerdown(press)
  el.onpointercancel(press)
  el.onpointerup(press)
  el.onpointerdown(press)
  chart.reset()
  el.onpointerup(press)
  assert.ok(!chart.pinned)
  assert.equal(chart.events.level.mock.callCount(), 0)
})

test('focused chart keys inspect observed candles, nudge displayed ticks and announce on demand', (t) => {
  const { chart, el, pointer } = editableChart(t)
  const readout = {}
  el.ownerDocument = { getElementById: (id) => id === 'chartReadout' && readout }
  chart.ink = null
  chart.events.custom = t.mock.fn()
  function inspect(key, extra = {}) {
    const preventDefault = t.mock.fn()
    el.onkeydown({ key, target: el, preventDefault, ...extra })
    return preventDefault.mock.callCount()
  }
  chart.drawings = []
  const bars = fixtureBars('BONK')
  chart.setData('BONK', '15m', bars)
  chart.paint()
  const previous = bars.at(-2)
  assert.equal(inspect('ArrowLeft'), 1)
  assert.deepEqual(chart.pinned, [previous[0], previous[4]])
  assert.match(readout.textContent, /BONK.*UTC/)
  assert.doesNotMatch(readout.textContent, /Open/)
  const displayed = Number(previous[4].toFixed(9))
  inspect('ArrowUp')
  assert.equal(chart.pinned[1].toFixed(9), (displayed + 1e-9).toFixed(9))
  inspect('ArrowDown', { shiftKey: true })
  assert.equal(chart.pinned[1].toFixed(9), (displayed - 9e-9).toFixed(9))
  inspect('Enter')
  assert.match(readout.textContent, /Open .*High .*Low .*Close /)
  const narration = readout.textContent
  bars.at(-1)[4] += 1e-9
  chart.setData('BONK', '15m', bars)
  chart.paint()
  assert.equal(readout.textContent, narration)
  const gap = bars.findIndex((b, i) => i > 0 && b[0] - bars[i - 1][0] > 900)
  chart.pinPrice(bars[gap][0], bars[gap][4])
  inspect('ArrowLeft')
  assert.deepEqual(chart.pinned, [bars[gap - 1][0], bars[gap - 1][4]])
  chart.paint()
  assert.ok(chart.cross[0] >= 0 && chart.cross[0] < chart.W)
  inspect('ArrowRight')
  assert.deepEqual(chart.pinned, [bars[gap][0], bars[gap][4]])
  chart.pinPrice(bars[0][0] - 900, displayed)
  inspect('Enter')
  assert.match(readout.textContent, /no longer available/)
  inspect('ArrowRight')
  assert.deepEqual(chart.pinned, [bars[0][0], bars[0][4]])
  inspect('ArrowUp')
  const adjusted = chart.pinned
  inspect('ArrowLeft')
  assert.equal(chart.pinned, adjusted)
  for (const extra of [{ target: chart.latest }, { ctrlKey: true }, { isComposing: true }]) {
    assert.equal(inspect('ArrowLeft', extra), 0)
  }
  el.onpointerdown(pointer(150, 50))
  assert.equal(inspect('ArrowLeft'), 0)
  el.onpointercancel(pointer(150, 50))
  chart.setTool('trend')
  assert.equal(inspect('ArrowRight'), 0)
  assert.ok(!chart.pinned)
})

test('a pinned price stays visible when history rolls or auto-scaling moves it beyond the pane', (t) => {
  const { chart, el, pointer } = editableChart(t, 'touch')
  chart.ink = null
  chart.drawings = []
  const bars = chart.bars
  el.onpointerdown(pointer(3, 125))
  // The feed swaps history one frame before the release. Its new axis isn't painted yet.
  const time = bars[Math.floor(chart.start + 3 / chart.dx)][0]
  const value = chart.value(125)
  const next = bars.at(-1).slice()
  next[0] += 900
  chart.setData('SOL', '15m', [...bars.slice(1), next])
  el.onpointerup(pointer(3, 125, { timeStamp: 220 }))
  assert.deepEqual(chart.pinned, [time, value])
  assert.ok(chart.o.getImageData(0, 125, chart.w, 2).data.some(Boolean))
  chart.paint()
  assert.ok(chart.tx(time) < 0)
  assert.ok(chart.o.getImageData(0, Math.floor(chart.y(value)), chart.w, 2).data.some(Boolean))
  chart.panY = 5
  chart.paint()
  assert.ok(chart.y(value) >= chart.bottom)
  assert.ok(chart.o.getImageData(chart.W, chart.bottom - 18, chart.axis, 10).data.some(Boolean))
  chart.unpin()
  assert.ok(!chart.o.getImageData(0, 0, chart.w, chart.h).data.some(Boolean))
})

test('drawing, selecting and pinning keep a guest with the host, and moving the chart does not', (t) => {
  const { chart, el, flush, pointer } = editableChart(t, 'mouse')
  const detach = t.mock.fn()
  chart.room = { detach, viewport() {}, redraw() {}, move() {}, allowed: true, me: 'me', edit() {} }
  chart.drawings = chart.drawings.map((line) => ({ ...line, id: 'me' }))
  function drag(from, to) {
    el.onpointerdown(pointer(...from))
    el.onpointermove(pointer(...to))
    el.onpointerup(pointer(...to))
    flush()
  }
  for (const tool of ['trend', 'horizontal', 'rect']) {
    chart.setTool(tool)
    drag([200, 150], [320, 180])
  }
  chart.setTool('cross')
  drag([69, 72], [140, 125])
  chart.setTool('cross')
  drag([400, 200], [400, 200])
  assert.ok(chart.pinned)
  assert.equal(detach.mock.callCount(), 0)
  chart.setTool('cross')
  drag([300, 250], [360, 250])
  assert.ok(chart.offset > 0)
  const moved = detach.mock.callCount()
  assert.ok(moved > 0)
  drag([chart.W + 10, 200], [chart.W + 10, 240])
  assert.ok(detach.mock.callCount() > moved)
})

test('a horizontal line keeps its price on the axis without covering the live one', () => {
  const { chart, context } = renderedChart()
  chart.ink = context()
  const last = chart.bars.at(-1)[4]
  const price = chart.value(chart.y(last) - 60)
  const axis = (y) => Array.from(chart.c.getImageData(chart.W + 3, Math.round(y), 1, 1).data)
  const at = chart.y(price)
  assert.deepEqual(axis(at), rgba(palette.bg))
  chart.drawings = [{ kind: 'horizontal', points: [[0, price]] }]
  chart.paint()
  assert.deepEqual(axis(at), rgba(palette.raise))
  chart.hidden = true
  chart.paint()
  assert.deepEqual(axis(at), rgba(palette.bg))
  chart.hidden = false
  const live = axis(chart.y(last))
  chart.drawings = [{ kind: 'horizontal', points: [[0, last]] }]
  chart.paint()
  assert.deepEqual(axis(chart.y(last)), live)
  assert.deepEqual(axis(chart.y(last) + 22), rgba(palette.raise))
})
