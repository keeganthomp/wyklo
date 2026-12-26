import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chartImage } from '../src/chart/chart-image.ts'

test('PNG uses the market and visible drawings only, at the chart’s pixel density', async (t) => {
  // Whether drawings, and so their prices on the axis, were in what was copied.
  const shown = []
  const ctx = {
    drawImage: t.mock.fn(() => shown.push(!chart.hidden)),
    fillText: t.mock.fn(),
    fillRect: t.mock.fn(),
    measureText: () => ({ width: 150 }),
  }
  const canvas = {
    getContext: () => ctx,
    toBlob: (done, type) => done(new Blob([], { type })),
  }
  t.after(() => delete globalThis.document)
  globalThis.document = { createElement: () => canvas }
  const base = { width: 800, height: 600 }
  const ink = { canvas: {} }
  const chart = {
    sym: 'SOL',
    frame: '15m',
    bars: [[1]],
    w: 400,
    c: { canvas: base },
    ink,
    o: { canvas: {} },
    fills: { layer: {} },
    room: { trades: [{}] },
    paint: t.mock.fn(),
    paintDrawings: t.mock.fn(),
  }
  await chartImage(chart, 'Wyklo')
  assert.equal(chart.paintDrawings.mock.callCount(), 0)
  assert.deepEqual(
    ctx.drawImage.mock.calls.map((call) => call.arguments[0]),
    [base],
  )
  assert.deepEqual(shown, [false])
  assert.equal(chart.hidden, undefined)
  assert.equal(chart.paint.mock.callCount(), 2)
  ctx.drawImage.mock.resetCalls()
  const file = await chartImage(chart, 'Wyklo', true)
  assert.deepEqual(shown.slice(1), [true, true])
  assert.equal(file.name, 'wyklo-SOL-15m.png')
  assert.equal(file.type, 'image/png')
  assert.deepEqual([canvas.width, canvas.height], [800, 728])
  assert.deepEqual(
    ctx.drawImage.mock.calls.map((call) => call.arguments),
    [
      [base, 0, 128],
      [ink.canvas, 0, 128],
    ],
  )
  assert.deepEqual(
    ctx.fillText.mock.calls.slice(-4).map((call) => call.arguments[0]),
    ['SOL/USD', '15m', 'Wyklo', 'Data by Birdeye'],
  )
  chart.hidden = true
  ctx.drawImage.mock.resetCalls()
  await chartImage(chart, 'Wyklo', true)
  assert.deepEqual(
    ctx.drawImage.mock.calls.map((call) => call.arguments[0]),
    [base],
  )
  let finish
  canvas.toBlob = (done) => (finish = done)
  const pending = chartImage(chart, 'Wyklo')
  chart.sym = 'BTC'
  chart.frame = '1h'
  finish(new Blob(['png bytes'], { type: 'image/png' }))
  const snapshot = await pending
  assert.equal(snapshot.name, 'wyklo-SOL-15m.png')
  assert.equal(await snapshot.text(), 'png bytes')
  canvas.toBlob = (done) => done(null)
  await assert.rejects(chartImage(chart, 'Wyklo'), /Could not save/)
})
test('a chart without market data cannot export a stale canvas', () => {
  assert.throws(() => chartImage({ bars: [], w: 200, c: { canvas: {} } }, 'Wyklo'), /load/)
})
