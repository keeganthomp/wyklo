import { type Mark, recordBasis, balances } from './positions.ts'
import {
  type Ticket,
  type Order,
  type ActiveTrigger,
  type Submission,
  triggerSlippageBps,
  triggerLifetimeDays,
} from './contracts.ts'
import { type Connection, type TradingWallet, signing, signOrder } from './wallet.ts'
import {
  type PendingOrder,
  outstanding,
  OrderBlocked,
  previous,
  submitOnce,
  checkOrder,
  canDismiss,
} from './intent.ts'
import { type PreparedOrder, reviewOrder, proceeds, estimate } from './orders.ts'
import * as triggers from './triggers.ts'
import type { Trade } from '../rooms/protocol.ts'
import { budget, measure, measureReceipt, sample, metrics, dispatch as execute } from './execution.ts'
import { getWallets } from '@wallet-standard/app'
import { assets } from '../market/assets.ts'
import { money, price } from '../shared/format.ts'
import { dialog, modal, close, toast } from '../ui/dialogs.ts'

type Action = () => void
interface ReviewRequest extends Ticket {
  orderId?: string
  prepared?: PreparedOrder
  recovery?: { address: string; entry: PendingOrder }
  fast?: boolean
}
interface ReviewActions {
  changed: Action
  clear: Action
  filled?: (trade: Trade) => void
  build: () => Order | ActiveTrigger
  solPrice?: () => number | undefined
}
type Review =
  | { kind: 'market'; order: Order; quote: Extract<Submission, { op?: undefined }> }
  | { kind: 'price'; order: Order; quote: Extract<Submission, { op: 'price' }> }
  | { kind: 'cancel'; order: ActiveTrigger; quote: Extract<Submission, { op: 'cancel' }> }

const wallets = getWallets()
let connected: Connection | null = null
let pending = false
let unsubscribe: (() => void) | undefined
let session: ReturnType<typeof budget> | undefined
function quick() {
  if (
    session &&
    (Date.now() >= session.until ||
      session.address !== connectedAddress() ||
      (!pending && !session.remaining))
  )
    stopQuick()
  return session
}
function stopQuick() {
  session = undefined
}
const fills = new Map<string, Trade[]>()
const history = () => fills.get(connectedAddress() ?? '') || []
function connectedAddress() {
  return connected?.wallet.accounts.includes(connected.account) ? connected.account.address : undefined
}
const line = (label: string, value: string) =>
  `<div class="between"><span>${label}</span><span>${value}</span></div>`
const short = (address: string) => address.slice(0, 4) + '…' + address.slice(-4)
const feeLabel = (value: number) => (value > 0 && value < 0.01 ? '&lt;$0.01' : money(value))
function receipt(review: Review, solPrice?: number) {
  const { symbol, buy } = review.order
  if (review.kind === 'cancel')
    return '<p>Cancel this trigger and withdraw remaining funds to your wallet. Check the withdrawal in your wallet.</p>'
  if (review.kind === 'price')
    return (
      line(buy ? 'Buy below' : 'Sell above', price(symbol, review.order.target)) +
      line('Expires', triggerLifetimeDays + ' days') +
      line('Price tolerance', triggerSlippageBps / 100 + '%') +
      '<p>Approving deposits funds in Jupiter’s custodial vault managed by Privy. Orders run with Wyklo closed. The execution price can differ from your target. Fees apply.</p>'
    )
  const { order, quote: q } = review
  const { input, fill, network, net } = estimate(order, q, solPrice)
  return (
    line('Est. fill per ' + symbol, price(symbol, fill)) +
    line(buy ? 'Estimated value' : 'Estimated proceeds', money(q.value)) +
    line('Minimum before network costs', money(proceeds(order, q.otherAmountThreshold))) +
    line('Trading fee included', feeLabel((input * (q.feeBps ?? NaN)) / 10000)) +
    line('Network and setup', feeLabel(network)) +
    (!buy && network > 0 ? line('After costs', money(net)) : '') +
    `<button class="wallet">Wallet · ${short(q.taker)} · Change</button>
       <details><summary>Settlement details</summary><p>${assets[symbol].name} and USDC on Solana via Jupiter. Dollar values are estimates. Network costs are separate. Check the amounts in your wallet.</p><p>${assets[symbol].mint}</p></details>`
  )
}

