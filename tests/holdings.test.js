import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fresh } from '../src/market/market.ts'
import { usdc } from '../src/market/assets.ts'
import { positions } from '../src/trading/positions.ts'
import { holdingRows, paperHoldings, updateHoldings } from '../src/ui/holdings.ts'

function portfolio(t) {
  const nodes = {
    portfolioLabel: {},
    portfolioTotal: {},
    holding0: {},
    holding1: {},
    holding2: {},
    profit0: {},
  }
  globalThis.document = { getElementById: (id) => nodes[id] }
  t.after(() => delete globalThis.document)
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'))
  return nodes
}

test('paper and wallet snapshots reprice in place, expire and recover without refreshing balances', (t) => {
  const nodes = portfolio(t)
  const quotes = { USD: { price: 0.99, tickTime: Date.now() }, SOL: { price: 123 } }
  const mark = (s) => fresh(quotes[s])
  const paper = paperHoldings({ USD: 10, SOL: 2 }, (s) => quotes[s])
  assert.doesNotMatch(holdingRows(paper), /P&L/)
  assert.match(holdingRows(paper), />2 SOL</)
  const btc = paperHoldings({ BTC: 0.02956205 }, () => undefined)
  assert.match(holdingRows(btc), />0\.02956205 BTC</)
  updateHoldings(paper)
  assert.equal(nodes.holding0.textContent, '$10.00')
  assert.equal(nodes.holding1.textContent, 'Saved · $246.00')
  assert.equal(nodes.portfolioLabel.textContent, 'Saved estimate')
  assert.equal(nodes.portfolioTotal.textContent, '$256.00')
  delete quotes.SOL
  updateHoldings()
  assert.equal(nodes.holding1.textContent, 'Unavailable')
  assert.equal(nodes.portfolioTotal.textContent, 'Unavailable')
  quotes.SOL = { price: 50, tickTime: Date.now() }
  updateHoldings()
  assert.equal(nodes.holding1.textContent, '$100.00')
  assert.equal(nodes.portfolioLabel.textContent, 'Estimated value')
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
  assert.equal(nodes.holding0.textContent, 'Unavailable')
  assert.equal(nodes.profit0.textContent, '—')
  assert.equal(nodes.portfolioTotal.textContent, 'Unavailable')
  quotes.SOL = { price: 40, tickTime: Date.now() }
  updateHoldings()
  assert.equal(nodes.profit0.textContent, '-$10.00')
  assert.equal(nodes.portfolioTotal.textContent, '$89.90')

  nodes.portfolioTotal = { textContent: 'Balances unavailable' }
  updateHoldings()
  assert.equal(nodes.portfolioTotal.textContent, 'Balances unavailable')
})

test('paper totals wait for every nonzero holding, even when prices arrive out of order', (t) => {
  const nodes = portfolio(t)
  const quotes = {}
  const paper = paperHoldings({ USD: 20, SOL: 3, ETH: 1, BTC: 0 }, (s) => quotes[s])
  updateHoldings(paper)
  assert.equal(nodes.portfolioTotal.textContent, 'Unavailable')
  quotes.ETH = { price: 1500 }
  updateHoldings()
  assert.equal(nodes.holding2.textContent, 'Saved · $1,500.00')
  assert.equal(nodes.portfolioTotal.textContent, 'Unavailable')
  quotes.SOL = { price: 60, tickTime: Date.now() }
  updateHoldings()
  assert.equal(nodes.portfolioLabel.textContent, 'Saved estimate')
  assert.equal(nodes.portfolioTotal.textContent, '$1,700.00')
  quotes.ETH = { price: 1550, tickTime: Date.now() }
  updateHoldings()
  assert.equal(nodes.portfolioLabel.textContent, 'Estimated value')
  assert.equal(nodes.portfolioTotal.textContent, '$1,750.00')
})
