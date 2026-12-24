import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupTrades } from '../src/chart/markers.ts'
import { roomTrades } from '../src/rooms/room-trades.ts'

const trade = { symbol: 'SOL', at: 60001, buy: true, paper: true, dollars: 88, wallet: 'x' }
test('group markers by side and candle, skipping gaps and other markets', () => {
  const fills = [
    trade,
    trade,
    { ...trade, buy: false },
    { ...trade, symbol: 'BTC' },
    { ...trade, at: 120000 },
    { ...trade, at: 59999 },
  ]
  const grouped = groupTrades(fills, 'SOL', '1m', [[60], [180]])
  assert.equal(grouped.size, 1)
  assert.deepEqual(
    grouped.get(0).map((side) => side.length),
    [2, 1],
  )
})
test('room sharing is opt-in by mode and session and sends no amounts or wallet fields', (t) => {
  const wake = t.mock.fn()
  const display = t.mock.fn()
  const m = roomTrades('me', wake, display)
  function packet() {
    const p = {}
    m.prepare(p)
    return p
  }
  m.share(trade)
  assert.deepEqual(packet(), {})
  m.toggle('paper')
  m.share({ ...trade, paper: false })
  assert.deepEqual(packet(), {})
  m.share(trade)
  const sent = packet()
  assert.deepEqual(sent.trades, [[1, 'SOL', true, true]])
  m.toggle('paper')
  m.received([], sent)
  assert.deepEqual(packet().trades, [])
  assert.ok(packet().tradeRev > sent.tradeRev)
  assert.equal(roomTrades('me', wake, display).sharing.paper, false)
})
test('unchanged markers skip repaints and can be hidden by viewer', (t) => {
  const display = t.mock.fn()
  const m = roomTrades('me', () => {}, display)
  const p = { id: 'guest', tradeRev: 2, name: 'Ada' }
  m.received([{ ...p, trades: '[[1,"SOL",false,false]]' }])
  m.received([p])
  assert.equal(display.mock.callCount(), 1)
  const packet = {}
  m.prepare(packet)
  assert.equal(packet.tradeVersions.guest, 2)
  m.toggle('guest')
  assert.deepEqual(display.mock.calls[1].arguments[0], [])
  m.toggle('guest')
  assert.equal(display.mock.calls[2].arguments[0][0].name, 'Ada')
  m.received([])
  assert.deepEqual(display.mock.calls[3].arguments[0], [])
})
