import type { instantPanel } from '../instant/panel.ts'
import type Live from '../trading/live.ts'
import type Pricing from '../trading/size.ts'
import type Alerts from './alerts.ts'
import type { paperChart } from './paper-chart.ts'
import type { Chart } from '../chart/chart.ts'
import type { Estimate } from '../trading/orders.ts'
import type { Trade } from '../rooms/protocol.ts'
import { assetName, assets, dollarCents, type Ticker } from '../market/assets.ts'
import { fresh, type Market } from '../market/market.ts'
import { money, levelInput, number, price, val, errorText } from '../shared/format.ts'
import { orderPrefix, read, save, storageKey } from '../shared/storage.ts'
import {
  type PaperOrder,
  isPaperAccount,
  tradeValue,
  newAccount,
  available,
  place,
  settle,
} from '../trading/paper.ts'
import { paperDraft } from '../trading/draft.ts'
import { manageLimit } from './manage-limit.ts'
import { paperTicket, rollAmount } from './paper-ticket.ts'
import { holdingRows, paperHoldings, updateHoldings } from './holdings.ts'
import { bindDecimal, decimalText, groupDecimal } from './decimal.ts'
import { orderKeypad } from './keypad.ts'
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

declare const __INSTANT__: boolean
declare const __GATE__: string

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
  const readAccount = () => read('account', newAccount(), isPaperAccount)
  let account = readAccount()
  let buy = true
  let limit = false
  let paper = true
  let layer: ReturnType<typeof paperChart> | undefined
  let layerState: 'idle' | 'loading' | 'failed' = 'idle'
  let pendingFill: (typeof account.history)[number] | undefined
  let editing: PaperOrder | undefined
  function edit(order: PaperOrder, target?: string) {
    if (!paper || !account.orders.includes(order) || dialog.inert) return
    editing = order
    manageLimit(
      order,
      target,
      () => account,
      () => fresh(quote(order.symbol)),
      record,
    )
  }
  function syncLayer(s = market.symbol) {
    layer?.reset(paper ? account : undefined, s)
    layer?.updatePrice(fresh(quote(s)))
  }
  function loadLayer() {
    if (
      layer ||
      layerState !== 'idle' ||
      !paper ||
      !chart.W ||
      (!account.orders.length && !account.funds[market.symbol])
    )
      return
    layerState = 'loading'
    import('./paper-chart.ts')
      .then(({ paperChart }) => {
        layer = paperChart(chart, {
          edit,
          orders: openOrders,
          sell() {
            if (!paper || tradePanel.open || dialog.open || watchPanel.open) return
            restoreTicket()
            if (limit) orderType('market')
            $('limit').value = ''
            openOrder(false)
          },
        })
        layerState = 'idle'
        syncLayer()
        if (
          paper &&
          pendingFill &&
          pendingFill === account.history[0] &&
          (Date.now() - pendingFill.at >= 2000 || !layer.filled(pendingFill))
        )
          notify('Paper order filled')
        pendingFill = undefined
      })
      .catch(() => {
        notify(
          pendingFill
            ? 'Paper order filled. Check Portfolio.'
            : 'Chart controls unavailable. Use Portfolio.',
        )
        layerState = 'failed'
        pendingFill = undefined
      })
  }
  function syncOrders() {
    syncLayer()
    loadLayer()
    const count = account.orders.length
    for (const id of ['openOrders', 'orders']) {
      const button = $(id)
      button.hidden = !paper || !count
      if (count) setText(button, number(count, 0) + (count === 1 ? ' open order' : ' open orders'))
    }
  }
  syncOrders()
  function fillsChanged() {
    if (chart.opts.trades) chart.refreshTrades()
  }
  function filled(trade: Trade, room = chart.room) {
    fillsChanged()
    if (room && room === chart.room) {
      room.shareTrade({ symbol: trade.symbol, at: trade.at, buy: trade.buy, paper: trade.paper })
    }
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
  function orderAt(level: number, isBuy: boolean, shared = false) {
    if (tradePanel.open || dialog.open || watchPanel.open) return
    const text = chartLevel(level)
    if (!text) return
    restoreTicket()
    if (!shared && level === chart.pinned?.[1]) beforeLevel = { limit, target: $('limit').value, paper }
    live?.stopQuick()
    orderType('limit', text)
    openOrder(isBuy)
  }
  // Off unless the build asks for it. It runs on pretend money, or on devnet's test money.
  let instant: ReturnType<typeof instantPanel> | undefined
  let instantMode = false
  async function openInstant(isBuy: boolean) {
    if (__INSTANT__ && !instant) {
      const mark = (s: Ticker) => fresh(quote(s))
      const [{ instantPanel }, vault] = await Promise.all([
        import('../instant/panel.ts'),
        __GATE__
          ? import('../instant/devnet.ts').then(({ devnetVault }) => devnetVault(__GATE__))
          : import('../instant/practice.ts').then(({ practiceVault }) => practiceVault(mark)),
      ])
      instant = instantPanel(vault, {
        symbol: () => market.symbol,
        price: mark,
        paper() {
          instantMode = false
          openOrder(true)
        },
      })
    }
    instantMode = true
    dismiss(tradePanel)
    instant?.(isBuy)
  }
  function openOrder(isBuy: boolean) {
    if (instantMode) return void openInstant(isBuy)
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
    const level = chart.pinned?.[1]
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
  let live: typeof Live | undefined
  let discardReview: (() => void) | undefined
  let recovery: ReturnType<(typeof Live)['outstanding']>
  let pricing: typeof Pricing | undefined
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
      mark: (s) => (s === 'USD' ? 1 : fresh(quote(s))),
    })
  }
  const solPrice = () => fresh(quote('SOL'))
  function buildOrder() {
    if (!pricing) throw Error('Estimates unavailable. Try again.')
    const fixed =
      paper && fraction && !buy
        ? pricing.holdingUnits(
            market.symbol,
            available(account, market.symbol) * fraction,
            quote(market.symbol)?.shares,
          )
        : undefined
    return pricing.marketOrder(market, market.symbol, buy, decimalText($('amount')), fixed)
  }
  const showDraft = paperTicket(preset)
  const details = $('paperDetails')
  on('amountInfo', () => showPanel(details))
  function closeDetails() {
    if (details.open) details.close()
  }
  let fraction = 0
  let stopQuote: ReturnType<(typeof Pricing)['watchQuote']> | undefined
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
    closeDetails()
    clearQuote()
    restoreTicket()
  })
  function resumeQuote() {
    if (!tradePanel.open) return
    recovery = paper ? undefined : live?.outstanding()
    refreshTicket()
  }
  window.addEventListener('storage', (e) => {
    // Wake up an idle tab when another tab adds the first alert.
    if (!alerts && e.key === storageKey('alertBook') && e.newValue) void resumeAlerts()
    if (e.key === storageKey('account') || e.key === null) {
      account = readAccount()
      syncOrders()
      fillsChanged()
      if (paper && tradePanel.open) refreshTicket()
      if (paper) refreshOrders()
    }
    if (e.key?.startsWith(orderPrefix) && !paper && tradePanel.open) {
      resetAmount()
      resumeQuote()
    }
  })
  dialog.addEventListener('close', () => {
    discardReview = undefined
    if (!dialog.open) editing = undefined
    resumeQuote()
  })
  document.addEventListener('visibilitychange', resumeQuote)
  // The mobile header follows the chart independently of the quoted fill and order size.
  function updatePrice() {
    const mark = quote(market.symbol)
    const pinned = mobile.matches ? undefined : preview
    const saved = !pinned && mark && fresh(mark) === undefined
    const value = pinned?.order.mark ?? mark?.price
    const suffix = saved ? ' · Saved' : paper ? '' : ' · ' + market.symbol
    setText($('orderPrice'), price(market.symbol, value) + suffix)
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
    setText($('orderTitle'), assetName(market.symbol))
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
    closeDetails()
    selectField($('amount'), true)
    editAmount(pct / 100)
    if (!$('amount').readOnly) $('amount').select()
  }
  function editAmount(part = 0) {
    const previous = $('amountLabel').dataset.value
    fraction = part
    refreshTicket()
    if (paper && previous) rollAmount(previous, $('amount').value || '0')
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
    if (limit && paper && tradePanel.open && !tradePanel.inert)
      pricing?.limitGuide(chart, buy, decimalText($('limit')))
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
  bindDecimal($('amount'), editAmount)
  bindDecimal($('limit'), refreshTicket)
  function record(message = '', fill?: (typeof account.history)[number]) {
    const saved = save('account', account)
    syncOrders()
    if (
      paper &&
      fill?.symbol === market.symbol &&
      (!tradePanel.open || tradePanel.inert) &&
      !dialog.open &&
      !watchPanel.open &&
      $('tools').inert
    ) {
      if (layer?.filled(fill)) message = ''
      else if (!layer && layerState === 'loading') {
        pendingFill = fill
        message = ''
      }
    }
    if (paper && tradePanel.open && !tradePanel.inert) refreshTicket()
    if (!saved) message = (message ? message + ' · ' : '') + 'Changes only saved in this tab'
    if (message) notify(message)
  }
  on('submit', () => {
    if (!tradePanel.open || tradePanel.inert || dialog.open || details.open) return
    let field = $('amount')
    try {
      if (!paper) {
        if (!live) return
        if (assets[market.symbol].token2022)
          throw Error('Live trading doesn’t cover ' + market.symbol + ' yet. Use Paper.')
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
      const fill = previous !== account.history[0] ? account.history[0] : undefined
      if (fill) filled({ ...fill, paper: true })
      resetAmount()
      dismiss(tradePanel)
      record(message, fill)
    } catch (e) {
      selectField(field)
      if (!field.readOnly) field.focus({ preventScroll: true })
      toast(errorText(e, 'Order failed'))
    }
  })
  const mode = $('mode')
  if (__INSTANT__) mode.onclick = () => openInstant(buy)
  else if (paperOnly) mode.outerHTML = '<small id="mode">Paper</small>'
  else {
    mode.onclick = () => setMode(!paper)
    mode.onpointerenter = () => {
      if (!live) loadTrading()
    }
  }
  function setMode(isPaper: boolean) {
    paper = isPaper
    tradePanel.classList.toggle('paper', paper)
    if (paper) {
      $('orderTotal').prepend($('limitLabel'))
      $('orders').before($('breakdown'))
    } else {
      $('orderTotal').prepend($('breakdown'))
      $('amountBlock').before($('limitLabel'))
      setText($('unitEstimate'), '')
      setText($('amountHint'), '')
    }
    $('amount').placeholder = paper ? '0' : '0.00'
    syncOrders()
    recovery = undefined
    fillsChanged()
    dropdown('mode', paper ? 'Paper' : 'Live')
    mode.setAttribute(
      'aria-label',
      paper ? 'Paper trading. Switch to Live' : 'Live trading. Switch to Paper',
    )
    live?.stopQuick()
    for (const id of ['avail', 'presets']) $(id).hidden = !paper
    $('liveHint').hidden = paper
    // Clear the draft before any live quote can start.
    $('limit').value = ''
    resetAmount()
    const level = chart.pinned?.[1]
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
  const pageSize = 25
  function orderPage(orders: PaperOrder[], start = 0) {
    const total = orders.length
    const end = Math.min(start + pageSize, total)
    const pages =
      total > pageSize
        ? `<div class="between">
      <button id="prevOrders" class="minor" ${start ? '' : 'disabled'}>Previous</button>
      <small>${number(start + 1, 0)} to ${number(end, 0)} of ${number(total, 0)}</small>
      <button id="nextOrders" class="minor" ${end < total ? '' : 'disabled'}>Next</button>
    </div>`
        : ''
    const page = orders.slice(start, end)
    const list = rows(page, (o, i) => {
      const target = price(o.symbol, o.limit)
      return `<button class="manageOrder" id="manage${i}" data-side="${o.buy ? 'buy' : 'sell'}"
        aria-label="Manage ${side(o)} at ${target}, ${money(tradeValue(o))}">
        <span>${describe(o)}</span><span>${target}<small>Limit price</small></span>
      </button>`
    })
    const html = pages + '<div class="orderList">' + list + '</div>'
    function bind() {
      page.forEach((order, i) => on('manage' + i, () => edit(order)))
      if (total <= pageSize) return
      on('prevOrders', () => openOrders(orders, start - pageSize))
      on('nextOrders', () => openOrders(orders, end))
    }
    return { html, bind }
  }
  function refreshOrders() {
    if (!dialog.open || dialog.inert) return
    if (editing) {
      if (!account.orders.includes(editing)) close()
      return
    }
    if (dialog.dataset.sheet === 'orders') {
      if (account.orders.length) openOrders()
      else close()
    } else if (dialog.dataset.sheet === 'portfolio' && $('reset')) paperPortfolio()
  }
  function openOrders(orders = account.orders, start = 0) {
    if (!paper || start < 0 || start >= orders.length) return
    closeDetails()
    const page = orderPage(orders, start)
    modal(
      orders === account.orders ? 'Open orders' : orders[0].symbol + ' limits',
      page.html + '<p>Paper limits are checked while this tab is active.</p>',
      'orders',
    )
    page.bind()
  }
  function paperPortfolio() {
    orderDate ??= new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    const holdings = paperHoldings(account.funds, quote)
    const page = orderPage(account.orders)
    const pastOrders = rows(
      account.history,
      (o) => `<div class="between"><span>${describe(o)}</span>
        <span style="text-align:right">@ ${price(o.symbol, o.mark)}<small>${orderDate.format(o.at)}</small></span></div>`,
    )
    modal(
      'Paper portfolio',
      `
    <div class="between"><p id="portfolioLabel"></p>${paperOnly ? '' : '<button class="minor" id="openLive">View live balances</button>'}</div>
    <div class="total"><h2 id="portfolioTotal"></h2></div>
    ${holdingRows(holdings)}
    ${account.orders.length ? '<h3>Open orders</h3>' + page.html : ''}
    ${pastOrders ? '<h3>Order history</h3>' + pastOrders : ''}
    <details id="paperGuide"><summary>How paper trading works</summary>
      <dl>
        <dt>Market</dt><dd>Fills at the estimated price, or the last price shown.</dd>
        <dt>Limit</dt><dd>Holds funds and fills on fresh prices while this tab is active.</dd>
        <dt>Fees</dt><dd>Network fees aren’t included.</dd>
      </dl>
      <button id="reset">Reset paper account</button>
    </details>`,
      'portfolio',
    )
    updateHoldings(holdings)
    const switcher = $('openLive')
    if (switcher)
      switcher.onclick = async () => {
        if ((await loadTrading()) && switcher.isConnected && !dialog.inert) livePortfolio()
      }
    page.bind()
    // Under a long history the guide opens below the fold, so follow it as it grows.
    const guide = $('paperGuide') as HTMLDetailsElement
    new ResizeObserver(() => {
      if (guide.open) $('content').scrollTop = $('content').scrollHeight
    }).observe(guide)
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
        'portfolio',
      ),
    )
  }
  for (const id of ['openOrders', 'orders']) on(id, () => openOrders())
  for (const id of ['portfolio', 'mobilePortfolio']) on(id, portfolio)
  function checkTick(s: Ticker, p: number) {
    if (s === market.symbol && tradePanel.open && mobile.matches) updatePrice()
    const count = settle(account, s, p)
    if (count) {
      for (const trade of account.history.slice(0, count)) filled({ ...trade, paper: true })
      record(s + ' paper limit filled', account.history[0])
      refreshOrders()
    }
    alerts?.tick(s, p)
  }
  let alerts: typeof Alerts | undefined
  async function loadAlerts() {
    try {
      const module = (await import('./alerts.ts')).default
      await module.ready
      if (!alerts) module.start(market)
      module.openHistory = () => {
        if (!chart.room) void alertAt(undefined, true)
      }
      alerts = module
      return alerts
    } catch {
      return undefined
    }
  }
  async function resumeAlerts() {
    if (!(await loadAlerts())) notify('Saved alerts are paused. Reload Wyklo to resume.')
  }
  // Retrying cannot recover a script that a newer release replaced. An installed app has no reload button.
  function offerReload() {
    modal(
      'Reload for alerts',
      `<p>Wyklo was updated or the connection dropped. Reload to use alerts. Saved alerts are kept.</p>
      <button id="reloadAlerts" class="primary">Reload</button>`,
      'alert',
    )
    on('reloadAlerts', () => location.reload())
  }
  try {
    if (localStorage.getItem(storageKey('alertBook')) || read('alerts', []).length) void resumeAlerts()
  } catch {
    // The dialog explains unavailable storage when the user opens it.
  }
  // The explicit Alert command can use a handle without opening the order tray.
  function alertLevel() {
    if (chart.pinned) return chart.pinned[1]
    const selected = chart.selection
    if (selected?.anchor && !selected.moving) return selected.line.points[selected.anchor.y][1]
    return undefined
  }
  async function alertAt(level?: number, historyView = false) {
    const s = market.symbol
    const source = level === undefined ? undefined : (chart.pinned ?? chart.selection)
    const target = level === undefined ? undefined : chartLevel(level)
    if (target === '') return
    const panel = await loadAlerts()
    if (source && (source !== (chart.pinned ?? chart.selection) || alertLevel() !== level)) return
    if (s === market.symbol && !dialog.open && !tradePanel.open && !watchPanel.open) {
      if (!panel) return offerReload()
      panel.open(
        s,
        market,
        undefined,
        target ? Number(target) : undefined,
        source ? 'alert' : undefined,
        historyView,
      )
    }
  }
  on('alerts', () => alertAt(alertLevel()))
  on('proceedsAlert', async () => {
    closeDetails()
    const panel = await loadAlerts()
    if (!panel) return offerReload()
    if (!pricing?.current(preview) || preview.order.buy) return
    panel.open(market.symbol, market, {
      value: preview.value,
      amount: preview.order.amount,
      expires: preview.expires,
    })
    clearQuote()
  })

  function switchMarket(s: Ticker) {
    pendingFill = undefined
    syncLayer(s)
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
    sharedDraft(level: number) {
      if (!paper) return notify('Switch to Paper to draft a shared price.')
      orderAt(level, true, true)
    },
    checkTick,
    switchMarket,
    poll() {
      if (dialog.open && !dialog.inert && dialog.dataset.sheet === 'portfolio') updateHoldings()
      alerts?.poll(market)
      layer?.updatePrice(fresh(quote(market.symbol)))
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
      if (layer) layer.paint()
      else loadLayer()
      if (preview || (paper && limit && tradePanel.open)) pricing?.project(chart)
    },
  }
}