function flow(title: string, changed: Action, ready: Action) {
  modal(title, '<div class="receipt"></div>')
  const pane = dialog.querySelector<HTMLElement>('.receipt')!
  const controller = new AbortController()
  const open = () => pane.isConnected && dialog.open && !dialog.inert
  let timer: number
  dialog.addEventListener(
    'close',
    () => {
      clearTimeout(timer)
      controller.abort()
    },
    { once: true },
  )
  function action(content: string, label: string, next?: Action) {
    if (!open()) return
    clearTimeout(timer)
    pane.innerHTML = content + '<button class="primary"></button>'
    const button = pane.lastElementChild as HTMLButtonElement
    button.textContent = label
    button.disabled = !next
    button.onclick = () => {
      if (button.isConnected && open()) next?.()
    }
  }
  function choose() {
    clearTimeout(timer)
    unsubscribe?.()
    connected = null
    changed()
    stopQuick()
    pane.innerHTML = '<p>Choose a wallet. Connecting does not authorize a trade.</p>'
    const candidates = wallets
      .get()
      .filter(
        (w): w is TradingWallet =>
          w.chains.includes('solana:mainnet') &&
          !!w.features[signing] &&
          !!w.features['standard:connect'],
      )
    for (const wallet of candidates) {
      const b = document.createElement('button')
      b.className = 'lineitem'
      b.textContent = wallet.name
      b.onclick = async () => {
        action('', 'Connecting…')
        try {
          const { accounts } = await wallet.features['standard:connect'].connect()
          if (!open()) return
          const account = accounts.find(
            (a) => a.chains.includes('solana:mainnet') && a.features.includes(signing),
          )
          if (!account || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account.address)) throw Error()
          connected = { wallet, account }
          unsubscribe = wallet.features['standard:events']?.on('change', () => {
            if (!connectedAddress()) stopQuick()
            changed()
          })
          changed()
          ready()
        } catch {
          action('<p>Wallet unavailable or connection canceled.</p>', 'Choose wallet', choose)
        }
      }
      pane.append(b)
    }
    if (!candidates.length) {
      const home = encodeURIComponent(location.origin)
      const app = encodeURIComponent(location.origin + '/app')
      pane.innerHTML = `<p>Open Wyklo in a wallet browser or enable a wallet extension. Return here to connect.</p>
        <a href="https://backpack.app/ul/v1/browse/${app}?ref=${home}" rel="noreferrer">Open in Backpack</a>
        <a href="https://phantom.com/ul/browse/${app}?ref=${home}" rel="noreferrer">Open in Phantom</a>
        <button class="minor">Check again</button>`
      pane.querySelector('button')!.onclick = choose
    }
  }
  return {
    action,
    pane,
    open,
    choose,
    controller,
    schedule(fn: Action, delay: number) {
      clearTimeout(timer)
      timer = setTimeout(fn, delay)
    },
  }
}

function quickSetup(changed: Action) {
  const { action, pane, choose } = flow('Quick trade', changed, ready)
  function ready() {
    const address = connectedAddress()
    if (!address) return choose()
    action(
      '<p>Skip Wyklo’s review for market orders for 10 minutes in this tab. Your wallet may still prompt. The total covers order amounts, excluding network fees.</p><label class="field">Total cap · USD<input id="cap" inputmode="numeric" placeholder="0" autocomplete="off"></label><p role="alert"></p>',
      'Enable for ' + short(address),
      () => {
        try {
          const input = pane.querySelector('input')!.value
          if (address !== connectedAddress()) throw Error('Wallet changed. Please reconnect.')
          session = budget(address, /^\d+$/.test(input) ? Number(input) : 0)
          close()
        } catch (e) {
          pane.querySelector('[role=alert]')!.textContent =
            e instanceof Error ? e.message : 'Invalid spending cap.'
        }
      },
    )
  }
  ready()
}

