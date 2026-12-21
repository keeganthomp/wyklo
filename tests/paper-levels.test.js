import { test } from 'node:test'
import assert from 'node:assert/strict'
import { limitBook, limitSlots } from '../src/ui/paper-levels.ts'

const limit = (price, buy = true) => ({ limit: price, buy, symbol: 'BTC', amount: 1 })

test('Paper limits keep identity, side and exact lines when the position label would overlap', () => {
  const orders = [limit(50), limit(150, false)]
  const layout = limitBook(orders)
  const [sell, entry, buy] = layout((price) => 200 - price, 200, 51)
  assert.equal(sell.order, orders[1])
  assert.equal(sell.side, 'sell')
  assert.equal(buy.order, orders[0])
  assert.equal(buy.side, 'buy')
  assert.equal(entry.y, 149)
  assert.equal(buy.y, 150)
  assert.ok(buy.center - entry.center >= 44)
  const moved = layout((price) => 250 - price, 320, 100)
  assert.ok(moved.every((row) => row.y === row.center))
})

test('clusters have a color only when every order is on the same side', () => {
  const layout = limitBook([
    limit(5),
    limit(6),
    limit(120),
    limit(121, false),
    limit(230, false),
    limit(235, false),
  ])
  const rows = layout((price) => 260 - price, 300)
  assert.deepEqual(
    rows.map((row) => row.members().map((order) => order.limit)),
    [
      [235, 230],
      [121, 120],
      [6, 5],
    ],
  )
  assert.deepEqual(
    rows.map((r) => [r.count, r.side]),
    [
      [2, 'sell'],
      [2, undefined],
      [2, 'buy'],
    ],
  )
})

test('40,000 orders use bounded projections on both price scales, even on short charts', () => {
  const orders = Array.from({ length: 40000 }, (_, i) => limit(i + 1, i < 20000))
  const layout = limitBook(orders)
  for (const scale of [(p) => 2000 - p / 10, (p) => 1000 - Math.log(p) * 100]) {
    for (const height of [84, 92, 135, 220, 480, 1080]) {
      let calls = 0
      const rows = layout(
        (p) => {
          calls++
          return scale(p)
        },
        height,
        13500,
      )
      assert.ok(calls <= 70)
      assert.ok(rows.length <= limitSlots + 1)
      assert.equal(
        rows.reduce((n, row) => n + row.count, 0),
        orders.length,
      )
      assert.ok(rows[0].center >= 26)
      assert.ok(rows.at(-1).center <= height - 21)
      for (let i = 1; i < rows.length; i++) assert.ok(rows[i].center - rows[i - 1].center >= 44)
    }
  }
})

test('a compressed group only points offscreen when every member lies in that direction', () => {
  const book = limitBook([limit(100, false), limit(50)])
  assert.equal(book((p) => 80 - p, 84)[0].edge, '')
  assert.equal(book((p) => 20 - p, 84)[0].edge, 'up')
  assert.equal(book((p) => 205 - p, 84)[0].edge, 'down')
})
