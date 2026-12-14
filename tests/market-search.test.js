import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assets, symbols } from '../src/market/assets.ts'

test('market search ranks symbols and names, matching addresses only in full and case', async (t) => {
  globalThis.window = { addEventListener() {} }
  globalThis.document = {
    addEventListener() {},
    querySelector() {},
    getElementById: () => ({ querySelector() {} }),
  }
  t.after(() => {
    delete globalThis.document
    delete globalThis.window
  })
  const { matchingMarkets } = await import('../src/ui/watchlist.ts')
  assert.deepEqual(matchingMarkets('  '), symbols)
  assert.equal(matchingMarkets(' h ')[0], 'HNT')
  assert.deepEqual(matchingMarkets('j'), ['JUP', 'JTO'])
  assert.deepEqual(matchingMarkets('Bitcoin'), ['BTC'])
  assert.deepEqual(matchingMarkets('$eTh'), ['ETH'])
  assert.deepEqual(matchingMarkets('sol/USD'), ['SOL'])
  assert.deepEqual(matchingMarkets('1111'), [])
  assert.deepEqual(matchingMarkets(assets.BTC.mint), ['BTC'])
  assert.deepEqual(matchingMarkets(assets.BTC.mint.toLowerCase()), [])
})