function portfolio({
  mark,
  paper,
  changed,
  inPaper,
}: {
  mark: Mark
  paper: Action
  changed: Action
  inPaper: boolean
}) {
  const { action, open, pane, choose } = flow(
    inPaper ? 'Live balances · Trading in Paper' : 'Live portfolio',
    changed,
    load,
  )
  async function load() {
    const address = connectedAddress()
    if (!address) return choose()
    action('', 'Loading balances…')
    let rows: Awaited<ReturnType<typeof balances>>['rows'],
      realized,
      unavailable = false
    try {
      ;({ rows, realized } = await balances(address, mark))
    } catch {
      if (!open()) return
      rows = []
      unavailable = true
    }
    if (!open()) return
    if (address !== connectedAddress()) return choose()
    const total = unavailable ? NaN : rows.reduce((sum, row) => sum + row.value, 0)
    const rates = ['Quote reuse', 'Quote failures', 'Unconfirmed', 'Reconciled failure']
    const percentage = (name: string) => Number(name === 'Slippage' || rates.includes(name))
    const stats = metrics()
      .sort((a, b) => percentage(a.name) - percentage(b.name))
      .map(({ name, count, median, p95, mean }) =>
        line(
          name + ' · ' + count,
          rates.includes(name)
            ? (mean * 100).toFixed(1) + '%'
            : name === 'Slippage'
              ? median.toFixed(2) + '%'
              : Math.round(median) + ' / ' + Math.round(p95) + ' ms',
        ),
      )
      .join('')
    pane.innerHTML =
      '<div class="total"><p>Supported holdings</p><h2>' +
      money(total) +
      '</h2></div>' +
      (unavailable
        ? '<p>Balances unavailable. Refresh to retry.</p>'
        : realized
          ? line('Realized P&L', money(realized))
          : '') +
      rows
        .map(
          ({ symbol, value, cost, pnl }) =>
            line(symbol === 'USD' ? 'Cash' : symbol, money(value)) +
            (symbol === 'USD' ? '' : line('Cost / Open P&L', money(cost) + ' / ' + money(pnl))),
        )
        .join('') +
      '<p>Estimated in dollars. Cost and open P&L cover matching Wyklo purchases on this browser. External holdings, network fees and pending deposits are excluded from cost.</p>' +
      '<button class="lineitem" id="triggers">Manage price triggers</button>' +
      '<details><summary>Execution stats</summary><p>Market orders in this tab · p50 / p95</p>' +
      (stats
        ? stats +
          '<p>Signing includes wallet approval. Submission covers server checks and recording the order. Confirmation includes broadcast. Signed to receipt includes network time.</p>'
        : '<p>No live market orders yet.</p>') +
      '</details>' +
      '<button class="wallet">Change wallet · ' +
      short(address) +
      '</button><button class="minor" id="reload">Refresh</button><button class="minor" id="paperView">' +
      (inPaper ? 'Back to Paper' : 'Switch to Paper') +
      '</button>'
    pane.querySelector<HTMLButtonElement>('.wallet')!.onclick = choose
    pane.querySelector<HTMLButtonElement>('#reload')!.onclick = load
    pane.querySelector<HTMLButtonElement>('#paperView')!.onclick = paper
    pane.querySelector<HTMLButtonElement>('#triggers')!.onclick = async () => {
      action(
        '<p>Verify ownership in your wallet to see active Jupiter triggers.</p>',
        'Checking orders…',
      )
      try {
        const orders = await triggers.activeOrders(connected!, open)
        if (!open() || connectedAddress() !== address) return
        action(
          orders.length ? '' : '<p>No active price triggers for supported markets.</p>',
          'Back',
          load,
        )
        for (const order of orders) {
          const b = document.createElement('button')
          b.className = 'lineitem'
          b.textContent =
            (order.buy ? 'Buy ' : 'Sell ') +
            order.symbol +
            ' at ' +
            price(order.symbol, order.target) +
            ' · ' +
            order.state +
            ' · Cancel'
          b.onclick = () => openReview(order, { build: () => order, clear: () => {}, changed })
          pane.lastElementChild!.before(b)
        }
      } catch {
        action('<p>Could not retrieve triggers. Verify your wallet and try again.</p>', 'Back', load)
      }
    }
  }
  load()
}

