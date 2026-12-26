import { getWallets } from '@wallet-standard/app'
import type { Trade } from '../rooms/protocol.ts'
import type { Balances, Order, Receipt } from '../trading/contracts.ts'
import { type Ticker, tradable } from '../market/assets.ts'
import { money, size } from '../shared/format.ts'
import { HttpError } from '../shared/api.ts'
import { keys } from '../shared/keys.ts'
import { patience, Stopped, wait } from '../trading/attempt.ts'
import { readBalances } from '../trading/execution.ts'
import { checkOrder, outstanding, overdue, type PendingOrder } from '../trading/intent.ts'
import { placeOrder } from '../trading/live.ts'
import { type Estimate, type PreparedOrder, proceeds } from '../trading/orders.ts'
import { newAccount, type PaperAccount } from '../trading/paper.ts'
import { amountsOf, decimalsOf, holdings, type Mark } from '../trading/positions.ts'
import { type TradingWallet, walletLink } from '../trading/wallet.ts'
import { close, dialog, dismiss, item, modal, notify, tradePanel } from './dialogs.ts'
import { $, on, rows, touchQuery } from './dom.ts'
import { holdingRows, updateHoldings } from './holdings.ts'
import type { Fill } from './paper-chart.ts'
import { type Draft, type Face, promise } from './ticket-view.ts'

type Phase = 'idle' | 'connecting' | 'wallet' | 'sent' | 'done' | 'checking' | 'unsure'

