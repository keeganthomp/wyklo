import type { termsFor } from './triggers.ts'
import type { Ticker } from '../market/assets.ts'

// Whether the person said no in their wallet. Wallets word it differently.
export const declined = (e: unknown) =>
  e instanceof Error && (('code' in e && e.code === 4001) || /cancel|reject|denied/i.test(e.message))
export const isAddress = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)

// Shared by order construction, the review screen and Worker validation.
export const triggerSlippageBps = 50
export const triggerLifetimeDays = 7
export const quoteHeadroomMs = 3000

// A missing receipt keeps a wallet locked for the same window as the Worker claim.
export const recoveryWindowMs = 180000

// Dollars are display values. Jupiter receives a decimal integer string in base units.
export interface Ticket {
  symbol: Ticker
  buy: boolean
  dollars: number
  target?: number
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
export type TriggerTerms = ReturnType<typeof termsFor>
type TriggerQuote = Signable & { token: string } & (
    { op: 'price'; terms: TriggerTerms } | { op: 'cancel'; orderId: string }
  )
export type Submission = (MarketQuote | TriggerQuote) & { intent: string; started: number }
export interface Receipt {
  signature: string
  code: number
  status: string
  blocked?: false
  timing?: { submissionMs: number; confirmationMs: number }
  totalInputAmount?: string
  totalOutputAmount?: string
  inputAmountResult?: string
  outputAmountResult?: string
}
// The client stops waiting after 45 seconds. Ignore invalid or stale telemetry.
export const receiptTimeoutMs = 45000
export function validTiming(timing?: Receipt['timing']): timing is NonNullable<Receipt['timing']> {
  return (
    !!timing &&
    Number.isFinite(timing.submissionMs) &&
    timing.submissionMs >= 0 &&
    Number.isFinite(timing.confirmationMs) &&
    timing.confirmationMs >= 0 &&
    timing.submissionMs + timing.confirmationMs <= receiptTimeoutMs
  )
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