function openReview(
  { symbol, buy, dollars, prepared, recovery, target, orderId, fast }: ReviewRequest,
  { build, solPrice, clear, filled, changed }: ReviewActions,
) {
  const started = Date.now()
  if (pending) return toast('Check your wallet for the previous order.')
  const intent = crypto.randomUUID()
  const title = orderId
    ? 'Cancel trigger'
    : recovery
      ? 'Previous order'
      : (buy ? 'Buy ' : 'Sell ') + symbol
  const { action, pane, open, controller, choose, schedule } = flow(title, changed, load)
  let reviewing = true
  let checks = 0
  function remember(address: string, at: number) {
    const trade = { symbol, buy, dollars, at, paper: false }
    const recent = fills.get(address) || []
    recent.unshift(trade)
    fills.set(address, recent.slice(0, 200))
    filled?.(trade)
  }
  const amount = orderId ? price(symbol, target) : '<h2>' + money(dollars) + '</h2>'
  function unresolved(address: string, entry: PendingOrder, current = false, detail = '') {
    reviewing = false
    if (!open()) return toast('Order unconfirmed. Check wallet activity before trading again.')
    const when = new Date(entry.at).toLocaleString()
    const description =
      '<p>Order at ' +
      when +
      ' · ' +
      short(address) +
      '</p><p>Confirmation unknown. This order may have filled. Live trading is paused for this wallet.</p>'
    async function check(reviewed: boolean) {
      if (!open()) return
      action(description, 'Checking…')
      let status
      try {
        status = await checkOrder(address, entry.id, reviewed)
      } catch {
        // Keep the order unresolved until a definitive receipt arrives.
      }
      if ((!entry.op || entry.op === 'market') && (status === 'failed' || status === 'confirmed'))
        sample('Reconciled failure', Number(status === 'failed'))
      if (current && !entry.op && status === 'confirmed') remember(address, entry.at)
      if (!open()) return
      if (!status)
        return unresolved(
          address,
          entry,
          current,
          '<p>No final result yet. Check your wallet activity.</p>',
        )
      const message = {
        confirmed:
          entry.op === 'price'
            ? 'Trigger created.'
            : entry.op === 'cancel'
              ? 'Trigger canceled.'
              : 'Order confirmed. Do not place it again.',
        deposited: 'Transaction confirmed. Check active triggers in your portfolio.',
        failed: 'Order failed on Solana. You can start a new order.',
        reviewed: 'Previous ticket closed. Nothing was resent.',
        changed: 'Order updated in another tab. Check your wallet.',
      }
      action('<p>' + message[status] + '</p>', 'Done', close)
    }
    action(
      description + detail,
      entry.signature || entry.intent ? 'Check status' : 'Close',
      entry.signature || entry.intent ? () => check(false) : close,
    )
    if (canDismiss(entry)) {
      const done = document.createElement('button')
      done.className = 'minor'
      done.textContent = 'I verified the result in my wallet'
      done.onclick = () => check(true)
      pane.append(done)
    } else {
      const note = document.createElement('p')
      note.textContent =
        'If status stays unknown, verify it in your wallet. Manual confirmation unlocks three minutes after submission.'
      pane.append(note)
      const wait = entry.at + 180001 - Date.now()
      const delay = Math.min(1500 * 2 ** checks++, 30000)
      if (delay < wait) schedule(() => check(false), delay)
      else schedule(() => unresolved(address, entry, current, detail), wait)
    }
  }
  async function load() {
    if (!open()) return
    if (!connected || !connectedAddress()) {
      fast = false
      return choose()
    }
    const connection = connected
    const { wallet, account } = connection
    const start = performance.now()
    action(amount, target ? 'Preparing trigger…' : 'Checking price…')
    let review: Review
    let quoting = false
    try {
      const last = previous(account.address)
      if (last && !last.closed) {
        clear()
        return unresolved(account.address, last)
      }
      const input = build()
      if (input.symbol !== symbol || input.buy !== buy || input.dollars !== dollars)
        return action('<p>The ticket changed. Please review it again.</p>', 'Back', close)
      const candidate = prepared
      prepared = undefined
      if (target) {
        if ('orderId' in input) {
          const quote = await triggers.cancelTrigger(connection, input, open)
          review = { kind: 'cancel', order: input, quote: { ...quote, intent, started } }
        } else {
          const order = { ...input, target }
          const quote = await triggers.createTrigger(connection, order, open)
          review = { kind: 'price', order, quote: { ...quote, intent, started } }
        }
      } else {
        if ('orderId' in input) throw Error('Invalid order')
        quoting = true
        const quoted = await reviewOrder(candidate, input, controller.signal, account.address)
        const { taker, transaction, requestId, otherAmountThreshold } = quoted
        if (!taker || !transaction || !requestId || !otherAmountThreshold)
          throw Error('Missing order details.')
        const minimum = proceeds(input, otherAmountThreshold)
        review = {
          kind: 'market',
          order: input,
          quote: {
            ...quoted,
            taker,
            transaction,
            requestId,
            otherAmountThreshold,
            minimum,
            intent,
            started,
          },
        }
        sample('Quote', quoted.quoteMs)
        sample('Quote reuse', Number(quoted.reused))
        sample('Quote failures', 0)
      }
    } catch (e) {
      fast = false
      if (quoting && open()) sample('Quote failures', 1)
      const blocked = e instanceof OrderBlocked
      action('<p></p>', blocked ? 'Close' : 'Refresh price', blocked ? close : load)
      if (open())
        pane.firstElementChild!.textContent = !(e instanceof Error)
          ? 'Order unavailable.'
          : target && 'status' in e && (e.status === 401 || e.status === 403)
            ? 'Price triggers unavailable. Jupiter authorization is required. Nothing sent.'
            : e.name === 'TimeoutError'
              ? 'Price request timed out. Nothing sent.'
              : e instanceof TypeError
                ? 'Could not reach the market. Check your connection.'
                : e.message
      return
    }
    if (!open()) return
    if (review.kind === 'market') measure('Review wait', start)
    const { order, quote: q } = review

    const refresh = () =>
      action(amount + '<p>This price expired. Nothing was sent.</p>', 'Refresh price', load)
    async function approve() {
      if (pending || !open()) return
      if (Date.now() >= q.expires) return refresh()
      pending = true
      action(amount, 'Check your wallet…')
      let release: Action | undefined,
        sent = false,
        signedAt = 0,
        result
      try {
        result = await submitOnce(
          q,
          started,
          async () => {
            if (!open()) return
            if (fast) {
              const cap = quick()
              if (q.op || !cap?.allowed(q, order)) throw new OrderBlocked('Review this trade manually.')
              release = cap.reserve(q, order)
            }
            const signingAt = performance.now()
            const signed = await signOrder(wallet, account, q)
            signedAt = performance.now()
            if (review.kind === 'market') measure('Signing', signingAt, signedAt)
            if (!open()) return
            if (fast && (!session || session.address !== account.address || Date.now() >= session.until))
              throw new OrderBlocked('Quick trade expired. Nothing sent.')
            return signed
          },
          (bytes) => {
            reviewing = false
            sent = true
            const confirmation = execute(q, bytes, order, q.op ? q.token : undefined)
            action(amount + '<p role="status">Submitted · Waiting for confirmation</p>', 'Confirming…')
            clear()
            return confirmation
          },
        )
      } catch (e) {
        if (review.kind === 'market' && sent && !(e instanceof OrderBlocked)) sample('Unconfirmed', 1)
        fast = false
        let last
        try {
          last = previous(account.address)
        } catch {
          // Storage may be unavailable. Fall back to the dispatch state below.
        }
        if (last && !last.closed) {
          clear()
          return unresolved(account.address, last, sent && last.id === q.requestId)
        }
        if (sent && !(e instanceof OrderBlocked))
          return open()
            ? action('<p>Check wallet activity. Do not send again.</p>', 'Close', close)
            : toast('Check wallet activity.')
        if (!open()) return
        if (e instanceof OrderBlocked) {
          clear()
          action('<p></p>', 'Close', close)
          pane.firstElementChild!.textContent = e.message
        } else {
          const message =
            Date.now() >= q.expires
              ? 'Price expired.'
              : e instanceof Error &&
                  (('code' in e && e.code === 4001) || /cancel|reject/i.test(e.message))
                ? 'Approval canceled.'
                : 'Could not verify wallet approval.'
          action('<p>' + message + ' Nothing sent.</p>', 'Refresh price', load)
        }
        return
      } finally {
        if (!sent) release?.()
        pending = false
      }
      if (!result) return
      if (review.kind !== 'market') {
        if (!open()) clear()
        const message = orderId ? 'Trigger canceled.' : 'Trigger created. Manage it in Live portfolio.'
        return open() ? action('<p>' + message + '</p>', 'Done', close) : toast(message)
      }
      measureReceipt(signedAt, result)
      sample('Unconfirmed', 0)
      const received = proceeds(review.order, result.totalOutputAmount ?? result.outputAmountResult)
      sample('Slippage', (100 * (review.quote.value - received)) / review.quote.value)
      if (!open()) {
        clear()
        toast(title + ' confirmed')
      } else
        action(
          amount +
            '<p>Order confirmed.</p>' +
            (Number.isFinite(received)
              ? line('Received at review prices', money(received)) +
                line('Difference from estimate', money(received - review.quote.value))
              : ''),
          'Done',
          close,
        )
      remember(account.address, Date.now())
      recordBasis(account.address, review.order, result)
    }
    if (fast && !q.op && quick()?.allowed(q, order)) return approve()
    fast = false
    action(amount + receipt(review, solPrice?.()), 'Approve in wallet', approve)
    const change = pane.querySelector<HTMLButtonElement>('.wallet')
    if (change) change.onclick = choose
    schedule(refresh, q.expires - Date.now())
  }
  if (recovery) return unresolved(recovery.address, recovery.entry)
  load()
  return () => {
    if (!reviewing || !open()) return
    controller.abort()
    // Disconnect the old pane so late quotes or wallet signatures cannot continue.
    modal('Market changed', '<p>This ' + symbol + ' review ended. Nothing was sent.</p>')
  }
}

export default {
  minTrigger: triggers.minTrigger,
  triggerTarget: triggers.triggerTarget,
  outstanding,
  quick,
  stopQuick,
  history,
  connectedAddress,
  quickSetup,
  portfolio,
  openReview,
}
