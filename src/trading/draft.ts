import { checkPricePrecision, dollarCents, type Ticker } from '../market/assets.ts'
import { val, errorText } from '../shared/format.ts'
import { available, limitIssue, paperDebit, paperSize, type PaperAccount } from './paper.ts'

interface DraftInput {
  symbol: Ticker
  buy: boolean
  input: string
  limit?: string
  mark?: number
  fill?: number
  fraction?: number
}
const valid = (n: number) => n > 0 && Number.isFinite(n)

// A sale is sized at its limit or reference mark. Its fill price affects
// proceeds only.
export function paperDraft(
  account: PaperAccount,
  { symbol, buy, input, limit, mark = NaN, fill, fraction = 0 }: DraftInput,
) {
  const unit = buy ? 'USD' : symbol
  const funds = available(account, unit)
  const isLimit = limit !== undefined
  const target = isLimit ? val(limit) : 0
  const price = isLimit ? target : mark
  const execution = isLimit ? target : (fill ?? mark)
  const misplaced = isLimit && valid(mark) && limitIssue({ symbol, buy, limit: target }, mark)
  const balance = buy ? funds : valid(price) ? funds * price : NaN
  const preset = fraction !== 0
  const text = preset ? (valid(balance) ? (balance * fraction).toFixed(2) : '') : input
  const draft = {
    symbol,
    buy,
    fraction,
    mark,
    isLimit,
    quoted: !isLimit && fill !== undefined,
    text,
    balance,
    available: funds,
    target,
    execution,
    dollars: 0,
    amount: NaN,
    quantity: NaN,
    empty: false,
    error: '',
  }
  if (!funds)
    draft.error = account.funds[unit]
      ? (buy ? 'Cash' : symbol) + ' reserved in open orders'
      : buy
        ? 'No cash available'
        : 'No ' + symbol + ' to sell'
  else if (isLimit && !target) draft.error = 'Enter a positive limit price'
  else if (!valid(mark) || !valid(execution)) draft.error = 'Waiting for a fresh price'
  // Said before an amount is in, since no amount would fix it.
  else if (misplaced) draft.error = misplaced
  else if (!preset && (!input || Number(input) === 0)) {
    draft.empty = true
    draft.error = 'Enter an amount'
  } else {
    try {
      if (isLimit) checkPricePrecision(symbol, target, limit)
      // Validate displayed cents even for presets, then debit the exact fraction.
      const dollars = Number(dollarCents(text)) / 100
      draft.dollars = preset ? balance * fraction : dollars
      const size = paperSize(buy, dollars, price, funds, fraction)
      const amount = paperDebit(unit, size, funds)
      const quantity = buy ? amount / execution : amount
      if (!valid(quantity)) draft.error = 'Amount outside the supported range'
      else {
        draft.amount = amount
        draft.quantity = quantity
      }
    } catch (error) {
      draft.error = errorText(error, 'Invalid order')
    }
  }
  return draft
}
