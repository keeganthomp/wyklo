import { isTicker, type Currency, type Ticker } from '../market/assets.ts'
import { fresh, type Quote } from '../market/market.ts'
import { money, profit, profitTone, quantity } from '../shared/format.ts'
import { read, save } from '../shared/storage.ts'
import { $, rows, setText } from './dom.ts'
import { icon } from './icons.ts'

interface Holding {
  symbol: Currency
  units?: number
  readonly value: number
  readonly saved?: boolean
  // Still on its first price, so it waits rather than fails.
  readonly waiting?: boolean
  cost?: number
}

export function paperHoldings(
  funds: Partial<Record<Currency, number>>,
  quote: (s: Ticker) => Quote | undefined,
) {
  return Object.entries(funds)
    .filter(([, v]) => v > 0)
    .map(([s, v]): Holding => {
      if (!isTicker(s)) return { symbol: 'USD', value: v }
      return {
        symbol: s,
        units: v,
        get value() {
          return v * (quote(s)?.price ?? NaN)
        },
        get saved() {
          const q = quote(s)
          return !!q && fresh(q) === undefined
        },
        get waiting() {
          return !quote(s)
        },
      }
    })
}

// Money is a dollar figure everywhere. Tapping the icon says what those dollars really are.
export const dollarLabel = (label: string, live: boolean) =>
  `<details class="dollars"><summary>${label}${icon('info')}</summary><small>${live ? 'Held as USDC. One counts as $1.' : 'Simulated dollars, for practice.'}</small></details>`

// Tie the balance snapshot to this view. Replacing the dialog contents drops it.
const snapshots = new WeakMap<Element, Holding[]>()
function holdingLabel({ symbol, units }: Holding) {
  if (symbol === 'USD') return dollarLabel('Dollars', units !== undefined)
  return units === undefined ? symbol : quantity(symbol, units)
}

const hasCost = ({ symbol, cost }: Holding) => symbol !== 'USD' && cost !== undefined

export function holdingRows(holdings: Holding[]) {
  return rows(
    holdings,
    (row, i) =>
      `<div class="between"><span>${holdingLabel(row)}</span><span id="holding${i}"></span></div>` +
      (hasCost(row)
        ? `<div class="between"><span>Cost / Open P&L</span><span>${money(row.cost!)} / <span id="profit${i}"></span></span></div>`
        : ''),
  )
}

// The same lines before their figures are known, as many as there were last time.
const blank = (ch: number) => `<span class="blank" style="width:${ch}ch"></span>`
const isCount = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0
export const pendingHoldings = () =>
  `<div id="pendingHoldings" role="status" aria-busy="true" aria-label="Reading your balance">` +
  `<div class="total"><h2>${blank(8)}</h2></div>` +
  Array.from(
    { length: read('holdingLines', 2, isCount) },
    (_, i) =>
      `<div class="between"><span>${blank(5 + (i % 2) * 2)}</span><span>${blank(8 - (i % 2) * 2)}</span></div>`,
  ).join('') +
  '</div>'
export const rememberLines = (holdings: Holding[]) =>
  save('holdingLines', holdings.length + holdings.filter(hasCost).length)

// Left empty, a figure shows its skeleton.
function valuation(value: number, saved?: boolean, waiting?: boolean) {
  if (waiting) return ''
  return Number.isFinite(value) ? (saved ? 'Saved · ' : '') + money(value) : 'Unavailable'
}

export function updateHoldings(snapshot?: Holding[]) {
  const total = $('portfolioTotal')
  if (!total) return
  if (snapshot) snapshots.set(total, snapshot)
  const holdings = snapshots.get(total)
  if (!holdings) return
  let sum = 0
  let hasSaved = false
  let isWaiting = false
  holdings.forEach((row, i) => {
    const { value, cost, saved, waiting } = row
    sum += value
    if (saved) hasSaved = true
    if (waiting) isWaiting = true
    setText($('holding' + i), valuation(value, saved, waiting))
    if (!hasCost(row)) return
    const open = $('profit' + i)
    setText(open, profit(value - cost!))
    open.className = profitTone(value - cost!)
  })
  const label = $('portfolioLabel')
  if (label) setText(label, hasSaved && Number.isFinite(sum) ? 'Saved estimate' : 'Estimated value')
  setText(total, valuation(sum, false, isWaiting))
}
