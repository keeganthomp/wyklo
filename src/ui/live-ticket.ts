import { getWallets } from '@wallet-standard/app'
import type { Trade } from '../rooms/protocol.ts'
import type { Balances, LimitOrder, Order, Receipt } from '../trading/contracts.ts'
import { assets, usdc, type Currency, type Ticker } from '../market/assets.ts'
import { money, size } from '../shared/format.ts'
import { HttpError } from '../shared/api.ts'
import { keys } from '../shared/keys.ts'
import { patience, Stopped, wait } from '../trading/attempt.ts'
import { readBalances } from '../trading/execution.ts'
import { checkOrder, outstanding, overdue, type PendingOrder } from '../trading/intent.ts'
import { placeOrder } from '../trading/live.ts'
import { type Estimate, type PreparedOrder, proceeds } from '../trading/orders.ts'
import { newAccount, type PaperAccount } from '../trading/paper.ts'
import { amountsOf, balancesAfter, decimalsOf, holdings, type Rate } from '../trading/positions.ts'
import { type TradingWallet, walletLink } from '../trading/wallet.ts'
import { close, dialog, dismiss, item, modal, notify, tradePanel } from './dialogs.ts'
import { reserved } from './manage-limit.ts'
import { $, on, pageSetting, rows, setText, touchQuery } from './dom.ts'
import { holdingRows, pendingHoldings, rememberLines, updateHoldings } from './holdings.ts'
import { icon } from './icons.ts'
import type { Fill } from './paper-chart.ts'
import { qrCode } from './qr.ts'
import { hasLimits } from '../trading/limit-wallets.ts'
import { limitProblem, liveLimits } from './live-limits.ts'
import { type Draft, type Face, promise } from './ticket-view.ts'

type Phase = 'idle' | 'connecting' | 'wallet' | 'sent' | 'done' | 'checking' | 'unsure'

interface Ticket {
  rate: Rate
  // Whether this person may trade a market with real money, once that is known.
  allowed(symbol: Ticker): boolean | undefined
  // Draw the ticket again.
  changed(): void
  // Start over with an empty amount.
  clear(): void
  filled(trade: Trade): void
  // Mark it on the chart, or say so when there is no room to.
  showFill(fill: Fill, message: string): void
  // Carry on with practice money.
  paper(): void
  // Limit orders are different now.
  ordersChanged(): void
  // Show the open ones.
  openOrders(): void
}
interface Done {
  trade: Trade
  // What was bought or sold, and the most that is known about its size.
  what: string
  signature?: string
  fill?: Fill
}

// Kept back when selling all SOL, so the wallet can still pay network fees.
const feeReserve = 10_000_000n
// A trade that loses more than this to the market says so before it can be placed.
const fairShare = 0.99
// So does one whose network costs would take more than this much of it.
const costShare = 0.02
// How often to look for a deposit while its address is on screen.
const depositCheckMs = 2000
// A balance read this soon after an order can still be the one from before it.
const settlingMs = 2500
// Long enough to read what was bought before the ticket makes way for the chart.
const doneMs = 700
const short = (address: string) => address.slice(0, 4) + '…' + address.slice(-4)
const side = (buy: boolean, done = false) =>
  done ? (buy ? 'Bought ' : 'Sold ') : buy ? 'Buying ' : 'Selling '

const approving = 'Approve in your wallet'
const reasons = {
  canceled: 'Canceled. Nothing was sent.',
  silent: 'No answer from your wallet. Nothing was sent.',
  failed: 'That didn’t go through. Nothing was sent.',
}

function explain(e: unknown) {
  if (e instanceof Stopped && e.reason === 'unknown') return ''
  const detail = e instanceof Error && e.message
  return detail
    ? detail + ' Nothing was sent.'
    : reasons[e instanceof Stopped ? (e.reason as keyof typeof reasons) : 'failed']
}

