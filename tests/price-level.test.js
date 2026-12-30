import { IDBFactory } from 'fake-indexeddb'
import { AlertStore } from '../src/ui/alert-book.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getOrder, liveOrder, watchQuote } from '../src/trading/orders.ts'

test('sale minimum uses the exact size, only with a valid ExactIn threshold', async (t) => {
  const order = liveOrder('SOL', false, '100', 50)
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
  assert.equal(preview.value, 100)
  assert.equal(preview.minimum, 99)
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
    assert.equal(indicative.value, 100)
    assert.equal(indicative.otherAmountThreshold, undefined)
  }
})

// Bind the actual ticket, alert dialog and keypad to the same nodes across mode changes.
function page(t) {
  // The build sets this.
  globalThis.__INSTANT__ = false
  t.after(() => delete globalThis.__INSTANT__)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const nodes = new Map()
  function get(id) {
    if (!nodes.has(id)) {
      const attributes = new Map()
      nodes.set(
        id,
        Object.assign(new EventTarget(), {
          dataset: {},
          style: { setProperty() {} },
          hidden: id === 'limitLabel',
          value: '',
          classList: { toggle() {}, add() {}, remove() {} },
          before: t.mock.fn(),
          prepend() {},
          after: t.mock.fn(),
          firstChild: { nodeType: 3 },
          parentElement: { classList: { toggle() {} } },
          hasAttribute: (name) => attributes.has(name),
          getAttribute: (name) => attributes.get(name),
          setAttribute: (name, value) => attributes.set(name, value),
          removeAttribute: (name) => attributes.delete(name),
          toggleAttribute: (name, on) => (on ? attributes.set(name, '') : attributes.delete(name)),
          querySelector: (selector) => (selector === 'span' ? get(id + '-span') : undefined),
          querySelectorAll: () =>
            id === 'presets'
              ? [25, 50, 75, 100].map((n) =>
                  Object.assign(get('preset' + n), { textContent: n === 100 ? 'Max' : n + '%' }),
                )
              : [get(id + '-0'), get(id + '-1')],
          getAnimations: () => [],
          showModal() {
            this.open = true
          },
          close() {
            this.open = false
            this.dispatchEvent(new Event('close'))
          },
          blur() {},
          select() {},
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
      const choices = [...html.matchAll(/data-id="([^"]+)"/g)].map(([, id]) => {
        const button = get('choice-' + id)
        button.dataset.id = id
        return button
      })
      get('content').querySelectorAll = (selector) => (selector === 'button[data-id]' ? choices : [])
    },
  })
  const saved = new Map()
  globalThis.indexedDB = new IDBFactory()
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
  const wide = Object.assign(new EventTarget(), { matches: false })
  const globals = {
    document: Object.assign(new EventTarget(), {
      createElement: get,
      head: { append() {} },
      getElementById: get,
      querySelector: () => null,
    }),
    window: new EventTarget(),
    matchMedia: (query) => (query.includes('1200px') ? wide : viewport),
    Node: { TEXT_NODE: 3 },
    ResizeObserver: class {
      observe() {}
    },
  }
  Object.assign(globalThis, globals)
  t.after(() => {
    for (const k of Object.keys(globals)) delete globalThis[k]
    delete globalThis.localStorage
    delete globalThis.indexedDB
  })
  return { get, saved, viewport, wide }
}

test('the price bar switches edges once per crossing and respects reduced motion', async (t) => {
  const { get, viewport } = page(t)
  const { bindLevels } = await import('../src/ui/levels.ts')
  const bar = get('levelActions')
  bar.animate = t.mock.fn()
  const toggle = t.mock.method(bar.classList, 'toggle')
  let y = 370
  const chart = { sym: 'SOL', h: 410, pinned: [1000, 55.123], y: () => y }
  const levels = bindLevels(chart, {})
  viewport.matches = false
  bar.offsetWidth = 0
  levels.show()
  assert.equal(bar.animate.mock.callCount(), 0)
  assert.equal(bar.inert, false)
  bar.offsetWidth = 253
  for (y of [375, 230, 30, 35, 220]) levels.position()
  assert.equal(bar.animate.mock.callCount(), 1)
  viewport.matches = true
  y = 380
  levels.position()
  assert.equal(bar.animate.mock.callCount(), 1)
  assert.deepEqual(
    toggle.mock.calls.filter((c) => c.arguments[0] === 'high').map((c) => c.arguments[1]),
    [true, false, true],
  )
  chart.pinned = null
  levels.show()
  assert.equal(bar.inert, true)
  assert.equal(bar.hidden, true)
})

