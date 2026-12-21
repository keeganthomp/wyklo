import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  available,
  isPaperAccount,
  newAccount,
  paperPosition,
  place,
  replaceLimit,
  settle,
} from '../src/trading/paper.ts'

const buy = (amount, limit = 0) => ({ symbol: 'SOL', amount, limit, buy: true })
const sell = (amount, limit = 0) => ({ symbol: 'SOL', amount, limit, buy: false })
const position = (account) => paperPosition(account, 'SOL')
function reload(account, legacy = false) {
  const saved = JSON.parse(JSON.stringify(account))
  if (legacy) delete saved.basis
  assert.ok(isPaperAccount(saved))
  return saved
}

test('entry uses actual fills, stays fixed on partial exits and resets on a full exit', () => {
  const account = newAccount()
  assert.equal(position(account), undefined)
  place(account, buy(100, 60), 50)
  place(account, buy(80), 80)
  place(account, sell(1, 90), 80)
  assert.deepEqual(position(account), { units: 3, entry: 60 })
  assert.equal(available(account, 'SOL'), 2)
  assert.equal(settle(account, 'SOL', 95), 1)
  assert.deepEqual(position(account), { units: 2, entry: 60 })
  place(account, buy(60, 35), 40)
  assert.equal(settle(account, 'SOL', 30), 1)
  assert.deepEqual(position(account), { units: 4, entry: 45 })
  assert.deepEqual(position(reload(account, true)), position(account))
  place(account, sell(4), 44)
  assert.equal(position(account), undefined)
  place(account, buy(250), 125)
  assert.deepEqual(position(account), { units: 2, entry: 125 })
})

test('basis survives a full history rotation and a reload across markets', () => {
  const account = newAccount()
  place(account, buy(200), 50)
  for (let i = 0; i < 105; i++) {
    place(account, { ...buy(1000), symbol: 'BTC' }, 80000)
    place(account, { ...sell(account.funds.BTC), symbol: 'BTC' }, 80000)
  }
  assert.equal(account.history.length, 200)
  assert.equal(paperPosition(account, 'BTC'), undefined)
  assert.deepEqual(position(reload(account)), { units: 4, entry: 50 })
  assert.deepEqual(position(reload(account, true)), { units: 4 })
})

test('a tiny sell reservation can outlive the debit that left its fractional balance', () => {
  const account = newAccount()
  place(account, { ...buy(10000), symbol: 'BTC' }, 50000)
  place(account, { ...sell(0.05 / 100000, 100000), symbol: 'BTC' }, 50000)
  place(account, { ...sell(available(account, 'BTC')), symbol: 'BTC' }, 50000)
  for (let i = 0; i < 100; i++) {
    place(account, buy(100), 100)
    place(account, sell(1), 100)
  }
  assert.equal(available(reload(account, true), 'BTC'), 0)
  account.funds.BTC /= 2
  assert.equal(isPaperAccount(account), false)
})

test('incomplete or mismatched balances hide entry until the position is closed', () => {
  const account = newAccount()
  place(account, buy(100), 25)
  account.funds.SOL += 1
  for (const snapshot of [reload(account), reload(account, true)]) {
    assert.deepEqual(position(snapshot), { units: 5 })
    place(snapshot, buy(200), 100)
    place(snapshot, sell(1), 150)
    assert.deepEqual(position(reload(snapshot)), { units: 6 })
    place(snapshot, sell(6), 100)
    place(snapshot, buy(200), 50)
    assert.deepEqual(position(snapshot), { units: 4, entry: 50 })
  }
})

