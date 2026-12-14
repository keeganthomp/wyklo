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
  const viewport = { matches: true, addEventListener() {} }
  const globals = {
    document: Object.assign(new EventTarget(), { getElementById: get, querySelector: () => null }),
    window: new EventTarget(),
    matchMedia: () => viewport,
    Node: { TEXT_NODE: 3 },
  }
  Object.assign(globalThis, globals)
  t.after(() => {
    for (const k of Object.keys(globals)) delete globalThis[k]
    delete globalThis.localStorage
  })
  return { get, saved, viewport }
}

test('ticket prices, chart levels and alerts across modes, without trading', async (t) => {
  const { get, saved, viewport } = page(t)
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'))
  const { bindTicket } = await import('../src/ui/ticket.ts')
  const chart = { sym: 'BONK', opts: {}, bars: [] }
  const market = { symbol: chart.sym, quotes: { BONK: { price: 0.00001234 } } }
  saved.set('wyklo:account', JSON.stringify({ funds: { BONK: 1e6 }, orders: [], history: [] }))
  const ticket = bindTicket(chart, market)
  saved.delete('wyklo:account')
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

  await t.test('all four tabs use the sheet presenter and nested prompts stay independent', async () => {
    const { bindWatchlist } = await import('../src/ui/watchlist.ts')
    const { dismiss, modal } = await import('../src/ui/dialogs.ts')
    saved.set('wyklo:watch', '[]')
    bindWatchlist(market, () => {})
    saved.delete('wyklo:watch')
    for (const [button, id, sheet] of [
      ['mobileWatch', 'watchPanel', 'watchlist'],
      ['mobileBuy', 'tradePanel', 'trade'],
      ['mobileSell', 'tradePanel', 'trade'],
      ['mobilePortfolio', 'dialog', 'portfolio'],
    ]) {
      const panel = get(id)
      panel.scrollTop = 90
      get(button).onclick()
      assert.ok(panel.open)
      assert.equal(panel.dataset.sheet, sheet)
      assert.equal(panel.scrollTop, 0)
      if (id !== 'dialog') {
        modal('Choose', '')
        assert.equal(get('dialog').dataset.sheet, undefined)
        await dismiss(get('dialog'))
        assert.ok(panel.open)
      }
      const cancel = new Event('cancel', { cancelable: true })
      panel.oncancel(cancel)
      assert.ok(cancel.defaultPrevented)
      assert.equal(panel.open, false)
    }
    modal('Alert', '')
    assert.equal(get('dialog').dataset.sheet, undefined)
    await dismiss(get('dialog'))
  })

  function tick(price) {
    market.quotes.BONK = { price, tickTime: Date.now() }
    ticket.checkTick('BONK', price)
  }
  await t.test(
    'mobile price follows ticks independently of pending and active estimates',
    async (sheet) => {
      let publish
      const watcher = sheet.mock.method(pricing, 'watchQuote', (_, callback) => {
        publish = callback
        return () => {}
      })
      get('mobileSell').onclick()
      assert.equal(get('orderPrice').textContent, '$0.000012340 · Saved')
      get('balance').onclick()
      await sheet.waitFor(() => assert.ok(publish))
      tick(0.0000125)
      assert.equal(get('orderPrice').textContent, '$0.000012500 · BONK')
      assert.equal(get('fillPrice').textContent, 'Pricing…')
      const estimate = { ...sale, order: { mark: 0.0000124 } }
      publish(estimate)
      assert.equal(get('orderPrice').textContent, '$0.000012500 · BONK')
      tick(0.0000126)
      assert.equal(get('orderPrice').textContent, '$0.000012600 · BONK')
      market.quotes.BONK.tickTime -= 60000
      ticket.poll()
      assert.equal(get('orderPrice').textContent, '$0.000012600 · Saved')
      assert.equal(get('fillPrice').textContent, '$0.000012340')
      assert.equal(get('amount').value, '12.40')
      assert.equal(watcher.mock.callCount(), 1)

      get('side-0').onclick()
      get('mode-1').onclick()
      await sheet.waitFor(() => assert.equal(get('submit').disabled, false))
      get('amount').value = '11.00'
      get('amount').oninput()
      publish(estimate)
      tick(0.0000127)
      assert.equal(get('orderPrice').textContent, '$0.000012700 · BONK')
      delete market.quotes.BONK
      ticket.poll()
      assert.equal(get('orderPrice').textContent, '— · BONK')
      viewport.matches = false
      tick(0.0000128)
      ticket.poll()
      assert.equal(get('orderPrice').textContent, '$0.000012400 · BONK')
      assert.equal(get('fillPrice').textContent, '$0.000012340')
      assert.equal(get('amount').value, '11.00')
      assert.equal(watcher.mock.callCount(), 2)
      viewport.matches = true
      get('mode-0').onclick()
      get('tradePanel').close()
      market.quotes.BONK = { price: 0.00001234 }
    },
  )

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
  tick(0.0000123)
  assert.equal(get('orderPrice').textContent, '$0.000012300 · BONK')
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