const controls = ['mode', 'orderOptions', 'amountBlock', 'presets', 'keypad'].map((id) => $(id))
// While an order is on its way, only its amount and where it stands stay on screen, in the middle.
function settle(busy: boolean, ordering: boolean) {
  const waited = controls[0].inert
  for (const el of controls) el.inert = busy
  const placing = busy && ordering
  if (placing && !tradePanel.hasAttribute('data-placing')) {
    const block = $('amountBlock').getBoundingClientRect()
    const from = $('orderTitle').getBoundingClientRect().bottom
    const to = $('submit').getBoundingClientRect().top
    const terms = $('orderTotal').getBoundingClientRect()
    const middle = (from + to - block.top - block.bottom) / 2
    // The limit follows the amount down, or lines up with it from the next column.
    const aside = terms.top < block.bottom - 1
    const level = aside ? (from + to - terms.top - terms.bottom) / 2 : middle
    tradePanel.style.setProperty('--middle', Math.round(middle) + 'px')
    tradePanel.style.setProperty('--limit-middle', Math.round(level) + 'px')
  }
  tradePanel.toggleAttribute('data-placing', placing)
  // Typing carries on where it was.
  const amount = $('amount')
  if (waited && !busy && tradePanel.open && !amount.readOnly) amount.focus({ preventScroll: true })
}

