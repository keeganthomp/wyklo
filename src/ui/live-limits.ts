import type { LimitOrder, Order } from '../trading/contracts.ts'
import { limitIssue } from '../trading/paper.ts'
import type { Ticker } from '../market/assets.ts'
import {
  type Ended,
  type LimitDesk,
  limitDesk,
  type OpenLimits,
  type Steps,
} from '../trading/trigger.ts'
import type { Connection, Taker } from '../trading/wallet.ts'
import { limitOrders } from '../shared/limits.ts'
import { money } from '../shared/format.ts'
import { rememberLimits } from '../trading/limit-wallets.ts'
import { Stopped } from '../trading/attempt.ts'
import type { Draft } from './ticket-view.ts'

const checkMs = 8000
// An order placed elsewhere can fail and still hold money, so look through the past now and then too.
const thoroughMs = 5 * 60_000

// Why Jupiter wouldn't take this limit, before anyone is asked to approve it.
export function limitProblem({ buy, mark, amount }: Draft, lamports: string) {
  if ((buy ? amount : amount * mark) < limitOrders.dollars)
    return `Limit orders start at ${money(limitOrders.dollars, 0)}`
  if (Number(lamports) < limitOrders.lamports)
    return `Keep ${limitOrders.lamports / 1e9} SOL for network costs`
  return ''
}

interface Hooks {
  connection(): (Connection & { taker: Taker }) | undefined
  shares(symbol: Ticker): number | undefined
  mark(symbol: Ticker): number | undefined
  // The orders are different now.
  changed(): void
  // An order left the list by itself.
  ended(order: LimitOrder, how: Ended): void
  // Money came back to the wallet.
  returned(order: LimitOrder): void
}

// The connected wallet's live limit orders, kept current while someone is looking.
export function liveLimits({ connection, shares, mark, changed, ended, returned }: Hooks) {
  let desk: LimitDesk | undefined
  let book: OpenLimits | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let reads = 0
  let thorough = 0

  function current() {
    const wallet = connection()
    if (desk?.address !== wallet?.taker.address) {
      desk = wallet && limitDesk(wallet)
      book = undefined
      thorough = 0
      clearTimeout(timer)
    }
    return desk
  }
  function required() {
    const mine = current()
    if (!mine) throw new Stopped('failed', 'Connect your wallet first.')
    return mine
  }
  function schedule() {
    clearTimeout(timer)
    if (book?.orders.length) timer = setTimeout(() => void check(), checkMs)
  }
  // What just happened here is known before Jupiter's list says so. A read from before it is out of date.
  function set(next: OpenLimits) {
    reads++
    book = next
    if (desk) rememberLimits(desk.address, next.orders.length + next.others > 0)
    changed()
    schedule()
  }
  // Read the list again. Without an answer the last one stays, since the orders are still there.
  async function refresh() {
    const mine = current()
    if (!mine?.signedIn) return
    clearTimeout(timer)
    const reading = ++reads
    const latest = () => mine === desk && reading === reads
    try {
      const started = Date.now()
      const all = started - thorough > thoroughMs
      const listed = book?.orders ?? []
      const {
        orders,
        others,
        ended: ends,
      } = await mine.open(
        shares,
        listed.map(({ id }) => id),
        all,
      )
      if (!latest()) return
      if (all) thorough = started
      const gone = listed.filter((o) => !orders.some(({ id }) => id === o.id))
      // An order that is in neither list yet is still somebody's money, so it stays.
      const held = [...gone.filter(({ id }) => !ends.has(id)), ...orders]
      // Whoever is editing an order holds on to the object, so keep the ones that didn't change.
      const same = (a: LimitOrder, b: LimitOrder) => JSON.stringify(a) === JSON.stringify(b)
      const next = held.map((o) => book?.orders.find((old) => same(old, o)) ?? o)
      const news =
        !book ||
        others !== book.others ||
        next.length !== book.orders.length ||
        next.some((o, i) => o !== book!.orders[i])
      if (news) set({ orders: next, others })
      for (const order of gone) {
        const how = ends.get(order.id)
        if (how) ended(order, how)
      }
    } finally {
      if (latest()) schedule()
    }
  }
  const check = () => (document.hidden ? schedule() : refresh().catch(() => {}))
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && book?.orders.length) void check()
  })

  return {
    get known() {
      return current() && book
    },
    get orders(): LimitOrder[] {
      return (current() && book?.orders) || []
    },
    has: (order: LimitOrder) => !!book?.orders.some(({ id }) => id === order.id),
    get signedIn() {
      return !!current()?.signedIn
    },
    refresh,
    prepare: (order: Order) => current()?.prepare(order),
    async show(steps: Steps) {
      await required().signIn(steps)
      await refresh()
    },
    async place(order: Order, steps: Steps) {
      const mine = required()
      const sent = () => {
        // Even if this page closes now, the next visit knows to look.
        rememberLimits(mine.address, true)
        steps.sent()
      }
      const placed = await mine.place(order, { ...steps, sent })
      // On the chart at once. The next check fills in anything else.
      if (!placed.id) await refresh().catch(() => {})
      else if (mine === desk)
        set({ orders: [placed, ...(book?.orders ?? [])], others: book?.others ?? 0 })
      return placed
    },
    async move(order: LimitOrder, limit: number) {
      const market = mark(order.symbol)
      if (market === undefined) throw Error('Waiting for a fresh price.')
      const issue = limitIssue({ ...order, limit }, market)
      if (issue) throw Error(issue)
      await required().move(order, limit)
      if (book)
        set({ ...book, orders: book.orders.map((o) => (o.id === order.id ? { ...o, limit } : o)) })
    },
    async cancel(order: LimitOrder, steps: Steps) {
      try {
        await required().cancel(order, steps)
      } catch (e) {
        // It may have stopped halfway, and the list says where the money is.
        await refresh().catch(() => {})
        throw e
      }
      if (book) set({ ...book, orders: book.orders.filter((o) => o.id !== order.id) })
      returned(order)
    },
  }
}