test('a selected line reads its visit, toggles its alert and hides during a drag', async (t) => {
  const { get } = page(t)
  const { bindLevels } = await import('../src/ui/levels.ts')
  get('levelStory').children = [get('words'), get('when')]
  const line = { kind: 'horizontal', points: [[1, 60]], key: 'mine' }
  const visit = { index: 5, time: 86400 * 365 + 3600, above: true, place: 'above', outcome: 'held' }
  const chart = {
    sym: 'SOL',
    opts: {},
    bars: Array(100),
    h: 410,
    first: 50,
    last: 99,
    visible: 50,
    y: () => 100,
    selection: { line, anchor: null, moving: false },
    chosenVisit: visit,
    showVisit: t.mock.fn(),
  }
  let set = false
  const ticket = { hasAlert: () => set, toggleAlert: t.mock.fn(async () => (set = !set)) }
  const levels = bindLevels(chart, ticket)
  levels.show()
  assert.equal(get('levelActions').hidden, false)
  assert.equal(get('words').textContent, 'Held above')
  assert.equal(get('levelStory').dataset.away, 'before')
  get('levelStory').onclick()
  assert.equal(chart.showVisit.mock.callCount(), 1)

  assert.equal(get('levelAlert').ariaPressed, 'false')
  await get('levelAlert').onclick()
  // The change to the alert repaints the chart, which refreshes the tray.
  levels.position()
  assert.deepEqual(ticket.toggleAlert.mock.calls[0].arguments, ['mine', 60])
  assert.equal(get('levelAlert').ariaPressed, 'true')

  chart.selection.moving = true
  levels.show()
  assert.equal(get('levelActions').hidden, true)
})

