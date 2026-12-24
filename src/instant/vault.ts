import type { Ticker } from '../market/assets.ts'

// How much free test USDC a wallet gets at a time.
export const testMoney = 1000

// What the panel shows. Dollars, except `held`, which counts units of each token.
export interface Account {
  // USDC still in the person's wallet.
  wallet: number
  cash: number
  held: Partial<Record<Ticker, number>>
  // When trading without popups ends, in milliseconds. Zero when it is off.
  until: number
  // Billionths of a SOL the wallet can spend, and exactly what each approval would take right now.
  sol: number
  costs: Record<Approval, number>
  // What closing the vault puts back in the wallet, after its fee. Zero when there is no vault.
  refund: number
}

// What the wallet approves and pays for. Wyklo pays for the rest.
export type Approval = 'turnOn' | 'fund' | 'add' | 'withdraw' | 'close'

interface Order {
  symbol: Ticker
  buy: boolean
  dollars: number
  // Sell everything, whatever it is worth by then.
  all?: boolean
}

// The person's own vault. Every call settles, or rejects with `Stopped` or an ordinary error.
export interface Vault {
  // Says when the money is not real. Mainnet needs no label.
  label?: string
  wallets(): string[]
  // When `silent`, only a wallet that already knows Wyklo connects, and it asks nothing.
  connect(wallet: string, silent?: boolean): Promise<Account>
  // Look again at what the connected wallet and its vault hold.
  read(): Promise<Account>
  // Put `testMoney` free test USDC in the wallet.
  fund(step: Step): Promise<Account>
  // Where anyone can send USDC, from any wallet or exchange. Known once connected.
  address(): string
  // Move USDC from the wallet to the vault.
  add(dollars: number, step: Step): Promise<Account>
  withdraw(dollars: number, step: Step): Promise<Account>
  turnOn(step: Step): Promise<Account>
  turnOff(step: Step): Promise<Account>
  // Close the vault and return its SOL. Anything still in it goes to the wallet too.
  close(step: Step): Promise<Account>
  // An order is likely soon, so fetch what it needs. Called when the ticket opens and on every keystroke.
  prepare?(symbol: Ticker): void
  trade(order: Order, step: Step): Promise<Account>
  // Whether the last thing sent went through. Rejects while that is still unknown.
  check(): Promise<{ landed: boolean; account: Account }>
}

export interface Step {
  // Once aborted, a signature that arrives late must be thrown away, never sent.
  signal: AbortSignal
  // Call this just before sending. From then on the outcome can be unknown.
  sent(): void
}