test('replacing a price preserves the precise reservation and only a later tick fills it', () => {
  const account = newAccount()
  place(account, buy(400), 50)
  const dollars = buy(50, 40)
  const units = sell(1.123456789, 70)
  place(account, dollars, 50)
  place(account, units, 50)
  const before = structuredClone(account)
  const changed = replaceLimit(account, dollars, 42.125, 50)
  replaceLimit(account, units, 65.75, 50)
  assert.deepEqual(account.orders, [buy(50, 42.125), sell(units.amount, 65.75)])
  assert.equal(account.orders[0], changed)
  for (const unit of ['USD', 'SOL']) assert.equal(available(account, unit), available(before, unit))
  assert.deepEqual(account.history, before.history)
  assert.deepEqual(account.funds, before.funds)
  assert.deepEqual(position(account), position(before))
  assert.equal(settle(account, 'SOL', 65.8), 1)
  assert.equal(account.history[0].amount, units.amount)
  assert.equal(settle(account, 'SOL', 41), 1)
  assert.equal(account.history[0].amount, dollars.amount)
  assert.equal(account.history[0].mark, 41)
  assert.deepEqual(account.orders, [])
})

test('edits fail closed on stale references, bad ticks and marketable prices', () => {
  const account = newAccount()
  place(account, buy(100), 50)
  const first = buy(10, 40)
  place(account, first, 50)
  place(account, { ...first }, 50)
  place(account, sell(1, 60), 50)
  const second = account.orders[1]
  const ask = account.orders[2]
  const reject = (order, target, mark) => {
    const before = structuredClone(account)
    assert.throws(() => replaceLimit(account, order, target, mark))
    assert.deepEqual(account, before)
  }
  for (const target of [0, -1, '40', 40, Infinity, NaN, 40.1234, 50, 51]) reject(first, target, 50)
  for (const mark of [undefined, 0, -1, Infinity, NaN, 40, 39]) reject(first, 35, mark)
  reject(ask, 49, 50)
  reject(ask, 50, 50)
  reject(ask, 70, 61)
  reject({ ...first }, 45, 50)
  replaceLimit(account, first, 45, 50)
  reject(first, 46, 50)
  assert.equal(account.orders[1], second)
  account.orders.shift()
  replaceLimit(account, second, 48, 50)
  settle(account, 'SOL', 61)
  reject(ask, 70, 50)
})

test('account validation rejects unsafe keys, invalid reservations, malformed fills and bad basis', () => {
  const account = newAccount()
  place(account, buy(100), 50)
  const trade = account.history[0]
  const order = buy(20, 30)
  const inherited = Object.create(account)
  const injected = JSON.parse('{"__proto__":2}')
  const row = { units: 2, entry: 50 }
  for (const input of [
    null,
    'bad',
    [],
    {},
    inherited,
    { ...account, funds: injected },
    { ...account, funds: { SOL: -1 } },
    { ...account, funds: { USD: '20.00' } },
    { ...account, funds: { USD: Infinity } },
    { ...account, funds: { USD: { toString: null, valueOf: null } } },
    { ...account, basis: null },
    ...[null, { ...row, units: 0 }, { ...row, entry: NaN }].map((SOL) => ({
      ...account,
      basis: { SOL },
    })),
    { ...account, basis: { constructor: row } },
    { ...account, orders: [buy(5000, 40), buy(5000, 41)] },
    { ...account, orders: [sell(2.1, 60)] },
    ...[
      null,
      buy(5),
      buy(-1, 30),
      { ...order, buy: 1 },
      { ...order, symbol: '__proto__' },
      { ...order, mark: 42 },
    ].map((o) => ({ ...account, orders: [o] })),
    ...[null, { ...trade, at: 8.65e15 }, { ...trade, mark: NaN }, { ...trade, receive: 3 }].map((f) => ({
      ...account,
      history: [f],
    })),
    { ...account, history: Array(201).fill(trade) },
  ])
    assert.equal(isPaperAccount(input), false)
})

test('valid accounts survive cumulative rounding differences after bulk limit fills', () => {
  for (const [reserved, count] of [
    [3.3, 1],
    [0.01, 1000],
  ]) {
    const account = newAccount()
    place(account, buy(reserved, 2), 20)
    const part = available(account, 'USD') / count
    for (let i = 1; i <= count; i++)
      place(account, buy(i === count ? available(account, 'USD') : part, 5), 20)
    assert.equal(settle(account, 'SOL', 4), count)
    assert.deepEqual(position(reload(account)), position(account))
    assert.equal(available(reload(account, true), 'USD'), 0)
  }
})
