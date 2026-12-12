import type { Ticker } from '../market/assets.ts'

// Shared by order construction, the review screen and Worker validation.
export const triggerSlippageBps = 50
export const triggerLifetimeDays = 7
export const quoteHeadroomMs = 3000

// A missing receipt keeps a wallet locked for the same window as the Worker claim.
export const recoveryWindowMs = 180_000

// Dollars are display values. Jupiter receives a decimal integer string in base units.
export interface Ticket {
  symbol: Ticker
  buy: boolean
  dollars: number
  target?: number
}
export interface Order extends Ticket {
  mark: number
  cash: number
  inputMint: string
  outputMint: string
  amount: string
  validUntil?: number
}
export interface ActiveTrigger extends Ticket {
  target: number
  orderId: string
  state: string
}

type Fee = 'signatureFee' | 'prioritizationFee' | 'rentFee'
type Fees = Partial<Record<`${Fee}Payer`, string> & Record<`${Fee}Lamports`, number>>
export interface Quote extends Fees {
  value: number
  expires: number
  requested: number
  outAmount: string
  taker?: string
  feeBps?: number
  transaction?: string
  requestId?: string
  otherAmountThreshold?: string
  lastValidBlockHeight?: number
}
export interface Signable {
  taker: string
  transaction: string
  requestId: string
  expires: number
}
export type MarketQuote = Quote &
  Signable & {
    op?: undefined
    minimum: number
    otherAmountThreshold: string
  }
export type TriggerTerms = ReturnType<typeof import('./triggers.ts').termsFor>
export type TriggerQuote = Signable & { token: string } & (
    | { op: 'price'; terms: TriggerTerms }
    | { op: 'cancel'; orderId: string }
  )
export type Submission = (MarketQuote | TriggerQuote) & { intent: string; started: number }
export interface Receipt {
  signature: string
  code: number
  status: string
  blocked?: false
  totalInputAmount?: string
  totalOutputAmount?: string
  inputAmountResult?: string
  outputAmountResult?: string
}
export type Result = Receipt | { blocked: true }
export interface TokenAccount {
  account: { data: { parsed?: { info: { mint: string; tokenAmount: { amount: string } } } } }
}
export interface RpcValues {
  getBalance: number
  getTokenAccountsByOwner: TokenAccount[]
  getSignatureStatuses: ({ confirmationStatus?: string; err?: unknown } | null)[]
}
