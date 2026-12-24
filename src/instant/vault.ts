import type { Ticker } from '../market/assets.ts'

/** What the panel shows. Dollars, except `held`, which counts units of each token. */
export interface Account {
  /** USDC still in the person's wallet. */
  wallet: number
  cash: number
  held: Partial<Record<Ticker, number>>
  /** When trading without popups ends, in milliseconds. Zero when it is off. */
  until: number
}

interface Order {
  symbol: Ticker
  buy: boolean
  dollars: number
}

/** The person's own vault. Every call settles, or rejects with `Stopped` or an ordinary error. */
export interface Vault {
  /** Pretend money, which the panel says plainly. */
  practice?: boolean
  wallets(): string[]
  connect(wallet: string): Promise<Account>
  /** Add money. Turns on trading without popups too when it is off, all in one approval. */
  add(dollars: number, step: Step): Promise<Account>
  withdraw(dollars: number, step: Step): Promise<Account>
  turnOn(step: Step): Promise<Account>
  turnOff(step: Step): Promise<Account>
  /** An order is likely soon, so fetch what it needs. Called on every keystroke. */
  prepare?(symbol: Ticker): void
  trade(order: Order, step: Step): Promise<Account>
  /** Whether the last thing sent went through. Rejects while that is still unknown. */
  check(): Promise<{ landed: boolean; account: Account }>
}

export interface Step {
  /** Once aborted, a signature that arrives late must be thrown away, never sent. */
  signal: AbortSignal
  /** Call this just before sending. From then on the outcome can be unknown. */
  sent(): void
}
