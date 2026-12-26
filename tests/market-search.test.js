import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assetName, assets, listed, priceNote } from '../src/market/assets.ts'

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
  assert.deepEqual(matchingMarkets('  '), listed)
  assert.deepEqual(matchingMarkets('BONK'), [])
  assert.equal(matchingMarkets(' r ')[0], 'RAY')
  assert.equal(matchingMarkets('j')[0], 'JUP')
  assert.deepEqual(matchingMarkets('Bitcoin'), ['BTC'])
  assert.deepEqual(matchingMarkets('nvidia'), ['NVDA'])
  // Several issuers sell the same stock. List each once, under its own ticker.
  assert.equal(new Set(listed.map(assetName)).size, listed.length)
  assert.deepEqual(matchingMarkets('$eTh'), ['ETH'])
  assert.deepEqual(matchingMarkets('sol/USD'), ['SOL'])
  assert.deepEqual(matchingMarkets('1111'), [])
  assert.deepEqual(matchingMarkets(assets.BTC.mint), ['BTC'])
  assert.deepEqual(matchingMarkets(assets.BTC.mint.toLowerCase()), [])
})

test('a price says what it is of, and when it is only for practice', () => {
  assert.equal(priceNote('SOL', true), '')
  assert.equal(priceNote('BTC', true), 'Portal WBTC')
  assert.equal(priceNote('NVDA', true), 'xStocks · Paper only')
  assert.equal(priceNote('PUMP', true), 'Paper only')
  assert.equal(priceNote('NVDA', false), 'xStocks')
})