test('ticket prices, chart levels and alerts across modes, without trading', async (t) => {
  const { get, saved, viewport, wide } = page(t)
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'))
  const { bindTicket } = await import('../src/ui/ticket.ts')
  const chart = { sym: 'BONK', opts: {}, bars: [], render: t.mock.fn() }
  const market = { symbol: chart.sym, quotes: { BONK: { price: 0.00001234 } }, prepare: async () => {} }
  saved.set('wyklo:account', JSON.stringify({ funds: { BONK: 1e6 }, orders: [], history: [] }))
  const ticket = bindTicket(chart, market)
  saved.delete('wyklo:account')
  // Remembering the mode is the one thing that switching it may save.
  const written = () => [...saved.keys()].filter((key) => key !== 'wyklo:live').length
  const { default: pricing } = await import('../src/ui/pricing.ts')
  const sale = {
    expires: Date.now() + 5000,
    value: 99,
    minimum: 98.01,
    network: 0.01,
    net: 98.99,
    difference: -1.01,
    fill: 0.00001234,
  }
  pricing.display(chart, sale, false)
  assert.equal(get('get').textContent, '$99.00')
  assert.equal(get('minimum').textContent, '$98.01')
  assert.match(get('difference').textContent, /After costs \$98.99/)
  // Costs show only when the quote names them, and a purchase says how much of the asset comes back.
  assert.equal(get('network').textContent, '$0.01')
  assert.equal(get('swapFeeRow').hidden, true)
  const purchase = { ...sale, network: NaN, feeBps: 10, order: { mark: 0.00001 } }
  pricing.display(chart, purchase, true)
  assert.equal(get('minimum').textContent, '9,801,000 BONK')
  assert.equal(get('swapFee').textContent, '0.1%')
  assert.equal(get('swapFeeRow').hidden, false)
  assert.equal(get('networkRow').hidden, true)
  pricing.display(chart, { ...sale, expires: 0 }, false)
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
        assert.equal(get('dialog').dataset.sheet, 'menu')
        await dismiss(get('dialog'))
        assert.ok(panel.open)
      }
      const cancel = new Event('cancel', { cancelable: true })
      panel.oncancel(cancel)
      assert.ok(cancel.defaultPrevented)
      assert.equal(panel.open, false)
    }
    modal('Alert', '')
    assert.equal(get('dialog').dataset.sheet, 'menu')
    await dismiss(get('dialog'))
  })

  function tick(price) {
    market.quotes.BONK = { price, tickTime: Date.now() }
    ticket.checkTick('BONK', price)
  }
  function enter(id, value) {
    get(id).value = value
    get(id).oninput()
  }
  await t.test('desktop and mobile portfolios reprice without replacing the open dialog', () => {
    for (const mobile of [false, true]) {
      viewport.matches = mobile
      get(mobile ? 'mobilePortfolio' : 'portfolio').onclick()
      assert.equal(get('portfolioLabel').textContent, 'Saved estimate')
      assert.equal(get('holding0').textContent, 'Saved · $12.34')
      const reset = get('reset').onclick
      get('content').scrollTop = 80
      document.activeElement = get('reset')
      tick(0.0000125)
      ticket.poll()
      assert.equal(get('portfolioLabel').textContent, 'Estimated value')
      assert.equal(get('holding0').textContent, '$12.50')
      assert.equal(get('portfolioTotal').textContent, '$12.50')
      market.quotes.BONK.tickTime -= 16000
      ticket.poll()
      assert.equal(get('portfolioLabel').textContent, 'Saved estimate')
      assert.equal(get('reset').onclick, reset)
      assert.equal(get('content').scrollTop, 80)
      assert.equal(document.activeElement, get('reset'))
      get('dialog').close()
      document.activeElement = null
      market.quotes.BONK = { price: 0.00001234 }
    }
    assert.equal(network.mock.callCount(), 0)
  })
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
      assert.equal(get('orderPrice').textContent, '$0.000012500')
      assert.equal(get('fillLabel').textContent, 'Saved price')
      assert.equal(get('fillPrice').textContent, '$0.000012340')
      const estimate = { ...sale, order: { mark: 0.0000124 } }
      publish(estimate)
      assert.equal(get('orderPrice').textContent, '$0.000012500')
      tick(0.0000126)
      assert.equal(get('orderPrice').textContent, '$0.000012600')
      market.quotes.BONK.tickTime -= 60000
      ticket.poll()
      assert.equal(get('orderPrice').textContent, '$0.000012600 · Saved')
      assert.equal(get('fillPrice').textContent, '$0.000012340')
      assert.equal(get('amount').value, '12.40')
      assert.equal(watcher.mock.callCount(), 1)

      get('side-0').onclick()
      get('mode').onclick()
      await sheet.waitFor(() => assert.equal(get('submitLabel').textContent, 'Connect wallet'))
      assert.equal(get('unitEstimate').textContent, '')
      assert.match(get('amountHint').textContent, /stays in your wallet/)
      // Nothing is priced for a wallet that isn't there.
      enter('amount', '11.00')
      tick(0.0000127)
      assert.equal(get('orderPrice').textContent, '$0.000012700')
      delete market.quotes.BONK
      ticket.poll()
      assert.equal(get('orderPrice').textContent, '—')
      assert.equal(get('amount').value, '11.00')
      assert.equal(watcher.mock.callCount(), 1)
      viewport.matches = true
      get('mode').onclick()
      get('tradePanel').close()
      market.quotes.BONK = { price: 0.00001234 }
    },
  )

  await t.test(
    'stale pins cancel and 1,200 draft cycles preserve side and precision without submitting',
    async () => {
      chart.h = 410
      chart.y = () => 50
      const { bindLevels } = await import('../src/ui/levels.ts')
      const levels = bindLevels(chart, ticket)
      chart.unpin = () => {
        chart.pinned = null
        levels.show()
      }
      chart.pinned = [1000, 0.000012345]
      levels.show()
      const pending = get('levelAlert').onclick()
      chart.el = { focus: () => (document.activeElement = chart.el) }
      document.activeElement = get('levelClose')
      get('levelActions').contains = (el) => el === get('levelClose')
      get('chartReadout').textContent = 'Previous candle'
      get('levelClose').onclick()
      await pending
      assert.equal(document.activeElement, chart.el)
      assert.equal(get('chartReadout').textContent, '')
      assert.equal(get('levelActions').hidden, true)
      assert.equal(!!get('dialog').open, false)
      assert.equal(written(), 0)

      chart.pinned = [2000, 0.000012345]
      levels.show()
      await get('levelAlert').onclick()
      assert.equal(get('waitingAlert').dataset.symbol, 'BONK')
      assert.equal(get('dialog').dataset.sheet, 'alert')
      assert.equal(get('target').value, '0.000012345')
      tick(0.0000124)
      ticket.poll()
      assert.equal(get('dialog').dataset.sheet, 'alert')
      assert.equal(get('target').value, '0.000012345')
      get('dialog').close()
      chart.unpin()

      chart.pinned = [2200, 0.000012345]
      get('mobileBuy').onclick()
      get('mode').onclick()
      assert.equal(get('limitLabel').hidden, true)
      assert.equal(get('limit').value, '')
      get('mode').onclick()
      get('tradePanel').open = false
      chart.pinned = [2300, 0.000012346]
      get('mobileSell').onclick()
      get('tradePanel').dispatchEvent(new Event('close'))
      assert.equal(get('limit').value, '0.000012346')
      get('tradePanel').close()
      chart.unpin()
      assert.equal(get('limitLabel').hidden, true)
      assert.equal(get('limit').value, '')

      // Reuse the same listeners, ticket, alert module and underlying nodes.
      for (let i = 0; i < 1200; i++) {
        const text = (0.000012 + i * 1e-9).toFixed(9)
        const pin = (chart.pinned = [3000 + i, Number(text)])
        levels.show()
        assert.equal(get('levelPrice').textContent, '$' + text)
        assert.equal(get('levelActions').hidden, false)
        assert.equal(get('levelActions').inert, false)
        if (i % 3 === 2) {
          await get('levelAlert').onclick()
          assert.equal(get('target').value, text)
          get('dialog').close()
        } else {
          const buy = i % 3 === 0
          const side = buy ? 'Buy' : 'Sell'
          get((i % 2 ? 'mobile' : 'level') + side).onclick()
          assert.equal(get('tradePanel').open, true)
          assert.equal(get('limit').value, text)
          assert.equal(get('amount').value, '')
          assert.equal(get('side-' + (buy ? 0 : 1)).getAttribute('aria-pressed'), 'true')
          enter('amount', '9.10')
          tick(0.0000125 + i * 1e-9)
          ticket.poll()
          get(buy ? 'levelSell' : 'levelBuy').onclick()
          assert.equal(get('limit').value, text)
          assert.equal(get('amount').value, '9.10')
          get('tradePanel').close()
        }
        assert.equal(chart.pinned, pin)
        get('levelClose').onclick()
        get('levelBuy').onclick()
        assert.equal(get('levelActions').hidden, true)
        assert.equal(get('levelActions').inert, true)
        assert.equal(get('tradePanel').open, false)
        assert.equal(get('dialog').open, false)
      }
      assert.equal(get('limitLabel').hidden, true)
      assert.equal(get('limit').value, '')
      assert.equal(written(), 0)
      assert.equal(network.mock.callCount(), 0)
      market.quotes.BONK = { price: 0.00001234 }
    },
  )

  await t.test(
    'drawing handles support explicit alerts without opening or pricing an order',
    async () => {
      const level = 0.000012345
      chart.selection = {
        line: {
          kind: 'rect',
          points: [
            [10, 0.000022222],
            [20, level],
          ],
        },
        anchor: { x: 0, y: 1 },
        moving: false,
      }
      const pending = get('alerts').onclick()
      chart.selection = { ...chart.selection }
      await pending
      assert.ok(!get('dialog').open, 'a replacement selection cancels the pending alert')
      await get('alerts').onclick()
      assert.equal(get('dialog').dataset.sheet, 'alert')
      assert.equal(get('target').value, '0.000012345')
      get('dialog').close()
      for (const button of ['levelBuy', 'levelSell', 'levelAlert']) {
        await get(button).onclick()
        assert.ok(!get('dialog').open)
        assert.ok(!get('tradePanel').open)
      }
      for (const button of ['buyNow', 'sellNow', 'mobileBuy', 'mobileSell']) {
        get(button).onclick()
        assert.ok(get('tradePanel').open)
        assert.equal(get('amount').value, '')
        assert.equal(get('limit').value, '')
        assert.equal(get('limitLabel').hidden, true)
        const buy = /buy/i.test(button)
        assert.equal(get(buy ? 'side-0' : 'side-1').getAttribute('aria-pressed'), 'true')
        get('mode').onclick()
        assert.equal(get('limitLabel').hidden, true)
        assert.equal(get('limit').value, '')
        get('mode').onclick()
        get('tradePanel').close()
        assert.equal(get('limitLabel').hidden, true)
        assert.equal(get('limit').value, '')
      }
      chart.selection.moving = true
      get('levelBuy').onclick()
      assert.ok(!get('tradePanel').open)
      chart.selection.moving = false
      chart.selection.anchor = null
      get('levelSell').onclick()
      assert.ok(!get('tradePanel').open)
      chart.selection = undefined
      assert.equal(written(), 0)
      assert.equal(network.mock.callCount(), 0)
    },
  )

  await t.test(
    'shared prices open a fresh private Paper limit and never switch trading modes',
    async (sheet) => {
      const shareTrade = sheet.mock.fn()
      chart.room = { shareTrade }
      const panel = get('tradePanel')
      const level = 0.000012345
      for (const invalid of [0, -1, Infinity, NaN, 1e-12]) {
        ticket.sharedDraft(invalid)
        assert.equal(panel.open, false)
      }
      chart.sym = 'BTC'
      ticket.sharedDraft(level)
      assert.equal(panel.open, false)
      chart.sym = 'BONK'

      ticket.orderAt(0.000015, false)
      get('preset100').onclick()
      assert.notEqual(get('amount').value, '')
      panel.close()
      ticket.sharedDraft(level)
      assert.equal(panel.open, true)
      assert.equal(get('limitLabel').hidden, false)
      assert.equal(get('limit').value, '0.000012345')
      assert.equal(get('side-0').getAttribute('aria-pressed'), 'true')
      assert.equal(get('preset100').getAttribute('aria-pressed'), 'false')
      assert.equal(get('amount').value, '')
      assert.equal(get('submit').disabled, true)
      enter('amount', '2.00')
      ticket.sharedDraft(0.000011)
      assert.equal(get('limit').value, '0.000012345')
      assert.equal(get('amount').value, '2.00')

      get('mode').onclick()
      await new Promise(setImmediate)
      panel.close()
      ticket.sharedDraft(level)
      assert.equal(panel.open, false)
      assert.match(get('mode').getAttribute('aria-label'), /^Live/)
      assert.match(get('toast').textContent, /Switch to Paper/)
      assert.equal(shareTrade.mock.callCount(), 0)
      assert.equal(written(), 0)
      assert.equal(network.mock.callCount(), 0)
      get('mode').onclick()
      delete chart.room
    },
  )

  const level = 0.000012345
  await ticket.alertAt(level)
  assert.equal(get('waitingAlert').dataset.symbol, 'BONK')
  assert.equal(get('target').value, '')
  market.quotes.BONK.tickTime = Date.now()
  ticket.poll()
  assert.equal(get('target').value, '0.000012345')
  assert.equal(written(), 0)
  await get('createAlert').onclick()
  const persisted = new AlertStore()
  await persisted.reload()
  const first = persisted.book.active[0]
  assert.ok(first.id)
  assert.deepEqual(persisted.book.active, [
    { id: first.id, waiting: false, s: 'BONK', target: level, above: true },
  ])

  ticket.orderAt(level, false)
  assert.equal(get('limitLabel').hidden, false)
  assert.equal(get('limit').value, '0.000012345')
  assert.equal(get('side-1').getAttribute('aria-pressed'), 'true')
  assert.equal(get('keypad').getAttribute('aria-label'), 'Amount keypad')
  get('amount').value = '11'
  ticket.orderAt(1, true)
  tick(0.0000123)
  assert.equal(get('orderPrice').textContent, '$0.000012300')
  assert.equal(get('amount').value, '11')
  assert.equal(get('limit').value, '0.000012345')

  get('mode').onclick()
  await t.waitFor(() => assert.equal(get('submit').disabled, false))
  get('tradePanel').close()
  chart.sym = market.symbol = 'BTC'
  ticket.switchMarket('BTC')
  ticket.orderAt(45321.005, true)
  assert.match(get('mode').getAttribute('aria-label'), /^Live/)
  assert.equal(get('tradePanel').open, true)
  assert.equal(get('limit').value, '45,321.01')
  assert.equal(written(), 1)

  get('tradePanel').close()
  market.quotes.BTC = { price: 47000, tickTime: Date.now() }
  chart.pinned = [4000, 47500.005]
  await get('levelAlert').onclick()
  assert.equal(get('target').value, '47,500.01')
  market.quotes.BTC.tickTime -= 60000
  await get('createAlert').onclick()
  assert.equal(get('dialog').open, true)
  await persisted.reload()
  assert.equal(persisted.book.active.length, 1)
  market.quotes.BTC = { price: 48000, tickTime: Date.now() }
  await get('createAlert').onclick()
  await persisted.reload()
  assert.deepEqual(persisted.book.active.at(-1), {
    id: persisted.book.active[1].id,
    waiting: false,
    s: 'BTC',
    target: 47500.01,
    above: false,
  })
  assert.equal(network.mock.callCount(), 0)

  const storedAccount = () => JSON.parse(saved.get('wyklo:account'))
  await t.test('Paper order shortcuts follow fills and cancel only the selected order', () => {
    chart.unpin()
    get('mode').onclick()
    chart.sym = market.symbol = 'BONK'
    ticket.switchMarket('BONK')
    tick(0.000012)
    function counts(n) {
      for (const id of ['openOrders', 'orders']) {
        assert.equal(get(id).hidden, !n)
        if (n) assert.equal(get(id).textContent, n === 1 ? '1 open order' : n + ' open orders')
      }
    }
    function sellAt(target) {
      ticket.orderAt(target, false)
      enter('amount', '2')
      get('submit').onclick()
      assert.equal(get('tradePanel').open, false)
    }
    function open(id) {
      get(id).onclick()
      assert.equal(get('dialog').open, true)
      assert.equal(get('title').textContent, 'Open orders')
      assert.equal(get('dialog').dataset.sheet, 'orders')
    }
    counts(0)
    const button = get('openOrders')
    assert.equal(get('status').after.mock.calls.at(-1).arguments[0], button)
    sellAt(0.00002)
    counts(1)
    wide.matches = true
    wide.dispatchEvent(new Event('change'))
    assert.equal(get('actions').before.mock.calls.at(-1).arguments[0], button)
    counts(1)
    sellAt(0.00003)
    counts(2)
    wide.matches = false
    wide.dispatchEvent(new Event('change'))
    assert.equal(get('status').after.mock.callCount(), 2)
    open('openOrders')
    const manageFirst = get('manage0').onclick
    tick(0.000021)
    counts(1)
    assert.equal(get('dialog').dataset.sheet, 'orders')
    // An old click must not edit the order that moved up after a fill.
    manageFirst()
    assert.equal(get('title').textContent, 'Open orders')
    assert.deepEqual(
      storedAccount().orders.map((o) => o.limit),
      [0.00003],
    )
    assert.equal(get('dialog').open, true)
    get('manage0').onclick()
    assert.equal(get('newLimit').value, '0.000030000')
    enter('newLimit', '0.000031234')
    get('cancelLimit').onclick()
    assert.equal(get('title').textContent, 'Cancel BONK limit?')
    assert.equal(get('dialog').dataset.sheet, 'orders')
    get('choice-keep').onclick()
    assert.equal(get('newLimit').value, '0.000031234')
    counts(1)
    get('cancelLimit').onclick()
    get('choice-confirm').onclick()
    counts(0)
    assert.equal(get('dialog').open, false)
    assert.equal(storedAccount().orders.length, 0)

    sellAt(0.00004)
    get('mobileSell').onclick()
    open('orders')
    get('manage0').onclick()
    enter('newLimit', '0.000046')
    const update = get('applyLimit').onclick
    get('cancelLimit').onclick()
    const cancel = get('choice-confirm').onclick
    tick(0.000041)
    counts(0)
    assert.equal(get('dialog').open, false)
    update()
    cancel()
    assert.equal(storedAccount().orders.length, 0)
    assert.deepEqual(
      storedAccount().history.map((o) => o.limit),
      [0.00004, 0.00002],
    )
    get('tradePanel').close()

    sellAt(0.00005)
    get('openOrders').hidden = true
    get('openOrders').textContent = ''
    bindTicket(chart, market)
    counts(1)
    assert.equal(network.mock.callCount(), 0)
  })
  // Those prices also reached the alert.
  await t.waitFor(() => assert.equal(get('alerts').ariaLabel, 'Price alerts, 1 new'))
  assert.equal(get('toast').textContent, 'BONK rose to $0.000012345')

  await t.test(
    'Manage confirms a grouped price once and discards an edit after a cross-tab update',
    () => {
      function fromOtherTab(snapshot) {
        saved.set('wyklo:account', JSON.stringify(snapshot))
        window.dispatchEvent(Object.assign(new Event('storage'), { key: 'wyklo:account' }))
      }
      const order = { symbol: 'BTC', buy: true, amount: 1234.5, limit: 45000 }
      const initial = { funds: { USD: 1500 }, orders: [order], history: [] }
      fromOtherTab(initial)
      market.quotes.BTC = { price: 50000, tickTime: Date.now() - 60000 }
      get('portfolio').onclick()
      get('manage0').onclick()
      assert.equal(get('newLimit').value, '45,000.00')
      assert.equal(get('applyLimit').disabled, true)
      assert.equal(get('applyLimit').textContent, 'Update limit')
      enter('newLimit', '')
      assert.equal(get('applyLimit').disabled, true)
      get('applyLimit').onclick()
      enter('newLimit', '45678.91')
      assert.equal(get('newLimit').value, '45,678.91')
      assert.equal(get('applyLimit').textContent, 'Update from $45,000.00')
      get('applyLimit').onclick()
      assert.match(get('limitNote').textContent, /fresh price/)
      market.quotes.BTC.tickTime = Date.now()
      enter('newLimit', '50000')
      assert.equal(get('applyLimit').textContent, 'Set a price below $50,000.00')
      assert.equal(get('applyLimit').disabled, true)
      get('applyLimit').onclick()
      assert.deepEqual(storedAccount(), initial)
      enter('newLimit', '45678.91')
      const update = get('applyLimit').onclick
      update()
      update()
      assert.equal(get('dialog').open, false)
      assert.deepEqual(storedAccount(), { ...initial, orders: [{ ...order, limit: 45678.91 }] })
      get('openOrders').onclick()
      get('manage0').onclick()
      enter('newLimit', '46000')
      const stale = get('applyLimit').onclick
      fromOtherTab(initial)
      assert.equal(get('dialog').open, false)
      stale()
      assert.deepEqual(storedAccount(), initial)
      assert.equal(network.mock.callCount(), 0)
    },
  )

  // Keep the real ticket, ledger and order builder. Only replace the provider.
  async function openSale(sheet, units, limits = []) {
    const sol = { sym: 'SOL', opts: {}, bars: [] }
    const feed = { symbol: 'SOL', quotes: {} }
    const orders = limits.map((limit) => ({ symbol: 'SOL', amount: limit, limit, buy: true }))
    saved.set('wyklo:account', JSON.stringify({ funds: { USD: 200, SOL: units }, orders, history: [] }))
    const paper = bindTicket(sol, feed)
    const watches = []
    sheet.mock.method(pricing, 'watchQuote', (build, publish) => {
      const stop = sheet.mock.fn()
      watches.push({ order: build(), publish, stop })
      return stop
    })
    function mark(price) {
      feed.quotes.SOL = { price, tickTime: Date.now() }
      paper.checkTick('SOL', price)
      paper.poll()
    }
    get('mobileSell').onclick()
    await new Promise(setImmediate)
    sheet.after(() => {
      if (get('tradePanel').open) get('tradePanel').close()
    })
    return { paper, mark, watches }
  }
  await t.test(
    'a waiting Paper sale requests one quote when a price arrives and after recovery',
    async (sheet) => {
      const { paper, mark, watches } = await openSale(sheet, 2)
      enter('amount', '100')
      assert.equal(get('submit').disabled, true)
      assert.equal(watches.length, 0)
      mark(50)
      paper.poll()
      assert.equal(get('submit').disabled, false)
      assert.equal(watches.length, 1)
      assert.equal(watches[0].order.amount, '2000000000')
      enter('amount', '110')
      assert.equal(watches[0].stop.mock.callCount(), 1)
      assert.equal(get('submit').disabled, true)
      mark(55)
      paper.poll()
      assert.equal(watches.length, 2)
      assert.equal(watches[1].order.amount, '2000000000')
    },
  )

  await t.test(
    'a resting buy reprices a full Paper sale and discards pending and published quotes',
    async (sheet) => {
      const { mark, watches } = await openSale(sheet, 2, [49, 40])
      mark(50)
      get('preset100').onclick()
      const pendingSale = watches.at(-1)
      assert.equal(pendingSale.order.amount, '2000000000')
      mark(49)
      assert.equal(pendingSale.stop.mock.callCount(), 1)
      const updated = watches.at(-1)
      assert.equal(updated.order.amount, '3000000000')
      pendingSale.publish({ ...sale, order: pendingSale.order, fill: 49, value: 98 })
      assert.equal(get('amount').value, '147.00')
      assert.equal(get('unitEstimate').textContent, '≈ 3 SOL')
      assert.equal(get('get').textContent, '$147.00')
      updated.publish({ ...sale, order: updated.order, fill: 48, value: 144 })
      assert.equal(get('get').textContent, '$144.00')
      mark(40)
      assert.equal(updated.stop.mock.callCount(), 1)
      assert.equal(watches.at(-1).order.amount, '4000000000')
      assert.equal(get('amount').value, '160.00')
      assert.equal(get('get').textContent, '$160.00')
      assert.equal(get('proceedsAlert').hidden, true)
      get('submit').onclick()
      const account = storedAccount()
      assert.equal(account.funds.SOL, 0)
      assert.equal(account.history[0].receive, 160)
    },
  )

  await t.test(
    'grouped amounts and limits keep exact quote and reservation units across a double submit',
    async (sheet) => {
      const { mark, watches } = await openSale(sheet, 2)
      mark(5000)
      get('preset100').onclick()
      assert.equal(get('amount').value, '10,000.00')
      assert.equal(watches.at(-1).order.amount, '2000000000')
      enter('amount', '1234.50')
      assert.equal(get('amount').value, '1,234.50')
      assert.equal(watches.at(-1).order.dollars, 1234.5)
      assert.equal(watches.at(-1).order.amount, '246900000')
      get('paperLimit').onclick()
      enter('limit', '6789.012')
      assert.equal(get('limit').value, '6,789.012')
      assert.equal(get('submit').disabled, false)

      // The panel is still open while its exit animation runs.
      const exit = Promise.withResolvers()
      sheet.mock.method(get('tradePanel'), 'getAnimations', () => [{ finished: exit.promise }])
      get('submit').onclick()
      assert.equal(get('tradePanel').inert, true)
      get('submit').onclick()
      exit.resolve()
      await new Promise(setImmediate)
      assert.equal(get('tradePanel').open, false)
      const account = storedAccount()
      assert.equal(account.history.length, 0)
      assert.deepEqual(account.orders, [
        { symbol: 'SOL', buy: false, amount: 1234.5 / 6789.012, limit: 6789.012 },
      ])
    },
  )

  await t.test('a manual limit survives only within the open Paper draft', async (sheet) => {
    const { mark } = await openSale(sheet, 2)
    mark(5000)
    get('paperLimit').onclick()
    enter('limit', '6123.450')
    get('paperMarket').onclick()
    mark(5100)
    get('paperLimit').onclick()
    assert.equal(get('limit').value, '6,123.450')
    get('paperMarket').onclick()
    get('tradePanel').close()
    get('mobileSell').onclick()
    get('paperLimit').onclick()
    // About 1% above the market, where a sale can wait.
    assert.equal(get('limit').value, '5,150.000')
    get('tradePanel').close()
    get('mobileBuy').onclick()
    assert.equal(get('limitLabel').hidden, true)
    assert.equal(get('limit').value, '')
  })

  await t.test(
    'empty sales disable sizing and switching sides clears the amount and selected preset',
    async (sheet) => {
      const { mark } = await openSale(sheet, 0)
      mark(40)
      assert.equal(get('unitEstimate').textContent, 'No SOL to sell')
      assert.equal(get('balance').disabled, true)
      assert.ok(
        get('presets')
          .querySelectorAll('button')
          .every((b) => b.disabled),
      )
      assert.equal(get('submit').disabled, true)
      get('side-0').onclick()
      assert.equal(get('unitEstimate').textContent, '')
      get('paperLimit').onclick()
      enter('amount', '100')
      enter('limit', '50')
      assert.equal(get('amountHint').textContent, 'Set a price below $40.000')
      assert.equal(get('submit').disabled, true)
      enter('limit', '25')
      assert.equal(get('unitEstimate').textContent, '≈ 4 SOL at limit')
      assert.equal(get('amountHint').textContent, '≈ 4 SOL')
      get('amountInfo').onclick()
      assert.ok(get('paperDetails').open)
      get('submit').onclick()
      assert.ok(get('tradePanel').open)
      get('balance').onclick()
      assert.equal(get('paperDetails').open, false)
      assert.equal(get('preset100').getAttribute('aria-pressed'), 'true')
      get('preset50').onclick()
      assert.equal(get('preset50').getAttribute('aria-pressed'), 'true')
      get('side-1').onclick()
      assert.equal(get('preset50').getAttribute('aria-pressed'), 'false')
      assert.equal(get('amount').value, '')
      assert.equal(get('submit').disabled, true)
      assert.equal(network.mock.callCount(), 0)
    },
  )

  await t.test(
    'a paper-only market says so in either mode, and only a tap changes the mode',
    async (sheet) => {
      const view = { sym: 'SOL', opts: {}, bars: [] }
      const source = { symbol: 'SOL', quotes: {}, prepare: async () => {} }
      const order = bindTicket(view, source)
      order.resumeMode(false)
      // What the ticket says, and which mode the ticket is really in.
      const says = (mark, live) => {
        assert.equal(get('mode').firstChild.nodeValue, mark)
        assert.equal(get('tradePanel').hasAttribute('data-live'), live)
        assert.equal(get('mode').disabled, mark === 'Paper only')
      }
      function open(symbol) {
        order.switchMarket(symbol)
        view.sym = source.symbol = symbol
      }
      says('Paper', false)
      assert.equal(network.mock.callCount(), 0)
      network.mock.mockImplementation(async (url, { body }) => {
        assert.deepEqual([url, JSON.parse(body)], ['/api/trade', { op: 'closed' }])
        return Response.json(['NVDA', 'TSLA'])
      })
      open('NVDA')
      await sheet.waitFor(() => says('Paper only', false))
      open('SOL')
      says('Paper', false)
      get('mode').onclick()
      says('Live', true)
      for (const symbol of ['PUMP', 'SPY']) {
        open(symbol)
        says('Live', true)
      }
      open('TSLA')
      says('Paper only', true)
      get('buyNow').onclick()
      await sheet.waitFor(() => assert.equal(get('submitLabel').textContent, 'Switch to Paper'))
      get('submit').onclick()
      says('Paper only', false)
      assert.equal(saved.get('wyklo:live'), 'false')
      get('tradePanel').close()
      open('SOL')
      says('Paper', false)
      assert.equal(network.mock.callCount(), 1)
    },
  )

  await t.test('a line’s bell sets one alert, which follows the line and turns off again', async () => {
    const { default: alerts } = await import('../src/ui/alerts.ts')
    const { close } = await import('../src/ui/dialogs.ts')
    chart.sym = 'SOL'
    alerts.changed = t.mock.fn()
    const source = { quotes: { SOL: { price: 65, tickTime: Date.now() } } }
    const own = { id: crypto.randomUUID(), s: 'SOL', target: 60, above: false, waiting: false }
    await new AlertStore().add(own)
    const targets = async () => {
      const book = new AlertStore()
      await book.init()
      return book.book.active.filter((a) => a.s === 'SOL').map((a) => a.target)
    }
    const before = await targets()
    // Any change here reads what another tab added.
    await alerts.toggleLine('other', 'SOL', source, 50)
    await alerts.toggleLine('other', 'SOL', source, 50)
    // An alert made by hand at the line's price is not the line's.
    assert.equal(ticket.hasAlert(60), true)
    await alerts.moveLine('line', 'SOL', source, 60, 70)
    assert.deepEqual(await targets(), before)
    assert.equal(ticket.hasAlert(70), false)
    // The bell is lit for it all the same. A tap neither adds a second nor removes this one, but
    // opens the list, where it can go.
    await alerts.toggleLine('line', 'SOL', source, 60)
    assert.equal(get('dialog').open, true)
    close()
    assert.deepEqual(await targets(), before)
    assert.equal(ticket.hasAlert(60), true)
    // A line's own alert can land on it. Turning the bell off then takes only the line's.
    await alerts.toggleLine('line', 'SOL', source, 55)
    await alerts.moveLine('line', 'SOL', source, 55, 60)
    assert.deepEqual(await targets(), [...before, 60])
    await alerts.toggleLine('line', 'SOL', source, 60)
    assert.deepEqual(await targets(), before)
    assert.equal(ticket.hasAlert(60), true)
    // Or it moves on, and the other stays.
    await alerts.toggleLine('line', 'SOL', source, 55)
    await alerts.moveLine('line', 'SOL', source, 55, 60)
    await alerts.moveLine('line', 'SOL', source, 60, 70)
    assert.deepEqual(await targets(), [...before, 70])
    assert.equal(ticket.hasAlert(60), true)
    await alerts.moveLine('line', 'SOL', source, 70, 60)
    assert.deepEqual(await targets(), [...before, 60])
    await alerts.toggleLine('line', 'SOL', source, 60)
    await alerts.toggleLine('line', 'SOL', source, 58)
    const { length: calls } = alerts.changed.mock.calls
    await alerts.moveLine('line', 'SOL', source, 58, 70)
    assert.ok(alerts.changed.mock.callCount() > calls)
    assert.equal(ticket.hasAlert(58), false)
    assert.equal(ticket.hasAlert(70), true)
    assert.deepEqual(await targets(), [...before, 70])
    await alerts.toggleLine('line', 'SOL', source, 70)
    assert.equal(ticket.hasAlert(70), false)
    assert.deepEqual(await targets(), before)
    // Without a fresh price there is no telling which side it starts on.
    await alerts.toggleLine('line', 'SOL', { quotes: {} }, 58)
    assert.equal(ticket.hasAlert(58), false)
    // Two alerts at one price ring once.
    await alerts.toggleLine('line', 'SOL', source, 55)
    await alerts.moveLine('line', 'SOL', source, 55, 60)
    alerts.tick('SOL', 59.9)
    while (ticket.hasAlert(60)) await new Promise(setImmediate)
    assert.equal(get('toast').textContent, 'SOL fell to $60.000')
  })
})
