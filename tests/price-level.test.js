import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getOrder, liveOrder, watchQuote } from '../src/trading/orders.ts'

test('sale minimum uses the exact size and cash mark, only with a valid ExactIn threshold', async (t) => {
  const order = liveOrder('SOL', false, '100', 50, 0.99)
  const quote = {
    inputMint: order.inputMint,
    outputMint: order.outputMint,
    inAmount: '2000000000',
    outAmount: '100000000',
    swapMode: 'ExactIn',
    otherAmountThreshold: '99000000',
    minimum: 1000,
  }
  let response = quote
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(new URL(url).searchParams.get('amount'), quote.inAmount)
    return Response.json(response)
  })
  const ready = Promise.withResolvers()
  const stop = watchQuote(() => order, ready.resolve)
  t.after(stop)
  const preview = await ready.promise
  assert.equal(preview.value, 99)
  assert.equal(preview.minimum, 98.01)
  stop()
  for (const changes of [
    { otherAmountThreshold: undefined },
    { otherAmountThreshold: '0' },
    { otherAmountThreshold: '100000001' },
    { otherAmountThreshold: 1 },
    { swapMode: undefined },
  ]) {
    response = { ...quote, ...changes }
    const indicative = await getOrder(order)
    assert.equal(indicative.value, 99)
    assert.equal(indicative.otherAmountThreshold, undefined)
  }
})

// Bind the actual ticket, alert dialog and keypad to the same nodes across mode changes.
function page(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nodes = new Map()
  function get(id) {
    if (!nodes.has(id)) {
      const attributes = new Map()
      nodes.set(
        id,
        Object.assign(new EventTarget(), {
          dataset: {},
          value: '',
          classList: { toggle() {}, add() {}, remove() {} },
          firstChild: { nodeType: 3 },
          parentElement: { classList: { toggle() {} } },
          getAttribute: (name) => attributes.get(name),
          setAttribute: (name, value) => attributes.set(name, value),
          querySelector() {},
          querySelectorAll: () => (id === 'presets' ? [] : [get(id + '-0'), get(id + '-1')]),
          getAnimations: () => [],
          showModal() {
            this.open = true
          },
          close() {
            this.open = false
            this.dispatchEvent(new Event('close'))
          },
          blur() {},
        }),
      )
    }
    return nodes.get(id)
  }
  Object.defineProperty(get('content'), 'innerHTML', {
    set(html) {
      const waiting = html.match(/data-symbol="([^"]+)" data-level="([^"]*)"/)
      get('waitingAlert').dataset = waiting ? { symbol: waiting[1], level: waiting[2] } : {}
      get('target').value = html.match(/id="target"[^>]*value="([^"]+)"/)?.[1] ?? ''
    },
  })
  const saved = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() {
        return saved.size
      },
      key: (i) => [...saved.keys()][i],
      getItem: (key) => saved.get(key),
      setItem: (key, value) => saved.set(key, value),
    },
  })
  const globals = {
    document: Object.assign(new EventTarget(), { getElementById: get, querySelector: () => null }),
    window: new EventTarget(),
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    ResizeObserver: class {
      observe() {}
    },
    Node: { TEXT_NODE: 3 },
  }
  Object.assign(globalThis, globals)
  t.after(() => {
    for (const k of Object.keys(globals)) delete globalThis[k]
    delete globalThis.localStorage
  })
  return { get, saved }
}

test('chart levels survive saved prices and prefill only the current mode, without trading', async (t) => {
  const { get, saved } = page(t)
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'))
  const { bindTicket } = await import('../src/ui/ticket.ts')
  const chart = { sym: 'BONK', opts: {}, bars: [] }
  const market = { symbol: chart.sym, quotes: { BONK: { price: 0.00001234 } } }
  const ticket = bindTicket(chart, market)
  const { default: pricing } = await import('../src/trading/size.ts')
  const sale = {
    expires: Date.now() + 5000,
    value: 99,
    minimum: 98.01,
    network: 0.01,
    net: 98.99,
    difference: -1.01,
    fill: 0.00001234,
  }
  pricing.display(chart, sale, false, false)
  assert.equal(get('get').textContent, '$99.00')
  assert.equal(get('minimum').textContent, '$98.01')
  assert.match(get('difference').textContent, /After costs \$98.99/)
  pricing.display(chart, { ...sale, expires: 0 }, false, false)
  assert.equal(get('get').textContent, '—')
  assert.equal(get('minimum').textContent, '—')

  const level = 0.000012345
  await ticket.alertAt(level)
  assert.equal(get('waitingAlert').dataset.symbol, 'BONK')
  assert.equal(get('target').value, '')
  market.quotes.BONK.tickTime = Date.now()
  ticket.poll()
  assert.equal(get('target').value, '0.000012345')
  assert.equal(saved.size, 0)
  get('createAlert').onclick()
  assert.deepEqual(JSON.parse(saved.get('wyklo:alerts')), [{ s: 'BONK', target: level, above: true }])

  ticket.orderAt(level, false)
  assert.equal(get('kind').getAttribute('aria-label'), 'Limit order type')
  assert.equal(get('limit').value, '0.000012345')
  assert.equal(get('side-1').getAttribute('aria-pressed'), 'true')
  assert.equal(get('keypad').getAttribute('aria-label'), 'Amount keypad')
  get('amount').value = '11'
  ticket.orderAt(1, true)
  assert.equal(get('amount').value, '11')
  assert.equal(get('limit').value, '0.000012345')

  get('mode-1').onclick()
  await t.waitFor(() => assert.equal(get('submit').disabled, false))
  get('tradePanel').close()
  chart.sym = market.symbol = 'BTC'
  ticket.switchMarket('BTC')
  ticket.orderAt(45321.005, true)
  assert.equal(get('mode-1').getAttribute('aria-pressed'), 'true')
  assert.equal(get('kind').getAttribute('aria-label'), 'Price trigger order type')
  assert.equal(get('limit').value, '45321.01')
  assert.equal(get('submit').textContent, 'Review price trigger')
  assert.equal(get('amount').value, '')
  assert.equal(saved.size, 1)

  get('tradePanel').close()
  const pending = 'wyklo:execution:' + '1'.repeat(32)
  saved.set(pending, JSON.stringify({ id: 'uncertain', at: Date.now() }))
  ticket.orderAt(98765, false)
  assert.equal(get('submit').textContent, 'Check previous order')
  assert.equal(network.mock.callCount(), 0)
})