// What the order ticket shows and does when it trades from the person's own wallet.
export function liveTicket(ticket: Ticket) {
  let phase: Phase = 'idle'
  let label = ''
  let problem = ''
  // The estimate at the tap, which stays put while the order is on its way.
  let agreedTo = ''
  let held: Balances | undefined
  // Why there is no balance to trade with.
  let trouble: 'unreadable' | 'barred' | undefined
  let cancel: AbortController | undefined
  let reads = 0
  let settling = 0
  const fills = new Map<string, Done[]>()
  let drawn = ''
  const link = walletLink(() => {
    held = undefined
    settling = 0
    ticket.ordersChanged()
    // Anything still waiting for the last wallet's signature is over.
    if (phase === 'wallet') cancel?.abort()
    void refresh()
  }, !!pageSetting('covers-fees'))
  const address = () => link.current?.taker.address
  const limits = liveLimits({
    connection: () => link.current,
    shares: (symbol) => ticket.rate(symbol).per,
    mark: (symbol) => ticket.rate(symbol).mark,
    changed() {
      ticket.ordersChanged()
      redraw()
    },
    ended(order, { state, input, output }) {
      settleBalance()
      const { symbol, buy, limit, amount } = order
      if (state === 'expired')
        return notify(symbol + ' limit expired. Its money is on the way back to your wallet.', 5000)
      if (state === 'failed')
        return notify(symbol + ' limit failed. Check your wallet’s activity.', 5000)
      if (state === 'cancelled') return notify(reserved(order) + ' is back in your wallet')
      if (state !== 'filled') return
      const { per: shares = 1 } = ticket.rate(symbol)
      const dollars = buy ? amount : amount * limit
      const mints = buy ? [usdc, assets[symbol].mint] : [assets[symbol].mint, usdc]
      const [inputMint, outputMint] = mints
      const filled = {
        symbol,
        buy,
        dollars,
        mark: limit,
        shares,
        inputMint,
        outputMint,
        amount: input ?? '',
      }
      const receipt = {
        status: 'Success',
        signature: '',
        totalInputAmount: input,
        totalOutputAmount: output,
      } as const
      void finish(address()!, done(filled, receipt), true)
    },
    returned(order) {
      settleBalance(movedBy(order, 1n))
    },
  })
  // What the wallet holds once an order's money has left it, or come back.
  function movedBy({ symbol, buy, amount }: LimitOrder, way: 1n | -1n) {
    if (!held) return
    const from = buy ? 'USD' : symbol
    const per = buy ? 1 : (ticket.rate(symbol).per ?? 1)
    const units = BigInt(Math.floor((amount / per) * 10 ** decimalsOf(from)))
    const next = BigInt(held[from] ?? 0) + way * units
    return { ...held, [from]: String(next > 0n ? next : 0n) }
  }
  const busy = () => phase !== 'idle' && phase !== 'unsure'

  function redraw() {
    if (walletOpen() && drawn !== walletState()) portfolio()
  }
  function changed() {
    ticket.changed()
    redraw()
  }
  function go(next: Phase, text = '', issue = '') {
    phase = next
    label = text
    problem = issue
    settle(busy(), next !== 'connecting' && !!$('amount').value)
    changed()
  }

  async function refresh() {
    if (Date.now() < settling) return
    const owner = address()
    const read = ++reads
    trouble = undefined
    changed()
    if (!owner) return
    try {
      const next = await readBalances(owner)
      if (read === reads) held = next
    } catch (e) {
      if (read !== reads) return
      if (e instanceof HttpError && e.status === 451) trouble = 'barred'
      else if (!held) trouble = 'unreadable'
    }
    if (read === reads) changed()
  }

  // A balance only means something once it is known how many units each token counts as.
  const balance = () => {
    const unknown = (symbol: Currency) => held?.[symbol] !== '0' && !ticket.rate(symbol).per
    return held && !keys(held).some(unknown) ? held : undefined
  }
  // The same shape as a paper account, so one ticket can size an order from either.
  function account(): PaperAccount {
    const funds: PaperAccount['funds'] = {}
    const known = balance() ?? {}
    for (const symbol of keys(known)) {
      const units = BigInt(symbol === 'SOL' ? sellable('SOL') : known[symbol]!)
      // Whole cents, so a full balance never rounds up to more than there is.
      funds[symbol] =
        symbol === 'USD'
          ? Number(units / 10_000n) / 100
          : (Number(units) / 10 ** decimalsOf(symbol)) * (ticket.rate(symbol).per ?? 1)
    }
    return { ...newAccount(), funds }
  }
  function sellable(symbol: Ticker, fraction = 1) {
    const units = BigInt(held?.[symbol] ?? 0)
    const free = symbol === 'SOL' ? (units > feeReserve ? units - feeReserve : 0n) : units
    return String((free * BigInt(Math.round(fraction * 100))) / 100n)
  }

  // The button and the line under the amount. Every state has a way forward.
  function face(draft: Draft, quote?: Estimate | null, pricing = ''): Face {
    const { symbol, buy, error, empty, dollars } = draft
    if (phase === 'unsure')
      return { label: 'I checked my wallet', hint: 'Is your last order in your wallet’s activity?' }
    if (phase === 'checking')
      return { label: 'Checking your order', hint: 'Sent. Making sure it went through.', busy: true }
    if (phase === 'connecting') return { label, hint: promise, busy: true }
    if (phase === 'done') return { label, hint: agreedTo, done: true }
    if (phase !== 'idle') return { label, hint: agreedTo, busy: true }
    const allowed = ticket.allowed(symbol)
    if (allowed === false)
      return {
        label: 'Switch to Paper',
        hint: symbol + ' can’t be traded live where you are',
        notice: true,
        closed: true,
      }
    if (!address())
      return {
        label: 'Connect wallet',
        hint: problem || (draft.isLimit ? 'You approve every order' : promise),
      }
    if (trouble === 'unreadable') return { label: 'Try again', hint: 'Couldn’t read your balance' }
    if (trouble)
      return { label: 'Buy ' + symbol, hint: 'This wallet can’t trade on Wyklo', disabled: true }
    const action = (buy ? 'Buy ' : 'Sell ') + symbol + (draft.isLimit ? ' · Limit' : '')
    if (!balance()) return { label: action, hint: 'Reading your balance', disabled: true }
    if (!allowed) return { label: action, hint: 'Getting ' + symbol + ' ready', disabled: true }
    // Changing your mind isn't an error.
    if (problem)
      return { label: action, hint: problem, issue: problem !== reasons.canceled, disabled: !!error }
    if (buy && !draft.available) return { label: 'Deposit', hint: 'Add dollars to your wallet to buy' }
    if (error) return { label: action, hint: empty ? undefined : error, issue: !empty, disabled: true }
    if (draft.isLimit) {
      const wrong = limitProblem(draft, held?.SOL ?? '0')
      return { label: action, hint: wrong || undefined, issue: !!wrong, disabled: !!wrong }
    }
    if (pricing) return { label: action, hint: pricing, issue: true, disabled: true }
    if (quote && quote.value < dollars * fairShare)
      return {
        label: action + ' anyway',
        hint: `You’d get ${money(quote.value)} for ${money(dollars)}`,
        issue: true,
      }
    if (quote && quote.network > dollars * costShare)
      return {
        label: action + ' anyway',
        hint: `Up to ${money(quote.network)} of your ${money(dollars)} goes to network costs`,
        notice: true,
      }
    return { label: action }
  }

  function done(order: Order, receipt: Receipt): Done {
    const { symbol, buy, dollars } = order
    const { signature } = receipt
    const { input, output } = amountsOf(receipt)
    const units = (Number(buy ? output : input) / 10 ** decimalsOf(symbol)) * (order.shares ?? 1)
    const paid = Number(buy ? input : output) / 10 ** decimalsOf('USD')
    const at = Date.now()
    const known = units > 0 && paid > 0
    const trade = { symbol, buy, dollars: known ? paid : dollars, at, paper: false }
    if (!known) return { trade, signature, what: symbol }
    const fill = { symbol, buy, units, price: paid / units, at }
    return { trade, signature, what: size(symbol, units), fill }
  }
  // Show it on the button for a moment, then on the chart.
  async function finish(owner: string, order: Done, quietly = false) {
    const { trade, what, fill } = order
    fills.set(owner, [order, ...(fills.get(owner) ?? [])].slice(0, 200))
    ticket.filled(trade)
    const text = side(trade.buy, true) + what
    // A limit fills on its own time, so leave whatever the person is doing alone.
    if (quietly) return fill ? ticket.showFill(fill, text) : notify(text)
    if (!tradePanel.open || tradePanel.inert) {
      go('idle')
      ticket.clear()
      return fill ? ticket.showFill(fill, text) : notify(text)
    }
    go('done', text)
    await wait(doneMs)
    await dismiss(tradePanel)
    go('idle')
    ticket.clear()
    if (fill) ticket.showFill({ ...fill, at: Date.now() }, text)
  }

  async function place(order: Order, prepared?: PreparedOrder, shown?: Estimate | null) {
    const { current } = link
    if (!current) return
    const { address: owner } = current.taker
    const { symbol, buy, dollars } = order
    const least = Math.min(shown?.value ?? Infinity, dollars * fairShare) * 0.995
    cancel = new AbortController()
    agreedTo = $('amountHint').textContent
    // A price that is already here goes straight to the wallet.
    go('wallet', prepared && shown ? approving : 'Getting your price')
    try {
      const receipt = await placeOrder(current, order, prepared, {
        agreed: (q) =>
          q.value >= least &&
          proceeds(order, q.otherAmountThreshold) >= least * 0.97 &&
          // Nobody pays a fee they were told is covered.
          !(shown?.covered !== undefined && !q.cover),
        asking: () => go('wallet', approving),
        sent: () => go('sent', side(buy) + symbol),
        cancel: cancel.signal,
      })
      const left = held && balancesAfter(held, order, receipt)
      await finish(owner, done(order, receipt))
      if (address() === owner) settleBalance(left)
    } catch (e) {
      stopped(e, { symbol, buy, dollars })
    }
  }

  // Sign in the first time, approve, and the order is on the chart.
  async function placeLimit(order: Order) {
    if (!link.current) return
    cancel = new AbortController()
    agreedTo = $('amountHint').textContent
    go('wallet', limits.signedIn ? approving : 'Check your wallet')
    try {
      const placed = await limits.place(order, {
        asking: (what) => go('wallet', what === 'sign in' ? 'Sign in with your wallet' : approving),
        sent: () => go('sent', 'Placing your limit'),
        cancel: cancel.signal,
      })
      // A share of the balance would change under the amount, so wait until it is off the screen.
      const left = movedBy(placed, -1n)
      go('done', 'Limit placed')
      if (tradePanel.open && !tradePanel.inert) {
        await wait(doneMs)
        await dismiss(tradePanel)
      } else notify('Limit placed')
      go('idle')
      ticket.clear()
      settleBalance(left)
    } catch (e) {
      stopped(e)
    }
  }
  function stopped(e: unknown, order?: Pick<Order, 'symbol' | 'buy' | 'dollars'>) {
    const reason = e instanceof Stopped ? e.reason : 'failed'
    if (reason === 'unknown') return void follow(order)
    go('idle', '', explain(e))
  }

  // Show the new balance at once, and check it against Solana when every node has caught up.
  function settleBalance(next = held) {
    held = next
    // Anything still being read is from before the order.
    reads++
    settling = Date.now() + settlingMs
    setTimeout(refresh, settlingMs + 50)
  }

  // Nobody has said how an order ended, so keep asking until someone does. Nothing else can be placed meanwhile.
  async function follow(order?: Pick<Order, 'symbol' | 'buy' | 'dollars'>, reviewed = false) {
    const last = outstanding()
    if (!last) return go('idle')
    const { address: owner, entry } = last
    go('checking')
    const state = await settled(owner, entry, reviewed)
    if (state === 'confirmed' && order) {
      const trade = { ...order, at: entry.at, paper: false }
      const what = money(order.dollars) + ' of ' + order.symbol
      void refresh()
      return finish(owner, { trade, what, signature: entry.signature })
    }
    void refresh()
    // It may have been a limit order, and those have a list of their own.
    void limits.refresh().catch(() => {})
    if (state === undefined) return go('unsure')
    ticket.clear()
    go('idle', '', state === 'failed' ? 'Your order didn’t go through. No money moved.' : '')
    if (state === 'confirmed') notify('Your last order went through')
  }
  async function settled(owner: string, entry: PendingOrder, reviewed: boolean) {
    for (let pause = 800; ; pause = Math.min(pause * 1.4, 5000)) {
      // Another tab may be asking too, and a lost connection isn't an answer.
      const late = overdue(entry)
      const state = await checkOrder(owner, entry.id, reviewed).catch(() => undefined)
      if (state || late) return state
      await wait(pause)
    }
  }

  async function connect(wallet: TradingWallet, then?: () => void) {
    const { signal } = (cancel = new AbortController())
    go('connecting', 'Check your wallet')
    if (tradePanel.open) close()
    else if (!walletOpen()) portfolio()
    // A wallet that is closed instead of answered may never say so.
    const given = new Promise<never>((_, reject) => {
      const late = setTimeout(reject, patience.wallet)
      signal.addEventListener('abort', () => (clearTimeout(late), reject()))
    })
    try {
      await Promise.race([link.connect(wallet), given])
      go('idle')
      then?.()
    } catch {
      go('idle', '', address() ? '' : 'Not connected. Try again when you’re ready.')
    }
  }
  // Beside the ticket, or in place of the portfolio.
  const sheet = () => (tradePanel.open ? 'wallet' : 'portfolio')
  function choose(then?: () => void) {
    if (phase === 'connecting') return
    const found = link.candidates()
    if (found.length === 1 && !address()) return void connect(found[0], then)
    if (!found.length) return install(then === openLimits ? 'limits' : 'live')
    modal(
      'Choose a wallet',
      rows(
        found,
        (_, i) => `<button class="lineitem walletRow" id="wallet${i}"><img alt="" /></button>`,
      ),
      sheet(),
    )
    found.forEach((wallet, i) => {
      // A wallet names and draws itself, so neither can be trusted as markup.
      const row = $('wallet' + i)
      if (wallet.icon.startsWith('data:image/')) row.querySelector('img')!.src = wallet.icon
      row.append(wallet.name)
      row.onclick = () => connect(wallet, then)
    })
  }
  // Phone wallets open Wyklo in a browser of their own, where they can sign.
  function install(next = 'live') {
    const phone = matchMedia(touchQuery).matches
    const page = encodeURIComponent(location.origin + '/app?' + next)
    const from = encodeURIComponent(location.origin)
    const links = phone
      ? [
          ['Phantom', `https://phantom.com/ul/browse/${page}?ref=${from}`],
          ['Backpack', `https://backpack.app/ul/v1/browse/${page}?ref=${from}`],
        ]
      : [
          ['Phantom', 'https://phantom.com/download'],
          ['Backpack', 'https://backpack.app/download'],
        ]
    modal(
      phone ? 'Open in your wallet' : 'Get a wallet',
      rows(
        links,
        ([name, href]) =>
          `<a class="lineitem walletRow" href="${href}" rel="noreferrer" ${phone ? '' : 'target="_blank"'}>${name}</a>`,
      ) +
        `<p>${phone ? 'Wyklo opens inside the app, ready to trade.' : 'Already have one? Turn it on for this site, then reload.'}</p>`,
      sheet(),
    )
  }
  // The wallet's own address, watched until money lands in it.
  function deposit() {
    const owner = address()
    if (!owner) return
    let before = held?.USD
    modal(
      'Deposit USDC',
      `<div id="depositCode">${qrCode(owner)}</div><button id="copyAddress" aria-label="Copy your wallet address"><code>${owner}</code>${icon('copy')}</button><p>Send USDC on Solana. It shows up here in dollars.</p>`,
      sheet(),
    )
    const code = $('depositCode')
    on('copyAddress', () =>
      navigator.clipboard.writeText(owner).then(
        () => notify('Address copied'),
        () => getSelection()?.selectAllChildren($('copyAddress').firstElementChild!),
      ),
    )
    async function watch() {
      while (code.isConnected && !dialog.inert) {
        await wait(depositCheckMs)
        if (document.hidden || !code.isConnected) continue
        await refresh()
        before ??= held?.USD
        const added = BigInt(held?.USD ?? 0) - BigInt(before ?? 0)
        if (added <= 0n || address() !== owner || !code.isConnected) continue
        close()
        notify(money(Number(added) / 10 ** decimalsOf('USD')) + ' arrived')
      }
    }
    void watch()
  }
  // A wallet can finish loading after the page asks for it.
  getWallets().on('register', () => {
    void link.reconnect()
    if (dialog.open && ['choose', 'get', 'open'].includes(dialog.dataset.view ?? '')) choose()
  })

  // Jupiter only shows a wallet's orders to that wallet, so seeing them takes a signature once a visit.
  // Nothing here asks Wyklo's server, so it works even where or when Live doesn't.
  async function openLimits() {
    // A wallet from the last visit may still be on its way.
    if (!address()) await link.reconnect()
    if (!address()) return choose(openLimits)
    if (limits.known) {
      void limits.refresh().catch(() => {})
      return ticket.openOrders()
    }
    modal(
      'Limit orders',
      `<p id="limitsNote" role="status">Sign in with your wallet to see your limit orders. No money moves.</p>
       <button id="showLimits" class="primary">Sign in</button>`,
      'orders',
    )
    const note = $('limitsNote')
    const button = $('showLimits')
    async function show() {
      if (button.ariaBusy === 'true') return
      button.ariaBusy = 'true'
      setText(button, 'Check your wallet')
      const here = () => note.isConnected && dialog.open && !dialog.inert
      try {
        await limits.show({ asking() {}, sent() {} })
        if (here()) ticket.openOrders()
      } catch (e) {
        const said = e instanceof Stopped && e.reason === 'failed' && e.message
        const declined = e instanceof Stopped && e.reason === 'canceled'
        if (!declined) setText(note, said || 'Couldn’t get your orders. They’re safe. Try again.')
        button.ariaBusy = 'false'
        setText(button, declined ? 'Sign in' : 'Try again')
      }
    }
    button.onclick = show
    void show()
  }
  async function cancelLimit(order: LimitOrder, waiting: (text: string) => void) {
    waiting('Canceling')
    try {
      await limits.cancel(order, {
        asking: (what) => waiting(what === 'sign in' ? 'Sign in with your wallet' : approving),
        sent: () => waiting('Returning your money'),
      })
    } catch (e) {
      const why = e instanceof Stopped ? e.reason : 'failed'
      if (why === 'canceled') throw Error('Not approved. Try again when you’re ready.')
      if (why === 'silent') throw Error('No answer from your wallet. Try again.')
      if (why === 'unknown') throw Error('Still on its way back. This list keeps checking.')
      throw e
    }
  }
  const limitsRow = () => {
    const { orders = [] } = limits.known || {}
    const back = orders.some((o) => o.state === 'returning')
    const caption = back
      ? 'Money to take back'
      : orders.length
        ? orders.length + ' open'
        : limits.known
          ? 'None open'
          : undefined
    return item('Limit orders', caption, 'id="limitOrders"')
  }

  // Everything the portfolio shows follows from this, so it is drawn again only when this changes.
  const walletState = () => {
    const shown = balance()
    const rates = keys(shown ?? {}).map((symbol) => ticket.rate(symbol).per)
    return JSON.stringify([address(), shown, rates, trouble, phase, problem, limits.orders])
  }
  const walletOpen = () =>
    dialog.open && !dialog.inert && ['portfolio', 'wallet'].includes(dialog.dataset.view ?? '')
  function portfolio() {
    drawn = walletState()
    const owner = address()
    if (!owner || (!held && trouble)) return walletStep(!!owner)
    const known = balance()
    const list = known && holdings(owner, known, ticket.rate)
    const total = '<div class="total"><h2 id="portfolioTotal"></h2></div>'
    modal(
      'Wallet · ' + short(owner),
      (list ? total + holdingRows(list) : pendingHoldings()) +
        limitsRow() +
        item('Deposit', '', 'id="deposit"') +
        visit(owner) +
        (link.candidates().length > 1 ? item('Use another wallet', '', 'id="changeWallet"') : '') +
        item('Disconnect', '', 'id="disconnect"'),
      'portfolio',
    )
    if (list) {
      updateHoldings(list)
      rememberLines(list)
    }
    if ($('changeWallet')) on('changeWallet', () => choose())
    on('limitOrders', openLimits)
    on('deposit', deposit)
    on('disconnect', disconnect)
  }
  // Without a balance to wait for, say what is missing and offer the way to it.
  function walletStep(connected: boolean) {
    const waiting = phase === 'connecting'
    const [text, step, act] = !connected
      ? [problem || 'See what your wallet holds and what it’s worth.', 'Connect wallet', () => choose()]
      : trouble === 'barred'
        ? ['This wallet can’t trade on Wyklo.', 'Disconnect', disconnect]
        : ['Couldn’t read your balance.', 'Try again', () => void refresh()]
    modal(
      'Portfolio',
      `<p>${text}</p><button id="walletStep" class="primary" aria-busy="${waiting}">${waiting ? 'Check your wallet' : step}</button>` +
        // Whatever keeps a wallet from trading, its open orders can always be canceled.
        (connected ? limitsRow() : ''),
      'portfolio',
    )
    on('walletStep', act)
    if (connected) on('limitOrders', openLimits)
  }
  function disconnect() {
    close()
    problem = ''
    link.disconnect()
    notify('Wallet disconnected')
  }
  // Orders placed since the page opened, each with its record on Solana.
  function visit(owner: string) {
    const orders = fills.get(owner)
    if (!orders) return ''
    const list = rows(orders, ({ trade, what, signature }) => {
      const text = `<span>${side(trade.buy, true)}${what}</span><span>${money(trade.dollars)}</span>`
      return signature
        ? `<a class="between" href="https://solscan.io/tx/${encodeURIComponent(signature)}" target="_blank" rel="noreferrer" title="View on Solscan">${text}</a>`
        : `<div class="between">${text}</div>`
    })
    return '<h3>This visit</h3>' + list
  }

  void link.reconnect()
  if (outstanding()) void follow()
  dialog.addEventListener('close', () => {
    if (!dialog.open && !tradePanel.open && phase === 'connecting') cancel?.abort()
  })
  // Closing the ticket is a no, unless the order is already on its way.
  tradePanel.addEventListener('close', () => {
    if (!tradePanel.open) cancel?.abort()
  })
  return {
    account,
    sellable,
    face,
    busy,
    portfolio() {
      if (!busy()) problem = ''
      void refresh()
      portfolio()
    },
    place,
    placeLimit,
    prepareLimit: limits.prepare,
    limits: {
      get orders() {
        return limits.orders
      },
      open: openLimits,
      // Whether there are orders this visit hasn't seen yet.
      unseen: () => !limits.known && hasLimits(address()),
      others: () => (limits.known ? limits.known.others : 0),
      has: limits.has,
      move: limits.move,
      cancel: cancelLimit,
    },
    refresh,
    // Prices and share counts move on their own.
    poll: redraw,
    stop: () => cancel?.abort(),
    // A new amount or a new visit leaves the last problem behind.
    forget: () => (problem = ''),
    taker: () => link.current?.taker,
    history: () => (fills.get(address() ?? '') ?? []).map(({ trade }) => trade),
    wallet: () => (address() ? short(address()!) : ''),
    // The one button. True once all that is left is to place the order.
    press({ symbol, buy, available }: Draft) {
      if (busy()) return false
      // Trying again puts the estimate back in place of what went wrong.
      if (problem) go('idle')
      if (phase === 'unsure') void follow(undefined, true)
      else if (ticket.allowed(symbol) === false) ticket.paper()
      else if (!address()) choose()
      else if (trouble === 'unreadable') void refresh()
      else if (buy && !available && balance()) deposit()
      else return true
      return false
    },
  }
}
