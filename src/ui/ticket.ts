import type { instantPanel } from '../instant/panel.ts'
import type { liveTicket } from './live-ticket.ts'
import type Pricing from './pricing.ts'
import type Alerts from './alerts.ts'
import type { Fill, paperChart } from './paper-chart.ts'
import type { Chart } from '../chart/chart.ts'
import type { Estimate } from '../trading/orders.ts'
import type { Trade } from '../rooms/protocol.ts'
import { assetName, assets, nameParts, type Ticker } from '../market/assets.ts'
import { fresh, unitsPer, type Market } from '../market/market.ts'
import {
  dateTime,
  money,
  levelInput,
  number,
  price,
  errorText,
  shortDate,
  val,
} from '../shared/format.ts'
import { orderPrefix, read, save, storageKey } from '../shared/storage.ts'
import {
  type PaperOrder,
  isPaperAccount,
  tradeValue,
  newAccount,
  available,
  place,
  settle,
  replaceLimit,
  limitIssue,
  suggestLimit,
} from '../trading/paper.ts'
import { region } from '../trading/region.ts'
import { paperDraft } from '../trading/draft.ts'
import type { LimitOrder } from '../trading/contracts.ts'
import { hasLimits } from '../trading/limit-wallets.ts'
import { type LimitActions, manageLimit } from './manage-limit.ts'
import { ticketView, rollAmount, promise } from './ticket-view.ts'
import { holdingRows, paperHoldings, updateHoldings } from './holdings.ts'
import { bindDecimal, decimalText, groupDecimal, ungroupDecimal } from './decimal.ts'
import { orderKeypad } from './keypad.ts'
import {
  dialog,
  tradePanel,
  watchPanel,
  showPanel,
  mobileSheetQuery,
  confirmAction,
  item,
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
  // Until the wallet has loaded.
  const empty = { ...newAccount(), funds: {} }
  const opening = { label: 'Opening', hint: promise, busy: true }
  let buy = true
  let limit = false
  let paper = true
  let layer: ReturnType<typeof paperChart> | undefined
  let layerState: 'idle' | 'loading' | 'failed' = 'idle'
  // A fill to show once the layer has loaded, and what to say if the chart can't.
  let pendingFill: { fill: Fill; message: string } | undefined
  // The open orders of whichever money the ticket uses.
  type OpenOrder = PaperOrder & Partial<LimitOrder>
  const openLimits = (onPaper = paper): OpenOrder[] =>
    onPaper ? account.orders : (live?.limits.orders ?? [])
  // Which of the two the open list shows. Live ones can be seen and canceled from Paper too.
  let listsPaper = true
  const isLive = (order: OpenOrder): order is LimitOrder => order.id !== undefined
  const paperLimits: LimitActions<PaperOrder> = {
    // The order object is the identity, never a row number that can change while the sheet is open.
    has: (order) => account.orders.includes(order),
    move(order, target) {
      replaceLimit(account, order, target, fresh(quote(order.symbol)))
    },
    cancel(order) {
      account.orders.splice(account.orders.indexOf(order), 1)
    },
    done: record,
  }
  let editing: OpenOrder | undefined
  function edit(order: OpenOrder, target?: string) {
    if (dialog.inert) return
    const mark = () => fresh(quote(order.symbol))
    if (isLive(order)) {
      if (!live?.limits.has(order)) return
      editing = order
      return manageLimit(order, target, { ...live.limits, done: notify }, mark)
    }
    if (!paper || !paperLimits.has(order)) return
    editing = order
    manageLimit(order, target, paperLimits, mark)
  }
  function syncLayer(s = market.symbol) {
    layer?.reset(paper ? account : { ...empty, orders: openLimits() }, s)
    layer?.updatePrice(fresh(quote(s)))
  }
  function loadLayer() {
    if (
      layer ||
      layerState !== 'idle' ||
      !chart.W ||
      (!pendingFill && !openLimits().length && !(paper && account.funds[market.symbol]))
    )
      return
    layerState = 'loading'
    import('./paper-chart.ts')
      .then(({ paperChart }) => {
        layer = paperChart(chart, {
          edit,
          orders: (orders) => openOrders(paper, orders),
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
        if (pendingFill && (Date.now() - pendingFill.fill.at >= 2000 || !layer.filled(pendingFill.fill)))
          notify(pendingFill.message)
        pendingFill = undefined
      })
      .catch(() => {
        notify(pendingFill?.message ?? 'Chart controls unavailable. Use Portfolio.')
        layerState = 'failed'
        pendingFill = undefined
      })
  }
  function syncOrders() {
    syncLayer()
    loadLayer()
    const orders = openLimits()
    const count = orders.length
    // Until the wallet signs in, all this browser knows is that there are some.
    const unseen = !paper && !!live?.limits.unseen()
    const text = orders.some((o) => o.state === 'returning')
      ? 'Money to take back'
      : count
        ? number(count, 0) + (count === 1 ? ' open order' : ' open orders')
        : 'Limit orders'
    for (const id of ['openOrders', 'orders']) {
      const button = $(id)
      button.hidden = !count && !unseen
      if (!button.hidden) setText(button, text)
    }
  }
  syncOrders()
  // Mark a finished order at its price, or say so when the chart is covered or shows another market.
  function showFill(fill: Fill, message: string) {
    const clear =
      fill.symbol === market.symbol &&
      (!tradePanel.open || tradePanel.inert) &&
      !dialog.open &&
      !watchPanel.open &&
      $('tools').inert
    if (!clear) return notify(message)
    if (layer) {
      if (!layer.filled(fill)) notify(message)
      return
    }
    if (layerState === 'failed') return notify(message)
    pendingFill = { fill, message }
    loadLayer()
  }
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
  // Connect to Jupiter while the ticket opens, so the first price only takes as long as its answer.
  const jupiter = document.createElement('link')
  Object.assign(jupiter, { rel: 'preconnect', href: 'https://api.jup.ag', crossOrigin: 'anonymous' })
  function openOrder(isBuy: boolean) {
    if (instantMode) return void openInstant(isBuy)
    document.head.append(jupiter)
    selectSide(isBuy)
    showPanel(tradePanel, 'trade')
    if (!pricing)
      loadPrices()
        .then(resumeQuote)
        .catch(() => toast('Estimates unavailable. Try again.'))
    if (!paper) {
      live?.forget()
      void live?.refresh()
    }
    focusAmount()
  }
  function openSide(isBuy: boolean) {
    if (tradePanel.open || dialog.open || watchPanel.open) return
    const level = chart.pinned?.[1]
    if (level !== undefined) return orderAt(level, isBuy)
    restoreTicket()
    $('limit').value = ''
    if (limit) orderType('market')
    openOrder(isBuy)
  }
  for (const id of ['buyNow', 'mobileBuy']) on(id, () => openSide(true))
  for (const id of ['sellNow', 'mobileSell']) on(id, () => openSide(false))
  const allowed = region(() => {
    showMode()
    if (!paper && tradePanel.open) keepQuoting(ticket())
  })
  let live: ReturnType<typeof liveTicket> | undefined
  let pricing: typeof Pricing | undefined
  const loadPrices = async () => (pricing ??= (await import('./pricing.ts')).default)
  const loadLive = async () =>
    (live ??= (await import('./live-ticket.ts')).liveTicket({
      rate: (s) =>
        s === 'USD' ? { mark: 1, per: 1 } : { mark: fresh(quote(s)), per: unitsPer(s, quote(s)) },
      allowed,
      changed() {
        if (paper) return
        fillsChanged()
        if (tradePanel.open) keepQuoting(ticket())
      },
      clear: resetAmount,
      filled,
      showFill,
      paper: () => setMode(true),
      ordersChanged() {
        if (!paper) syncOrders()
        refreshOrders(false)
      },
      openOrders: () => openOrders(false),
    }))
  const solPrice = () => fresh(quote('SOL'))
  function buildOrder() {
    if (!pricing) throw Error('Estimates unavailable. Try again.')
    const fixed =
      !fraction || buy
        ? undefined
        : !paper
          ? live?.sellable(market.symbol, fraction)
          : pricing.holdingUnits(
              market.symbol,
              available(account, market.symbol) * fraction,
              quote(market.symbol)?.shares,
            )
    const amount = decimalText($('amount'))
    return limit
      ? pricing.limitOrder(market, market.symbol, buy, amount, Number(decimalText($('limit'))), fixed)
      : pricing.marketOrder(market, market.symbol, buy, amount, fixed)
  }
  const showDraft = ticketView(preset)
  const details = $('paperDetails')
  on('amountInfo', () => showPanel(details))
  // The next key belongs to the amount again.
  details.addEventListener('close', () => {
    if (tradePanel.open && !tradePanel.inert) focusAmount()
  })
  function closeDetails() {
    if (details.open) details.close()
  }
  let fraction = 0
  let stopQuote: ReturnType<(typeof Pricing)['watchQuote']> | undefined
  let preview: Estimate | null | undefined
  let trouble = ''
  function clearQuote(handoff = false) {
    const prepared = stopQuote?.(handoff)
    stopQuote = preview = undefined
    trouble = ''
    pricing?.hide()
    return prepared
  }
  function updateQuote() {
    if (
      !pricing ||
      (!paper && (!live || live.busy() || !allowed(market.symbol))) ||
      !tradePanel.open ||
      tradePanel.inert ||
      dialog.open ||
      document.hidden
    )
      return
    const watch = pricing.watchQuote(
      buildOrder,
      (q, problem = '') => {
        if (watch !== stopQuote) return
        preview = q
        trouble = problem
        ticket()
        if (!paper || pricing?.current(q)) pricing?.display(chart, q, buy)
        else pricing?.hide()
      },
      paper ? undefined : live?.taker,
      solPrice,
    )
    stopQuote = watch
  }
  // A fresh price or balance can make a draft valid without another keystroke.
  function keepQuoting(dollars: number) {
    if (limit) return prepareLimit()
    if (!dollars && stopQuote) clearQuote()
    if (dollars && !stopQuote) updateQuote()
  }
  // Once typing pauses, have the order ready, so a tap goes straight to the wallet.
  let preparing: ReturnType<typeof setTimeout> | undefined
  function prepareLimit(typing = false) {
    if (preparing && !typing) return
    clearTimeout(preparing)
    preparing = setTimeout(() => {
      preparing = undefined
      if (paper || !limit || !live || live.busy() || !pricing || !tradePanel.open || tradePanel.inert)
        return
      const draft = currentDraft()
      if (!draft.error && allowed(market.symbol) && !live.face(draft).disabled)
        live.prepareLimit(buildOrder())
    }, 160)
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
    if (tradePanel.open) refreshTicket()
  }
  window.addEventListener('storage', (e) => {
    // Wake up an idle tab when another tab adds the first alert.
    if (!alerts && e.key === storageKey('alertBook') && e.newValue) void resumeAlerts()
    if (e.key === storageKey('account') || e.key === null) {
      account = readAccount()
      syncOrders()
      fillsChanged()
      if (paper && tradePanel.open) refreshTicket()
      refreshOrders(true)
    }
    if (e.key?.startsWith(orderPrefix) && !paper) void live?.refresh()
  })
  dialog.addEventListener('close', () => {
    if (!dialog.open) editing = undefined
    resumeQuote()
  })
  document.addEventListener('visibilitychange', () => {
    resumeQuote()
    // Someone may be back from adding funds.
    if (!paper && tradePanel.open && !document.hidden) void live?.refresh()
  })
  // The mobile header follows the chart independently of the quoted fill and order size.
  function updatePrice() {
    const mark = quote(market.symbol)
    const pinned = mobile.matches ? undefined : preview
    const saved = !pinned && mark && fresh(mark) === undefined
    const value = pinned?.order.mark ?? mark?.price
    const notes = [price(market.symbol, value), nameParts(market.symbol)[1], saved && 'Saved']
    setText($('orderPrice'), notes.filter(Boolean).join(' · '))
  }
  function currentDraft() {
    return paperDraft(paper ? account : (live?.account() ?? empty), {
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
    const order = currentDraft()
    const face = paper ? undefined : (live?.face(order, preview, trouble) ?? opening)
    showDraft(order, fresh(quote(market.symbol)) === undefined, face)
    $('stockNote').hidden = paper || !assets[market.symbol].stock || !allowed(market.symbol)
    const wallet = paper ? '' : live?.wallet()
    $('walletRow').hidden = !wallet
    setText($('wallet'), wallet || '')
    const dollars = order.error ? 0 : order.dollars
    pricing?.showCovered(paper || limit || !dollars ? null : preview)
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
    live?.forget()
    refreshTicket()
    if (previous) rollAmount(previous, $('amount').value || '0')
  }
  function focusAmount() {
    if (!$('amount').readOnly) $('amount').focus({ preventScroll: true })
  }
  function selectSide(isBuy: boolean) {
    if (tradePanel.open && buy === isBuy) return focusAmount()
    buy = isBuy
    active(buyButton, buy)
    active(sellButton, !buy)
    // A price that suited the other side doesn't suit this one.
    if (tradePanel.open && limit) $('limit').value = groupDecimal(restingLimit($('limit').value))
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
    if (limit && tradePanel.open && !tradePanel.inert)
      pricing?.limitGuide(chart, buy, decimalText($('limit')))
    if (limit) return prepareLimit(true)
    if (dollars) updateQuote()
  }
  // A price that can wait on this side of the market. One that can't gives way to a suggestion.
  function restingLimit(text = '', symbol = market.symbol) {
    const mark = quote(symbol)?.price
    if (!mark || (text && !limitIssue({ symbol, buy, limit: val(ungroupDecimal(text)) }, mark)))
      return text
    return suggestLimit(symbol, buy, mark)
  }
  function orderType(value: string, target?: string) {
    limit = value === 'limit'
    active($('paperMarket'), !limit)
    active($('paperLimit'), limit)
    $('limitLabel').hidden = !limit
    selectField($(limit ? 'limit' : 'amount'), true)
    if (limit) $('limit').value = groupDecimal(target ?? restingLimit())
    refreshTicket()
  }
  on('paperMarket', () => {
    if (limit) orderType('market')
    focusAmount()
  })
  on('paperLimit', () => {
    if (!limit) orderType('limit', restingLimit($('limit').value))
    const field = $('limit')
    if (!field.readOnly) field.select()
  })
  bindDecimal($('amount'), editAmount)
  bindDecimal($('limit'), refreshTicket)
  function record(message = '', fill?: (typeof account.history)[number]) {
    const saved = save('account', account)
    syncOrders()
    if (paper && tradePanel.open && !tradePanel.inert) refreshTicket()
    if (!saved) return notify((message ? message + ' · ' : '') + 'Changes only saved in this tab')
    if (!paper || !fill) return message && notify(message)
    const { symbol, buy: bought, receive, amount, mark, at } = fill
    showFill({ symbol, buy: bought, units: bought ? receive : amount, price: mark, at }, message)
  }
  on('submit', () => {
    if (!tradePanel.open || tradePanel.inert || dialog.open || details.open) return
    const field = $('amount')
    try {
      if (!paper) {
        const draft = currentDraft()
        if (!live?.press(draft) || draft.error) return
        // The price can move past the limit between the last look and the tap.
        if (live.face(draft, preview, trouble).disabled) return refreshTicket()
        const order = buildOrder()
        if (limit) {
          setText($('lockedSide'), `Limit ${buy ? 'buy' : 'sell'} when ${market.symbol} hits`)
          setText($('lockedPrice'), '$' + groupDecimal(decimalText($('limit'))))
          return void live.placeLimit(order)
        }
        const shown = preview
        return void live.place(order, clearQuote(true), shown)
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
    mode.onpointerenter = () => void loadLive().catch(() => {})
  }
  on('wallet', () => {
    closeDetails()
    void livePortfolio()
  })
  // The ticket names the money it uses before any order. A market that Live can't trade here says so, and
  // only the person ever changes the mode.
  function showMode(s = market.symbol) {
    const only = !paperOnly && allowed(s) === false
    dropdown('mode', only ? 'Paper only' : paper ? 'Paper' : 'Live')
    mode.disabled = only
    mode.setAttribute(
      'aria-label',
      only
        ? s + ' is paper only'
        : paper
          ? 'Paper trading. Switch to Live'
          : 'Live trading. Switch to Paper',
    )
  }
  function setMode(isPaper: boolean) {
    paper = isPaper
    save('live', !paper)
    live?.stop()
    pendingFill = undefined
    tradePanel.toggleAttribute('data-live', !paper)
    showMode()
    // Clear the draft before any live quote can start.
    beforeLevel = undefined
    $('limit').value = ''
    if (limit) orderType('market')
    syncOrders()
    fillsChanged()
    resetAmount()
    if (!paper)
      Promise.all([loadLive(), loadPrices()])
        .then(resumeQuote)
        .catch(() => {
          setMode(true)
          toast('Could not load live trading. Reload to try again.')
        })
    if (tradePanel.open) focusAmount()
  }
  // Pick up where the last visit left off, or go straight to a real order from a wallet's own browser.
  function resumeMode(open: boolean) {
    showMode()
    if (paperOnly || __INSTANT__) return
    if (open || read('live', false)) setMode(false)
    if (open) openOrder(true)
  }
  async function livePortfolio() {
    try {
      const wallet = await loadLive()
      if (!paper && !dialog.open) wallet.portfolio()
    } catch {
      notify('Your wallet isn’t available. Reload to try again.')
    }
  }
  function portfolio() {
    if (!paper) return void livePortfolio()
    paperPortfolio()
  }
  const side = (o: PaperOrder) => (o.buy ? 'Buy ' : 'Sell ') + o.symbol
  const describe = (o: PaperOrder) => `${side(o)}<small>${money(tradeValue(o))}</small>`
  const pageSize = 25
  const stages = { placing: 'Placing', open: '', filling: 'Filling now', returning: 'Tap to take back' }
  const caption = (o: OpenOrder) =>
    o.state ? stages[o.state] || 'Until ' + shortDate(o.expires!) : 'Limit price'
  function orderPage(onPaper: boolean, orders: OpenOrder[], start = 0) {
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
        <span>${describe(o)}</span><span>${target}<small>${caption(o)}</small></span>
      </button>`
    })
    const html = pages + '<div class="orderList">' + list + '</div>'
    function bind() {
      page.forEach((order, i) => on('manage' + i, () => edit(order)))
      if (total <= pageSize) return
      const turn = (to: number) => () => {
        openOrders(onPaper, orders, to)
        $('content').scrollTop = 0
      }
      on('prevOrders', turn(start - pageSize))
      on('nextOrders', turn(end))
    }
    return { html, bind }
  }
  function refreshOrders(onPaper: boolean) {
    if (!dialog.open || dialog.inert) return
    const orders = openLimits(onPaper)
    if (editing) {
      if (isLive(editing) === onPaper) return
      const now = isLive(editing) ? orders.find((o) => o.id === editing!.id) : editing
      if (!now || !orders.includes(now)) close()
      // Someone may be typing a new price, so only a different kind of sheet replaces this one.
      else if (now.state !== editing.state && now.state === 'returning') edit(now)
      return
    }
    if (dialog.dataset.sheet === 'orders') {
      if (listsPaper !== onPaper || dialog.dataset.view !== 'open') return
      if (orders.length) openOrders(onPaper)
      else close()
    } else if (onPaper && dialog.dataset.sheet === 'portfolio' && $('reset')) paperPortfolio()
  }
  function openOrders(onPaper: boolean, orders = openLimits(onPaper), start = 0) {
    closeDetails()
    listsPaper = onPaper
    if (start < 0 || (start && start >= orders.length)) return
    const page = orderPage(onPaper, orders, start)
    const others = live?.limits.others()
    const note = onPaper
      ? 'Paper limits are checked while this tab is active.'
      : (orders.length ? 'They fill even when Wyklo is closed.' : 'No open limit orders.') +
        (others
          ? ` <a href="https://jup.ag/limit" target="_blank" rel="noreferrer">${number(others, 0)} more at Jupiter</a>`
          : '')
    modal(
      orders.length === openLimits(onPaper).length ? 'Open orders' : orders[0].symbol + ' limits',
      page.html + `<p>${note}</p>`,
      'orders',
    )
    page.bind()
  }
  // Live orders stay in reach from Paper, and on a server that has switched Live off.
  async function showLiveLimits() {
    try {
      ;(await loadLive()).limits.open()
    } catch {
      notify('Couldn’t open your limit orders. Reload to try again.')
    }
  }
  function showOrders() {
    if (paper) return account.orders.length ? openOrders(true) : undefined
    void showLiveLimits()
  }
  function paperPortfolio() {
    const holdings = paperHoldings(account.funds, quote)
    const page = orderPage(true, account.orders)
    const pastOrders = rows(
      account.history,
      (o) => `<div class="between"><span>${describe(o)}</span>
        <span style="text-align:right">@ ${price(o.symbol, o.mark)}<small>${dateTime(o.at)}</small></span></div>`,
    )
    // A fill can redraw this while the guide is being read.
    const reading = $('paperGuide')?.hasAttribute('open')
    modal(
      'Paper portfolio',
      `
    <div class="between"><p id="portfolioLabel"></p></div>
    <div class="total"><h2 id="portfolioTotal"></h2></div>
    ${holdingRows(holdings)}
    ${account.orders.length ? '<h3>Open orders</h3>' + page.html : ''}
    ${hasLimits() ? item('Live limit orders', '', 'id="liveLimits"') : ''}
    ${pastOrders ? '<h3>Order history</h3>' + pastOrders : ''}
    <details id="paperGuide" ${reading ? 'open' : ''}><summary>How paper trading works</summary>
      <dl>
        <dt>Market</dt><dd>Fills at the estimated price, or the last price shown.</dd>
        <dt>Limit</dt><dd>Holds funds and fills on fresh prices while this tab is active.</dd>
        <dt>Fees</dt><dd>Network fees aren’t included.</dd>
        <dt>Saved</dt><dd>In this browser only.</dd>
      </dl>
      <button id="reset">Reset paper account</button>
    </details>`,
      'portfolio',
    )
    updateHoldings(holdings)
    page.bind()
    if (hasLimits()) on('liveLimits', showLiveLimits)
    // Under a long history the guide opens below the fold, so follow it as it grows.
    const guide = $('paperGuide')
    let height = guide.offsetHeight
    new ResizeObserver(() => {
      const grew = guide.offsetHeight > height
      height = guide.offsetHeight
      if (grew) $('content').scrollTop = $('content').scrollHeight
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
  for (const id of ['openOrders', 'orders']) on(id, showOrders)
  for (const id of ['portfolio', 'mobilePortfolio']) on(id, portfolio)
  function checkTick(s: Ticker, p: number) {
    if (s === market.symbol && tradePanel.open && mobile.matches) updatePrice()
    const count = settle(account, s, p)
    if (count) {
      for (const trade of account.history.slice(0, count)) filled({ ...trade, paper: true })
      record(s + ' paper limit filled', account.history[0])
      refreshOrders(true)
    }
    alerts?.tick(s, p)
  }
  let alerts: typeof Alerts | undefined
  async function loadAlerts() {
    try {
      const module = (await import('./alerts.ts')).default
      await module.ready
      if (!alerts) module.start(market)
      module.openHistory = () => void alertAt(undefined, true)
      // A line's bell follows its alert, however that was moved, removed or set off.
      module.changed = () => chart.render()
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
  function savedAlerts() {
    try {
      return !!localStorage.getItem(storageKey('alertBook')) || read('alerts', []).length > 0
    } catch {
      // The dialog explains unavailable storage when the user opens it.
      return false
    }
  }
  if (savedAlerts()) void resumeAlerts()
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
  // The bell beside a selected line. One tap turns its alert on or off.
  async function toggleAlert(key: string, level: number) {
    const s = chart.sym
    const panel = await loadAlerts()
    if (!panel) return offerReload()
    await panel.toggleLine(key, s, market, Number(levelInput(s, level)))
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
    live?.stop()
    clearQuote()
    fraction = 0
    $('amount').value = ''
    $('limit').value = limit ? groupDecimal(restingLimit('', s)) : ''
    showMode(s)
  }
  return {
    history,
    resumeMode,
    showLiveLimits,
    alertAt,
    toggleAlert,
    hasAlert: (level: number) => !!alerts?.at(chart.sym, Number(levelInput(chart.sym, level))).length,
    // An alert set from a line goes where the line goes.
    async moveAlert(key: string, from: number, to: number) {
      const s = chart.sym
      const panel = alerts ?? (savedAlerts() ? await loadAlerts() : undefined)
      await panel?.moveLine(key, s, market, Number(levelInput(s, from)), Number(levelInput(s, to)))
    },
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
      if (!paper) live?.poll()
      if (!tradePanel.open) return
      if (preview) return updatePrice()
      const dollars = ticket()
      keepQuoting(dollars)
    },
    paint() {
      if (layer) layer.paint()
      else loadLayer()
      if (preview || (limit && tradePanel.open)) pricing?.project(chart)
    },
  }
}
