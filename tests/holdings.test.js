import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fresh } from '../src/market/market.ts'
import { usdc } from '../src/market/assets.ts'
import { positions } from '../src/trading/positions.ts'
import { holdingRows, paperHoldings, updateHoldings } from '../src/ui/holdings.ts'

test('paper and wallet snapshots reprice in place, expire and recover without refreshing balances', (t) => {
  const nodes = { portfolioTotal: {}, holding0: {}, holding1: {}, profit0: {} }
  globalThis.document = { getElementById: (id) => nodes[id] }
  t.after(() => delete globalThis.document)
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'))
  const quotes = { USD: { price: 0.99, tickTime: Date.now() }, SOL: { price: 123 } }
  const mark = (s) => fresh(quotes[s])
  const paper = paperHoldings({ USD: 10, SOL: 2 }, (s) => quotes[s])
  assert.doesNotMatch(holdingRows(paper), /P&L/)
  updateHoldings(paper)
  assert.equal(nodes.holding0.textContent, '$10.00')
  assert.equal(nodes.holding1.textContent, 'Saved · $246.00')
  assert.equal(nodes.portfolioTotal.textContent, '$256.00')
  delete quotes.SOL
  updateHoldings()
  assert.equal(nodes.portfolioTotal.textContent, '—')
  quotes.SOL = { price: 50, tickTime: Date.now() }
  updateHoldings()
  assert.equal(nodes.holding1.textContent, '$100.00')
  assert.equal(nodes.portfolioTotal.textContent, '$110.00')

  const info = { mint: usdc, tokenAmount: { amount: '10000000' } }
  const book = { SOL: { atoms: '2000000000', cost: 90, realized: 0 } }
  const live = positions(2e9, [{ account: { data: { parsed: { info } } } }], book, mark)
  assert.match(holdingRows(live), /Cost \/ Open P&L/)
  updateHoldings(live)
  assert.equal(nodes.portfolioTotal.textContent, '$109.90')
  assert.equal(nodes.profit0.textContent, '$10.00')
  quotes.SOL.tickTime -= 16000
  updateHoldings()
  assert.equal(nodes.holding0.textContent, '—')
  assert.equal(nodes.profit0.textContent, '—')
  assert.equal(nodes.portfolioTotal.textContent, '—')
  quotes.SOL = { price: 40, tickTime: Date.now() }
  updateHoldings()
  assert.equal(nodes.profit0.textContent, '-$10.00')
  assert.equal(nodes.portfolioTotal.textContent, '$89.90')

  nodes.portfolioTotal = { textContent: 'Balances unavailable' }
  updateHoldings()
  assert.equal(nodes.portfolioTotal.textContent, 'Balances unavailable')
})
