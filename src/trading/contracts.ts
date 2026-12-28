import type { Currency, Ticker } from '../market/assets.ts'
import type { PaperOrder } from './paper.ts'

// Whether the person said no in their wallet. Wallets word it differently.
export const declined = (e: unknown) =>
  e instanceof Error && (('code' in e && e.code === 4001) || /cancel|reject|denied/i.test(e.message))
export const isAddress = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)

export const quoteHeadroomMs = 3000

// A missing receipt keeps a wallet locked for the same window as the server's claim.
export const recoveryWindowMs = 180000

// Dollars are display values. Jupiter receives a decimal integer string in base units.
export interface Ticket {
  symbol: Ticker
  buy: boolean
  dollars: number
}
export interface Order extends Ticket {
  // The price of one share. A stock token can count as slightly more than one.
  mark: number
  shares?: number
  inputMint: string
  outputMint: string
  amount: string
  validUntil?: number
}

// A limit order whose money Jupiter holds until it fills, is canceled or expires.
export interface LimitOrder extends PaperOrder {
  id: string
  expires: number
  // Returning means it is over, and its money waits for the wallet to approve the way back.
  state: 'placing' | 'open' | 'filling' | 'returning'
}

type Fees = Partial<Record<`${'signature' | 'prioritization' | 'rent'}FeeLamports`, number>>
// Wyklo's promise to pay an order's network fee. The seal proves the server made it.
interface Cover {
  lamports: number
  until: number
  // Whether it uses up one of the token accounts Wyklo opens for people.
  opens: boolean
  seal: string
}
export interface Quote extends Fees {
  value: number
  // When the price on screen is too old to act on.
  expires: number
  // When it is too late to approve. The transaction itself holds the least that may come back.
  signBy: number
  requested: number
  outAmount: string
  taker?: string
  signatureFeePayer?: string
  transaction?: string
  transactionVersion?: number
  requestId?: string
  otherAmountThreshold?: string
  // Already taken out of what comes back, in hundredths of a percent.
  feeBps?: number
  lastValidBlockHeight?: number
  cover?: Cover
}
export interface Signable {
  taker: string
  transaction: string
  cover?: Cover
  requestId: string
  signBy: number
}
export type Submission = Signable & {
  intent: string
  started: number
  lastValidBlockHeight?: number
}
export interface Signed {
  signature: string
  bytes: Uint8Array
  // Whether the wallet signed something other than the transaction it was given.
  adapted?: boolean
}
export interface Receipt {
  signature: string
  status: 'Success'
  totalInputAmount?: string
  totalOutputAmount?: string
  inputAmountResult?: string
  outputAmountResult?: string
}
export type Result =
  | Receipt
  // The same order was sent moments ago, so this one wasn't.
  | { status: 'Repeated' }
  // Jupiter turned it down and nothing was sent.
  | { status: 'Refused'; why?: string }
  // The wallet signed a different trade, so nothing was sent.
  | { status: 'Changed' }
  // It may still land. Solana has the answer.
  | { status: 'Unconfirmed' }
export interface OrderState {
  state: 'confirmed' | 'failed' | 'pending' | 'missing'
  signature?: string
}
// What a wallet can trade, in base units.
export type Balances = Partial<Record<Currency, string>>
