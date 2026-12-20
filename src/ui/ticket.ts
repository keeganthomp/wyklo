import type { Chart } from '../chart/chart.ts'
import type { Estimate } from '../trading/orders.ts'
import type { Trade } from '../rooms/protocol.ts'
import { assets, dollarCents, type Ticker } from '../market/assets.ts'
import { fresh, type Market } from '../market/market.ts'
import { money, levelInput, price, val } from '../shared/format.ts'
import { read, save } from '../shared/storage.ts'
import { type PaperOrder, tradeValue, newAccount, available, place, settle } from '../trading/paper.ts'
import { paperDraft } from '../trading/draft.ts'
import { paperTicket } from './paper-ticket.ts'
import { holdingRows, paperHoldings, updateHoldings } from './holdings.ts'
import { bindDecimal, decimalText, groupDecimal } from './decimal.ts'
import { orderKeypad } from './keypad.ts'
import { selectedLevel } from './levels.ts'
import {
  dialog,
  tradePanel,
  watchPanel,
  showPanel,
  mobileSheetQuery,
  choice,
  confirmAction,
  modal,
  dismiss,
  close,
  notify,
  toast,
} from './dialogs.ts'
import { $, on, active, rows, setText, dropdown, paperOnly } from './dom.ts'

export function bindTicket(chart: Chart, market: Market) {
  const mobile = matchMedia(mobileSheetQuery)
  const wide = matchMedia('(min-width: 1200px) and (min-height: 481px)')
  function positionOrders() {
    const button = $('openOrders')
    const focused = document.activeElement === button
    if (wide.matches) $('actions').before(button)
    else $('status').after(button)
    if (focused) button.focus({ preventScroll: true })
  }
  positionOrders()
  wide.addEventListener('change', positionOrders)
  const quote = (s: Ticker) => market.quotes[s]
  let account = read('account', newAccount()),
    buy = true,
    limit = false,
    paper = true
  function syncOrders() {
    const count = account.orders.length
    for (const id of ['openOrders', 'orders']) {
      const button = $(id)
      button.hidden = !paper || !count
      if (count) setText(button, count + (count === 1 ? ' open order' : ' open orders'))
    }
  }
  syncOrders()
  function fillsChanged() {
    if (chart.opts.trades) chart.refreshTrades()
  }
  function filled(trade: Trade, room = chart.room) {
    fillsChanged()
    if (room === chart.room) room?.shareTrade(trade)
  }
  function history(): Trade[] {
    return paper
      ? account.history.map((o) => ({ ...o, paper: true, dollars: tradeValue(o) }))
      : live?.history() || []
  }
  const selectField = orderKeypad(tradePanel, $('keypad'), $('amount'), $('limit'))
  let beforeLevel: { limit: boolean; target: string; paper: boolean } | undefined
  function chartLevel(level: number) {
    const text = chart.sym === market.symbol && levelInput(market.symbol, level)
    if (text) return text
    toast('Choose a valid price on this market.')
    return ''
  }
  function orderAt(level: number, isBuy: boolean) {
    if (tradePanel.open || dialog.open || watchPanel.open) return
    const text = chartLevel(level)
    if (!text) return
    restoreTicket()
    if (level === selectedLevel(chart)) beforeLevel = { limit, target: $('limit').value, paper }
    live?.stopQuick()
    orderType('limit', text)
    openOrder(isBuy)
  }
  function openOrder(isBuy: boolean) {
    selectSide(isBuy)
    showPanel(tradePanel, 'trade')
    if (!pricing)
      loadPrices()
        .then(resumeQuote)
        .catch(() => toast('Estimates unavailable. Try again.'))
    else if (!paper) resumeQuote()
    focusAmount()
  }
  function openSide(isBuy: boolean) {
    if (tradePanel.open || dialog.open || watchPanel.open) return
    const level = selectedLevel(chart)
    if (level !== undefined) return orderAt(level, isBuy)
    restoreTicket()
    if (paper) {
      $('limit').value = ''
      if (limit) orderType('market')
    }
    openOrder(isBuy)
  }
  for (const id of ['buyNow', 'mobileBuy']) on(id, () => openSide(true))
  for (const id of ['sellNow', 'mobileSell']) on(id, () => openSide(false))
  type Pricing = typeof import('../trading/size.ts').default
  type Live = typeof import('../trading/live.ts').default
  let live: Live | undefined
  let discardReview: (() => void) | undefined
  let recovery: ReturnType<Live['outstanding']>
  let pricing: Pricing | undefined
  const loadPrices = async () => (pricing ??= (await import('../trading/size.ts')).default)
  async function loadTrading() {
    try {
      const [trading] = await Promise.all([import('../trading/live.ts'), loadPrices()])
      live = trading.default
      return live
    } catch {
      return toast('Could not load live trading. Refresh and try again.')
    }
  }
  function livePortfolio() {
    live?.portfolio({
      inPaper: paper,
      paper: () => {
        setMode(true)
        paperPortfolio()
      },
      changed: fillsChanged,
      mark: (s) => fresh(s === 'USD' ? market.cash : quote(s)),
    })
  }
  const solPrice = () => fresh(quote('SOL'))
  function buildOrder() {
    if (!pricing) throw Error('Estimates unavailable. Try again.')
    const fixed =
      paper && fraction && !buy
        ? pricing.holdingUnits(market.symbol, available(account, market.symbol) * fraction)
        : undefined
    return pricing.marketOrder(market, market.symbol, buy, decimalText($('amount')), fixed)
  }
  const showDraft = paperTicket(preset)
  let fraction = 0
  let stopQuote: ReturnType<Pricing['watchQuote']> | undefined
  let preview: Estimate | null | undefined
  function clearQuote(handoff = false) {
    const prepared = stopQuote?.(handoff)
    stopQuote = preview = undefined
    pricing?.hide()
    return prepared
  }
  function updateQuote() {
    if (
      !pricing ||
      (!paper && !live) ||
      !tradePanel.open ||
      tradePanel.inert ||
      dialog.open ||
      document.hidden
    )
      return
    const watch = pricing.watchQuote(
      buildOrder,
      (q) => {
        if (watch !== stopQuote) return
        preview = q
        ticket()
        if (!paper || pricing?.current(q)) pricing?.display(chart, q, buy)
        else pricing?.hide()
      },
      paper ? undefined : live?.connectedAddress,
      solPrice,
    )
    stopQuote = watch
  }
  // The native close event can run after the next tap. Restore just once,
  // before a new draft can inherit a level from a dismissed ticket.
  function restoreTicket() {
    if (!beforeLevel) return
    const previous = beforeLevel
    beforeLevel = undefined
    fraction = 0
    $('amount').value = ''
    if (previous.limit && previous.paper === paper) orderType('limit', previous.target)
    else {
      $('limit').value = ''
      orderType('market')
    }
  }
  tradePanel.addEventListener('close', () => {
    if (tradePanel.open) return
    clearQuote()
    restoreTicket()
  })
  function resumeQuote() {
    if (!tradePanel.open) return
    recovery = paper ? undefined : live?.outstanding()
    refreshTicket()
  }
  window.addEventListener('storage', (e) => {
    if (e.key?.startsWith('wyklo:execution:') && !paper && tradePanel.open) {
      resetAmount()
      resumeQuote()
    }
  })
  dialog.addEventListener('close', () => {
    discardReview = undefined
    resumeQuote()
  })
  document.addEventListener('visibilitychange', resumeQuote)
  // The mobile header follows the chart independently of the quoted fill and order size.
  function updatePrice() {
    const mark = quote(market.symbol)
    const pinned = mobile.matches ? undefined : preview
    const saved = !pinned && mark && fresh(mark) === undefined
    const value = pinned?.order.mark ?? mark?.price
    setText($('orderPrice'), price(market.symbol, value) + ' · ' + (saved ? 'Saved' : market.symbol))
  }
  function currentDraft() {
    return paperDraft(account, {
      symbol: market.symbol,
      buy,
      fraction,
      input: decimalText($('amount')),
      limit: limit ? decimalText($('limit')) : undefined,
      mark: preview?.order.mark ?? quote(market.symbol)?.price,
      fill: preview?.fill,
    })
  }
  function ticket() {
    setText($('orderTitle'), assets[market.symbol].name.split(' · ')[0])
    updatePrice()
    if (paper) {
      const order = currentDraft()
      showDraft(order, fresh(quote(market.symbol)) === undefined)
      return order.error ? 0 : order.dollars
    }
    const action = (buy ? 'Buy ' : 'Sell ') + market.symbol
    const loading = !live
    $('submit').disabled = loading
    const dollars = val(decimalText($('amount')))
    const session = !limit && live?.quick()
    const fast = session && dollars > 0 && dollars <= session.remaining
    setText(
      $('liveHint'),
      recovery
        ? 'Previous order unconfirmed. Check it before trading.'
        : limit && live
          ? '$' + live.minTrigger + ' minimum · 7 days. Funds move to a custodial vault.'
          : session
            ? 'Quick trade · ' + money(session.remaining) + ' left · Wallet may prompt.'
            : 'Real funds. Check price and fees before signing.',
    )
    setText(
      $('submit'),
      loading
        ? 'Loading…'
        : recovery
          ? 'Check previous order'
          : limit
            ? 'Review price trigger'
            : fast
              ? action + ' · ' + money(dollars)
              : 'Review ' + market.symbol + (buy ? ' purchase' : ' sale'),
    )
    return dollars
  }
  function preset(pct: number) {
    selectField($('amount'), true)
    fraction = pct / 100
    refreshTicket()
    if (!$('amount').readOnly) $('amount').select()
  }
  function focusAmount() {
    if (!$('amount').readOnly) $('amount').focus({ preventScroll: true })
  }
  function selectSide(isBuy: boolean) {
    if (tradePanel.open && buy === isBuy) return focusAmount()
    buy = isBuy
    active(buyButton, buy)
    active(sellButton, !buy)
    resetAmount()
    if (tradePanel.open) focusAmount()
  }
  const [buyButton, sellButton] = $('side').querySelectorAll('button')
  buyButton.onclick = () => selectSide(true)
  sellButton.onclick = () => selectSide(false)
  function resetAmount() {
    fraction = 0
    selectField($('amount'))
    $('amount').value = ''
    refreshTicket()
  }
  function refreshTicket() {
    clearQuote()
    $('orderError').hidden = true
    const dollars = ticket()
    $('orderTotal').hidden = !paper && (limit || !!recovery)
    if (limit || recovery) return
    if (!paper) {
      $('estimateRow').hidden = $('difference').hidden = false
      $('minimumRow').hidden = buy
      setText($('fillLabel'), 'Est. fill')
      setText($('receiveLabel'), buy ? 'Est. value' : 'Est. proceeds')
      pricing?.display(chart, undefined, buy, !!dollars)
    }
    if (dollars) updateQuote()
  }
  function marketPrice(s: Ticker) {
    return quote(s)?.price.toFixed(assets[s].digits) ?? ''
  }
  function orderType(value: string, target?: string) {
    limit = value === 'limit'
    const label = limit ? (paper ? 'Limit' : 'Price trigger') : 'Market'
    $('limitLabel').firstChild!.textContent = paper ? 'Limit price' : 'Target'
    dropdown('kind', label)
    $('kind').setAttribute('aria-label', label + ' order type')
    active($('paperMarket'), !limit)
    active($('paperLimit'), limit)
    $('limitLabel').hidden = !limit
    selectField($(limit ? 'limit' : 'amount'), true)
    if (limit) $('limit').value = groupDecimal(target ?? (paper ? marketPrice(market.symbol) : ''))
    refreshTicket()
  }
  on('paperMarket', () => {
    if (!paper) return
    if (limit) orderType('market')
    focusAmount()
  })
  on('paperLimit', () => {
    if (!paper) return
    if (!limit) orderType('limit', $('limit').value || undefined)
    const field = $('limit')
    if (!field.readOnly) field.select()
  })
  on('kind', () => {
    if (paper) return
    choice(
      'Order type',
      [
        ['market', 'Market', 'Buy or sell at the current price.', !limit],
        ['limit', 'Price trigger', 'Buy below or sell above a target. Runs with the app closed.', limit],
        ...(live
          ? ([
              [
                'quick',
                live.quick() ? 'Turn off quick trade' : 'Quick trade',
                'Market orders with a 10-minute spending cap.',
              ],
              ['portfolio', 'Live portfolio', 'Balances, triggers and execution stats.'],
            ] as const)
          : []),
      ],
      (k) => {
        if (k === 'portfolio') return livePortfolio()
        if (k === 'quick' && live) {
          if (live.quick()) live.stopQuick()
          else {
            orderType('market')
            resetAmount()
            return live.quickSetup(fillsChanged)
          }
        } else if (limit !== (k === 'limit')) {
          live?.stopQuick()
          orderType(k)
        }
        close()
      },
    )
  })
  bindDecimal($('amount'), () => {
    fraction = 0
    refreshTicket()
  })
  bindDecimal($('limit'), refreshTicket)
  function record(message = '') {
    const saved = save('account', account)
    syncOrders()
    if (paper && tradePanel.open && !tradePanel.inert) refreshTicket()
    if (!saved) message = (message ? message + ' · ' : '') + 'Changes only saved in this tab'
    if (message) notify(message)
  }
  on('submit', () => {
    if (!tradePanel.open || tradePanel.inert || dialog.open) return
    let field = $('amount')
    try {
      if (!paper) {
        if (!live) return
        const text = limit ? decimalText($('limit')) : ''
        const target = val(text)
        const dollars = recovery ? 0 : Number(dollarCents(decimalText(field))) / 100
        if (limit && !recovery) {
          const order = buildOrder()
          if (dollars >= live.minTrigger) field = $('limit')
          live.triggerTarget({ ...order, target }, text)
        }
        const fast = !recovery && !limit && dollars <= (live.quick()?.remaining ?? 0)
        const draft = {
          symbol: market.symbol,
          buy,
          dollars,
          prepared: clearQuote(true),
          recovery,
          target,
          fast,
        }
        if (recovery) resetAmount()
        const room = chart.room || null
        const discard = live.openReview(draft, {
          build: buildOrder,
          solPrice,
          clear: () => {
            if (!paper) {
              resetAmount()
              resumeQuote()
            }
          },
          filled: (trade) => filled(trade, room),
          changed: fillsChanged,
        })
        discardReview = discard || undefined
        return
      }
      if (preview && !pricing?.current(preview)) {
        refreshTicket()
        return toast('Estimate expired. Check the new price.')
      }
      const order = currentDraft()
      if (order.error) return refreshTicket()
      const previous = account.history[0]
      const message = place(
        account,
        { symbol: market.symbol, amount: order.amount, buy, limit: order.target },
        preview?.fill ?? order.mark,
      )
      if (previous !== account.history[0]) filled({ ...account.history[0], paper: true })
      resetAmount()
      dismiss(tradePanel)
      record(message)
    } catch (e) {
      selectField(field)
      if (!field.readOnly) field.focus({ preventScroll: true })
      toast(e instanceof Error ? e.message : 'Order failed')
    }
  })
  const mode = $('mode')
  const [paperButton, liveButton] = mode.querySelectorAll('button')
  if (paperOnly) mode.outerHTML = '<small id="mode">Paper trading</small>'
  else {
    paperButton.onclick = () => setMode(true)
    liveButton.onclick = () => setMode(false)
    liveButton.onpointerenter = () => {
      if (!live) loadTrading()
    }
  }
  function setMode(isPaper: boolean) {
    if (paper === isPaper) return
    paper = isPaper
    tradePanel.classList.toggle('paper', paper)
    if (paper) $('orderTotal').prepend($('limitLabel'))
    else {
      $('amountBlock').before($('limitLabel'))
      setText($('unitEstimate'), '')
    }
    $('amount').placeholder = paper ? '0' : '0.00'
    syncOrders()
    recovery = undefined
    fillsChanged()
    active(paperButton, paper)
    active(liveButton, !paper)
    live?.stopQuick()
    for (const id of ['avail', 'presets']) $(id).hidden = !paper
    $('liveHint').hidden = paper
    // Clear the draft before any live quote can start.
    $('limit').value = ''
    resetAmount()
    const level = selectedLevel(chart)
    if (limit && beforeLevel && level !== undefined) {
      orderType('limit', chartLevel(level))
      selectField($('amount'))
    } else if (limit) orderType('market')
    if (!paper) loadTrading().then(resumeQuote)
    focusAmount()
  }
  let orderDate: Intl.DateTimeFormat
  function portfolio() {
    if (!paper) {
      if (live) return livePortfolio()
      return loadTrading().then((module) => {
        if (module && !paper && !dialog.open) livePortfolio()
      })
    }
    paperPortfolio()
  }
  const side = (o: PaperOrder) => (o.buy ? 'Buy ' : 'Sell ') + o.symbol
  const describe = (o: PaperOrder) => `${side(o)}<small>${money(tradeValue(o))}</small>`
  const summary = (left: string, right: string, action = '') =>
    `<div class="between"><span>${left}</span><span style="text-align:right">${right}</span>${action}</div>`
  function orderRows() {
    return rows(account.orders, (o, i) => {
      const target = price(o.symbol, o.limit)
      return summary(
        describe(o),
        target + '<small>Limit price</small>',
        `<button class="minor cancelOrder" id="cancel${i}" aria-label="Cancel ${side(o)} at ${target}">Cancel</button>`,
      )
    })
  }
  function refreshOrders() {
    if (!dialog.open || dialog.inert) return
    if (dialog.dataset.sheet === 'orders') {
      if (account.orders.length) openOrders()
      else close()
    } else if (dialog.dataset.sheet === 'portfolio' && $('reset')) paperPortfolio()
  }
  function bindCancellations() {
    account.orders.forEach((order, i) =>
      on('cancel' + i, () => {
        const index = account.orders.indexOf(order)
        if (dialog.inert || index === -1) return
        account.orders.splice(index, 1)
        record('Paper order canceled')
        refreshOrders()
      }),
    )
  }
  function openOrders() {
    if (!paper || !account.orders.length) return
    modal(
      'Open orders',
      orderRows() + '<p>Paper limits are checked while this tab is active.</p>',
      'orders',
    )
    bindCancellations()
  }
  function paperPortfolio() {
    orderDate ??= new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    const holdings = paperHoldings(account.funds, quote)
    const pastOrders = rows(account.history, (o) =>
      summary(describe(o), `@ ${price(o.symbol, o.mark)}<small>${orderDate.format(o.at)}</small>`),
    )
    modal(
      'Paper portfolio',
      `
    <div class="between"><p id="portfolioLabel"></p>${paperOnly ? '' : '<button class="minor" id="openLive">View live balances</button>'}</div>
    <div class="total"><h2 id="portfolioTotal"></h2></div>
    ${holdingRows(holdings)}
    ${account.orders.length ? '<h3>Open orders</h3>' + orderRows() : ''}
    ${pastOrders ? '<h3>Order history</h3>' + pastOrders : ''}
    <details><summary>How paper trading works</summary>
      <p>Market orders use the estimated fill when available, otherwise the displayed price, including saved prices. Simulated funds exclude network costs. Open limits reserve funds and are checked on fresh prices while this tab is active.</p>
      <button class="minor" id="reset">Reset paper account</button>
    </details>`,
      'portfolio',
    )
    updateHoldings(holdings)
    const switcher = $('openLive')
    if (switcher)
      switcher.onclick = async () => {
        if ((await loadTrading()) && switcher.isConnected && !dialog.inert) livePortfolio()
      }
    bindCancellations()
    on('reset', () =>
      confirmAction(
        'Reset paper account?',
        'Keep account',
        'Clear orders and restore $10,000',
        (confirmed) => {
          if (confirmed) {
            account = newAccount()
            fillsChanged()
            record()
          }
          paperPortfolio()
        },
      ),
    )
  }
  for (const id of ['openOrders', 'orders']) on(id, openOrders)
  for (const id of ['portfolio', 'mobilePortfolio']) on(id, portfolio)
  function checkTick(s: Ticker, p: number) {
    if (s === market.symbol && tradePanel.open && mobile.matches) updatePrice()
    const count = settle(account, s, p)
    if (count) {
      for (const trade of account.history.slice(0, count)) filled({ ...trade, paper: true })
      record(s + ' paper limit filled')
      refreshOrders()
    }
    alerts?.tick(s, p)
  }
  let alerts: typeof import('./alerts.ts').default | undefined
  async function loadAlerts() {
    try {
      return (alerts ??= (await import('./alerts.ts')).default)
    } catch {
      return toast('Alerts unavailable. Try again.')
    }
  }
  if (read('alerts', []).length) loadAlerts()
  async function alertAt(level?: number) {
    const s = market.symbol
    const source = level === undefined ? undefined : (chart.pinned ?? chart.selection)
    const target = level === undefined ? undefined : chartLevel(level)
    if (target === '') return
    const panel = await loadAlerts()
    if (source && (source !== (chart.pinned ?? chart.selection) || selectedLevel(chart) !== level))
      return
    if (s === market.symbol && !dialog.open && !tradePanel.open && !watchPanel.open)
      panel?.open(
        s,
        market,
        undefined,
        target ? Number(target) : undefined,
        source ? 'alert' : undefined,
      )
  }
  on('alerts', () => alertAt(selectedLevel(chart)))
  on('proceedsAlert', async () => {
    const panel = await loadAlerts()
    if (!panel || !pricing?.current(preview) || preview.order.buy) return
    panel.open(market.symbol, preview.value, preview.order)
    clearQuote()
  })

  function switchMarket(s: Ticker) {
    beforeLevel = undefined
    discardReview?.()
    clearQuote()
    fraction = 0
    $('amount').value = ''
    $('limit').value = limit ? groupDecimal(marketPrice(s)) : ''
  }
  return {
    history,
    alertAt,
    orderAt,
    checkTick,
    switchMarket,
    poll() {
      if (dialog.open && !dialog.inert && dialog.dataset.sheet === 'portfolio') updateHoldings()
      alerts?.poll(market)
      if (!tradePanel.open) return
      if (paper && preview) return updatePrice()
      const dollars = ticket()
      // A fresh price can make a draft valid without another keystroke.
      if (paper && !limit) {
        if (!dollars && stopQuote) clearQuote()
        if (dollars && !stopQuote) updateQuote()
      }
    },
    paint() {
      if (preview) pricing?.project(chart)
    },
  }
}
