// node --expose-gc scripts/bench-gestures.mjs [cycles]
// Timings cover synchronous handlers + canvas commands. No network, browser layout, or GPU presentation.
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { Chart } from '../src/chart/chart.ts'
import { studies } from '../src/chart/indicators.ts'
import { sheetDrag } from '../src/ui/sheet.ts'
import { fixtureBars } from '../tests/fixtures.js'

const count = Number(process.argv[2] ?? 1000)
assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 100000, 'Pass 1 to 100000 cycles')
const burst = 32
const ticks = 8
const queue = new Map()
let id = 0
globalThis.requestAnimationFrame = (cb) => {
  queue.set(++id, cb)
  return id
}
globalThis.cancelAnimationFrame = (key) => queue.delete(key)
globalThis.matchMedia = () => ({ matches: true })
function frame() {
  assert.equal(queue.size, 1, 'One frame per input burst')
  const [key, run] = queue.entries().next().value
  queue.delete(key)
  run(performance.now())
  assert.equal(queue.size, 0, 'No idle redraws')
}

function benchmark(name, cycle) {
  const samples = new Map()
  let baseline
  for (let i = -100; i < count; i++) {
    if (i === 0 && global.gc) {
      global.gc()
      baseline = process.memoryUsage().heapUsed
    }
    cycle(i + 100, (phase, run) => {
      const start = performance.now()
      run()
      const elapsed = performance.now() - start
      if (!samples.has(phase)) samples.set(phase, new Float64Array(count))
      if (i >= 0) samples.get(phase)[i] = elapsed
    })
    assert.equal(queue.size, 0, 'Unfinished work after gesture')
  }
  if (global.gc) {
    global.gc()
    const delta = process.memoryUsage().heapUsed - baseline
    console.log(name, '· post-GC JS heap change', Math.round(delta / 1024) || 0, 'KiB')
  } else console.log(name)
  for (const [phase, values] of samples) {
    values.sort()
    const ms = (p) => values[Math.ceil(p * count) - 1].toFixed(3)
    const slow = values.filter((v) => v > 1000 / 60).length
    console.log(
      `  ${phase} · ms p50 ${ms(0.5)} p95 ${ms(0.95)} p99 ${ms(0.99)} worst ${ms(1)} · >16.67ms ${slow}`,
    )
  }
}

// Keep one Chart and its actual pointer listeners alive through every iteration.
globalThis.devicePixelRatio = 2
globalThis.ResizeObserver = class {
  observe() {}
}
const plot = { clientWidth: 390, clientHeight: 480, setPointerCapture() {} }
const nodes = {
  base: Object.assign(createCanvas(1, 1), { id: 'base' }),
  overlay: createCanvas(1, 1),
  plot,
  return: {},
  legend: {
    style: { setProperty() {} },
    classList: { toggle() {} },
    querySelectorAll: () => Array(11).fill({ appendChild: (node) => node }),
  },
}
globalThis.document = {
  fonts: { ready: Promise.resolve() },
  getElementById: (key) => nodes[key],
  createTextNode: (data) => ({ data }),
}
let level
let paints = 0
const chart = new Chart(
  { type: 'candles', grid: true, enabled: Object.keys(studies) },
  { level: (value) => (level = value), paint: () => paints++ },
)
await document.fonts.ready
const source = fixtureBars()
console.log(count, 'cycles after 100 warm-ups each · 390×480 at 2× · all studies')
for (const size of [400, 40000]) {
  const bars = Array.from({ length: size }, (_, i) => {
    const row = source[i % source.length].slice()
    row[0] = source.at(-1)[0] - (size - 1 - i) * 900
    return row
  })
  chart.setData('SOL', '15m', bars)
  if (!chart.w) chart.resize()
  else frame()
  const last = bars.at(-1)
  benchmark(size + ' candles', (i, measure) => {
    const e = {
      target: plot,
      pointerId: i + 1,
      pointerType: 'touch',
      timeStamp: i * 500,
      offsetX: 70,
      offsetY: 80,
    }
    const before = paints
    measure('Hold + drag + release (' + burst + ' moves)', () => {
      plot.onpointerdown(e)
      e.timeStamp += 200
      for (let j = 0; j < burst; j++) {
        e.offsetX = 70 + (i % 100) + j
        e.offsetY = 80 + (i % 100) + j
        e.timeStamp += 0.5
        plot.onpointermove(e)
      }
      frame()
      plot.onpointerup(e)
    })
    assert.equal(paints, before, 'Inspection must only draw the overlay')
    const index = Math.floor(chart.start + e.offsetX / chart.dx)
    const pin = [bars[index][0], chart.value(e.offsetY)]
    assert.deepEqual(chart.pinned, pin)
    assert.equal(level, pin[1])
    measure(ticks + ' open-candle ticks + paint', () => {
      for (let j = 0; j < ticks; j++) {
        last[4] = last[3] + (last[2] - last[3]) * (((i * ticks + j) % 31) / 31)
        chart.setData('SOL', '15m', bars)
      }
      frame()
    })
    assert.equal(paints, before + 1)
    assert.ok(chart.cross)
    assert.equal(chart.lastBar[4], last[4])
    assert.deepEqual(chart.pinned, pin)
    assert.equal(level, pin[1])
    chart.unpin()
    assert.ok(!chart.pinned && level == null && !chart.cross)
    // Flush native drawing buffers between samples, outside the command timings.
    chart.c.getImageData(0, 0, 1, 1)
    chart.o.getImageData(0, 0, 1, 1)
  })
}

let capture
let reads = 0
const panel = {
  open: true,
  inert: false,
  dataset: { sheet: 'trade' },
  offsetTop: 200,
  getBoundingClientRect() {
    reads++
    return { height: 600, top: 200 }
  },
  style: {},
  setPointerCapture: (key) => (capture = key),
  hasPointerCapture: (key) => capture === key,
  releasePointerCapture: () => (capture = undefined),
}
const target = { closest: (selector) => (selector.includes('.sectionhead') ? target : null) }
let dismissals = 0
const drag = sheetDrag('(max-width: 800px)', () => dismissals++)
benchmark('Sheet drag controller', (i, measure) => {
  const e = {
    target,
    isPrimary: true,
    pointerId: i + 1,
    button: 0,
    clientX: 20,
    clientY: 210,
    timeStamp: i * 500,
    preventDefault() {},
  }
  const before = dismissals
  // A slow short pull should recover. A flick over the same distance should dismiss.
  const mode = ['recover', 'flick', 'far', 'cancel'][i % 4]
  measure('Start + ' + burst + ' moves + settle decision', () => {
    drag.start(panel, e)
    for (let j = 0; j < burst; j++) {
      e.clientY += mode === 'far' || mode === 'cancel' ? 8 : 2
      e.timeStamp += mode === 'flick' ? 1 : 5
      drag.move(e)
    }
    frame()
    if (mode === 'far') e.timeStamp += 100
    if (mode === 'cancel') drag.cancel()
    else drag.end(e)
  })
  assert.equal(reads, i + 1, 'Only one bounding rectangle query per swipe')
  assert.equal(capture, undefined)
  assert.equal(panel.style.transform, '')
  assert.equal(dismissals, before + Number(mode === 'flick' || mode === 'far'))
})
