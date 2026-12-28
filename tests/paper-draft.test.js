import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paperDraft } from '../src/trading/draft.ts'
import { assets } from '../src/market/assets.ts'
import {
  available,
  limitIssue,
  newAccount,
  paperDebit,
  place,
  suggestLimit,
} from '../src/trading/paper.ts'

test('new quotes change the expected purchase quantity without resizing a sale', () => {
  const account = newAccount()
  account.funds.SOL = 4
  const before = structuredClone(account)
  const market = (buy, fill) => paperDraft(account, { symbol: 'SOL', buy, input: '100', mark: 50, fill })
  assert.equal(market(true).quantity, 2)
  const quoted = market(true, 51)
  assert.equal(quoted.quantity, 100 / 51)
  assert.equal(quoted.amount, 100)
  const sale = market(false, 49)
  assert.equal(sale.quantity, 2)
  assert.equal(sale.amount, 2)
  assert.equal(sale.available, 4)
  assert.equal(sale.balance, 200)
  assert.deepEqual(account, before)
  place(account, { symbol: 'SOL', buy: true, amount: quoted.amount, limit: quoted.target }, 51)
  assert.equal(account.history[0].receive, quoted.quantity)
})

test('limit prices control reservation size and invalid edits never fall back to market', () => {
  const account = newAccount()
  account.funds.BONK = 2e6
  const sale = paperDraft(account, {
    symbol: 'BONK',
    buy: false,
    input: '2',
    limit: '0.000012345',
    mark: 0.000011,
    fill: 0.000009,
  })
  assert.equal(sale.error, '')
  assert.equal(sale.target, 0.000012345)
  assert.equal(sale.quantity, 2 / sale.target)
  assert.equal(sale.balance, 2e6 * sale.target)
  place(account, { symbol: 'BONK', buy: false, amount: sale.amount, limit: sale.target }, 0.000011)
  assert.equal(available(account, 'BONK'), 2e6 - sale.quantity)
  const buy = paperDraft(account, {
    symbol: 'SOL',
    buy: true,
    input: '100',
    limit: '50',
    mark: 60,
    fill: 65,
  })
  assert.equal(buy.quantity, 2)
  for (const input of ['', '.', '0', '-1', 'NaN', '1e3', '1.25.5']) {
    const draft = paperDraft(account, { symbol: 'SOL', buy: true, input: '100', limit: input, mark: 60 })
    assert.equal(draft.error, 'Enter a positive limit price')
    assert.ok(Number.isNaN(draft.amount))
  }
})

test('presets use exactly the unreserved units even if the dollar display rounds', () => {
  const account = newAccount()
  account.funds.SOL = 3.123456789
  place(account, { symbol: 'SOL', buy: false, amount: 1, limit: 80 }, 50)
  const units = available(account, 'SOL')
  const before = structuredClone(account)
  const pct = (fraction) =>
    paperDraft(account, { symbol: 'SOL', buy: false, input: '99', mark: 50, fill: 49, fraction })
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    const draft = pct(fraction)
    assert.equal(draft.error, '')
    assert.equal(draft.quantity, units * fraction)
    assert.equal(draft.dollars, units * 50 * fraction)
  }
  assert.deepEqual(account, before)
  place(account, { symbol: 'SOL', buy: false, amount: pct(1).amount, limit: 0 }, 49)
  assert.equal(available(account, 'SOL'), 0)
  assert.equal(pct(1).error, 'SOL reserved in open orders')
  assert.equal(
    paperDraft(account, { symbol: 'BTC', buy: false, input: '', mark: 20 }).error,
    'No BTC to sell',
  )
})

test('cash reservations preserve floating point tolerance without allowing overspend', () => {
  const account = newAccount()
  account.funds.USD = 0.3
  const reserve = (amount) => place(account, { symbol: 'SOL', buy: true, amount, limit: 1 }, 2)
  const buy = (input, fraction) =>
    paperDraft(account, { symbol: 'SOL', buy: true, input, limit: '1', mark: 2, fraction })
  reserve(0.1)
  assert.equal(buy('0.21').error, 'Only $0.20 available')
  const all = buy('0.20')
  assert.equal(all.error, '')
  assert.equal(all.amount, available(account, 'USD'))
  assert.equal(buy('', 1).amount, all.amount)
  reserve(all.amount)
  assert.equal(buy('0.01').error, 'Cash reserved in open orders')
  assert.equal(account.orders.length, 2)
})

test('incomplete, sub-cent and unpriced requests cannot yield an executable amount', () => {
  const account = newAccount()
  account.funds.SOL = 0.00001
  const market = (input, mark, fill) =>
    paperDraft(account, { symbol: 'SOL', buy: true, input, mark, fill })
  for (const draft of [
    ...['', '0.00', '0.001', '1.234', '-1', '1e2', '9'.repeat(60)].map((text) => market(text, 50)),
    ...[undefined, NaN, 0, Infinity, -1].map((mark) => market('10', mark)),
    market('10', 50, NaN),
    paperDraft(account, { symbol: 'SOL', buy: false, input: '0.00', mark: 10, fraction: 1 }),
    paperDraft(account, { symbol: 'SOL', buy: true, input: '10', limit: '45' }),
    paperDraft(account, { symbol: 'SOL', buy: true, input: '10', mark: 50, fraction: NaN }),
    paperDraft(account, { symbol: 'SOL', buy: true, input: '10', mark: 50, fraction: 1.25 }),
  ]) {
    assert.ok(draft.error)
    assert.ok(Number.isNaN(draft.amount))
    assert.ok(Number.isNaN(draft.quantity))
  }
  assert.equal(market('.01', 50).error, '')
})

test('a limit on the wrong side of the market says where to put it, before any amount', () => {
  const account = newAccount()
  account.funds.SOL = 4
  const draft = (buy, limit, input = '') =>
    paperDraft(account, { symbol: 'SOL', buy, input, limit, mark: 50 })
  for (const input of ['', '100'])
    for (const limit of ['50', '50.001', '100'])
      assert.equal(draft(true, limit, input).error, 'Set a price below $50.000')
  for (const limit of ['50', '49.999', '25'])
    assert.equal(draft(false, limit).error, 'Set a price above $50.000')
  assert.equal(draft(true, '49.999', '100').error, '')
  assert.equal(draft(false, '50.001', '100').error, '')
})

test('a suggested limit can always wait on its side of the market', () => {
  for (const symbol of Object.keys(assets)) {
    // A price each market can show, from just above its smallest step to a large one.
    for (const mark of [2000 / 10 ** assets[symbol].digits, 1.005, 100.4, 48546.7])
      for (const buy of [true, false]) {
        const limit = Number(suggestLimit(symbol, buy, mark))
        assert.equal(limitIssue({ symbol, buy, limit }, mark), '')
        assert.ok(Math.abs(limit / mark - 1) < 0.016, `${symbol} ${mark} ${limit}`)
      }
  }
})

test('an unrepresentable price or size never becomes a full-balance sale', () => {
  const account = newAccount()
  account.funds.BTC = 1
  for (const limit of ['84567.891', '0.' + '0'.repeat(313) + '1', '1'.repeat(30)]) {
    const order = paperDraft(account, { symbol: 'BTC', buy: false, input: '1', limit, mark: 85000 })
    assert.ok(order.error)
    assert.ok(Number.isNaN(order.amount))
  }
  assert.throws(() => paperDebit('BTC', Infinity, 1))
})