interface Ticket {
  mark: Mark
  // Draw the ticket again.
  changed(): void
  // Start over with an empty amount.
  clear(): void
  filled(trade: Trade): void
  // Mark it on the chart, or say so when there is no room to.
  showFill(fill: Fill, message: string): void
  // Carry on with practice money.
  paper(): void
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
const short = (address: string) => address.slice(0, 4) + '…' + address.slice(-4)
const side = (buy: boolean, done = false) =>
  done ? (buy ? 'Bought ' : 'Sold ') : buy ? 'Buying ' : 'Selling '

const reasons = {
  canceled: 'Canceled. Nothing was sent.',
  silent: 'No answer from your wallet. Nothing was sent.',
  failed: 'That didn’t go through. Nothing was sent.',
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
    tradePanel.style.setProperty(
      '--middle',
      Math.round((from + to - block.top - block.bottom) / 2) + 'px',
    )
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
  const fills = new Map<string, Done[]>()
  let drawn = ''
  const link = walletLink(() => {
    held = undefined
    // Anything still waiting for the last wallet's signature is over.
    if (phase === 'wallet') cancel?.abort()
    void refresh()
  })
  const address = () => link.current?.taker.address
  const busy = () => phase !== 'idle' && phase !== 'unsure'

  function changed() {
    ticket.changed()
    if (walletOpen() && drawn !== walletState()) portfolio()
  }
  function go(next: Phase, text = '', issue = '') {
    phase = next
    label = text
    problem = issue
    settle(busy(), next !== 'connecting' && !!$('amount').value)
    changed()
  }

  async function refresh() {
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

  // The same shape as a paper account, so one ticket can size an order from either.
  function account(): PaperAccount {
    const funds: PaperAccount['funds'] = {}
    for (const symbol of keys(held ?? {})) {
      const units = BigInt(symbol === 'SOL' ? sellable('SOL') : held![symbol]!)
      // Whole cents, so a full balance never rounds up to more than there is.
      funds[symbol] =
        symbol === 'USD' ? Number(units / 10_000n) / 100 : Number(units) / 10 ** decimalsOf(symbol)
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
    if (!tradable(symbol))
      return { label: 'Switch to Paper', hint: symbol + ' is only in Paper for now' }
    if (!address()) return { label: 'Connect wallet', hint: problem || promise }
    if (trouble === 'unreadable') return { label: 'Try again', hint: 'Couldn’t read your balance' }
    if (trouble)
      return { label: 'Buy ' + symbol, hint: 'This wallet can’t trade on Wyklo', disabled: true }
    const action = (buy ? 'Buy ' : 'Sell ') + symbol
    if (!held) return { label: action, hint: 'Reading your balance', disabled: true }
    // Changing your mind isn't an error.
    if (problem)
      return { label: action, hint: problem, issue: problem !== reasons.canceled, disabled: !!error }
    if (buy && !draft.available)
      return { label: action, hint: 'Add USDC to your wallet to buy', disabled: true }
    if (error) return { label: action, hint: empty ? undefined : error, issue: !empty, disabled: true }
    if (pricing) return { label: action, hint: pricing, issue: true, disabled: true }
    if (quote && quote.value < dollars * fairShare)
      return {
        label: action + ' anyway',
        hint: `You’d get ${money(quote.value)} for ${money(dollars)}`,
        issue: true,
      }
    return { label: action }
  }

  function done(order: Order, receipt: Receipt): Done {
    const { symbol, buy, dollars } = order
    const { signature } = receipt
    const { input, output } = amountsOf(receipt)
    const units = Number(buy ? output : input) / 10 ** decimalsOf(symbol)
    const paid = Number(buy ? input : output) / 10 ** decimalsOf('USD')
    const at = Date.now()
    const trade = { symbol, buy, dollars, at, paper: false }
    if (!(units > 0 && paid > 0)) return { trade, signature, what: symbol }
    const fill = { symbol, buy, units, price: paid / units, at }
    return { trade, signature, what: size(symbol, units), fill }
  }
  // Show it on the button for a moment, then on the chart.
  async function finish(owner: string, order: Done) {
    const { trade, what, fill } = order
    fills.set(owner, [order, ...(fills.get(owner) ?? [])].slice(0, 200))
    ticket.filled(trade)
    void refresh()
    // The balance can trail the trade by a moment.
    setTimeout(refresh, 2500)
    const text = side(trade.buy, true) + what
    if (!tradePanel.open || tradePanel.inert) {
      go('idle')
      ticket.clear()
      return fill ? ticket.showFill(fill, text) : notify(text)
    }
    go('done', text)
    await wait(1100)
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
    go('wallet', 'Getting your price')
    try {
      const receipt = await placeOrder(current, order, prepared, {
        agreed: (q) => q.value >= least && proceeds(order, q.otherAmountThreshold) >= least * 0.97,
        asking: () => go('wallet', 'Approve in your wallet'),
        sent: () => go('sent', side(buy) + symbol),
        cancel: cancel.signal,
      })
      await finish(owner, done(order, receipt))
    } catch (e) {
      const reason = e instanceof Stopped ? e.reason : 'failed'
      if (reason === 'unknown') return void follow({ symbol, buy, dollars })
      const detail = e instanceof Error && e.message
      go('idle', '', detail ? detail + ' Nothing was sent.' : reasons[reason])
    }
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
      return finish(owner, { trade, what, signature: entry.signature })
    }
    void refresh()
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

  async function connect(wallet: TradingWallet) {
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
    } catch {
      go('idle', '', address() ? '' : 'Not connected. Try again when you’re ready.')
    }
  }
  // Beside the ticket, or in place of the portfolio.
  const sheet = () => (tradePanel.open ? 'wallet' : 'portfolio')
  function choose() {
    if (phase === 'connecting') return
    const found = link.candidates()
    if (found.length === 1 && !address()) return void connect(found[0])
    if (!found.length) return install()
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
      row.onclick = () => connect(wallet)
    })
  }
  // Phone wallets open Wyklo in a browser of their own, where they can sign.
  function install() {
    const phone = matchMedia(touchQuery).matches
    const page = encodeURIComponent(location.origin + '/app?live')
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
  // A wallet can finish loading after the page asks for it.
  getWallets().on('register', () => {
    void link.reconnect()
    if (dialog.open && ['choose', 'get', 'open'].includes(dialog.dataset.view ?? '')) choose()
  })

  // Everything the portfolio shows follows from this, so it is drawn again only when this changes.
  const walletState = () => JSON.stringify([address(), held, trouble, phase, problem])
  const walletOpen = () =>
    dialog.open && !dialog.inert && ['portfolio', 'wallet'].includes(dialog.dataset.view ?? '')
  function portfolio() {
    drawn = walletState()
    const owner = address()
    if (!owner || !held) return emptyPortfolio(!!owner)
    const list = holdings(owner, held, ticket.mark)
    modal(
      'Wallet · ' + short(owner),
      `<div class="total"><h2 id="portfolioTotal"></h2></div>${holdingRows(list)}${visit(owner)}` +
        (link.candidates().length > 1 ? item('Use another wallet', '', 'id="changeWallet"') : '') +
        item('Disconnect', '', 'id="disconnect"'),
      'portfolio',
    )
    updateHoldings(list)
    if ($('changeWallet')) on('changeWallet', choose)
    on('disconnect', disconnect)
  }
  // Until there is a balance to show, say what is missing and offer the way to it.
  function emptyPortfolio(connected: boolean) {
    const waiting = phase === 'connecting'
    const [text, step, act] = !connected
      ? [problem || 'See what your wallet holds and what it’s worth.', 'Connect wallet', choose]
      : trouble === 'barred'
        ? ['This wallet can’t trade on Wyklo.', 'Disconnect', disconnect]
        : trouble
          ? ['Couldn’t read your balance.', 'Try again', () => void refresh()]
          : []
    modal(
      'Portfolio',
      text
        ? `<p>${text}</p><button id="walletStep" class="primary" aria-busy="${waiting}">${waiting ? 'Check your wallet' : step}</button>`
        : '<div class="total" role="status" aria-label="Reading your balance"><h2></h2></div>',
      'portfolio',
    )
    if (act) on('walletStep', act)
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
    refresh,
    stop: () => cancel?.abort(),
    // A new amount or a new visit leaves the last problem behind.
    forget: () => (problem = ''),
    taker: () => link.current?.taker,
    history: () => (fills.get(address() ?? '') ?? []).map(({ trade }) => trade),
    wallet: () => (address() ? short(address()!) : ''),
    // The one button. True once all that is left is to place the order.
    press(symbol: Ticker) {
      if (busy()) return false
      // Trying again puts the estimate back in place of what went wrong.
      if (problem) go('idle')
      if (phase === 'unsure') void follow(undefined, true)
      else if (!tradable(symbol)) ticket.paper()
      else if (!address()) choose()
      else if (trouble === 'unreadable') void refresh()
      else return true
      return false
    },
  }
}
