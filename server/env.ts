import type { Claims } from './trading/claims.ts'

// The wallet that pays network fees for people. Kora holds it, and server/trading/kora.ts reaches it.
export interface Sponsor {
  wallet: string
  // Whether it can pay right now.
  ready(): Promise<boolean>
  // Sign a transaction as the one who pays, counted against `user`. Rejects if Kora won't.
  sign(transaction: string, user: string): Promise<string>
  // Proof that this server wrote a text, to check when it comes back.
  seal(text: string): string
  sealed(text: string, seal: string): boolean
}
export interface Trading {
  claims: Claims
  // Whether a wallet may not trade here.
  barred(address: string): boolean
  // Where the visitor is, as a two-letter code, if anyone can say.
  country?: string
  // Keeps a line in the server's log.
  report?(line: string): void
  // Pays the network fee for orders, when it is on.
  sponsor?: Sponsor
  // Whether it can pay to open one more token account for a wallet. `take` counts it as paid.
  opens?(address: string, take?: boolean): boolean
  // What one SOL costs in dollars, if anyone knows right now.
  solPrice?: number
  HELIUS_API_KEY?: string
  JUPITER_API_KEY?: string
}
// Every Solana read uses the Helius key. The public node is only for development.
export const rpcUrl = (key?: string) =>
  key ? 'https://mainnet.helius-rpc.com/?api-key=' + key : 'https://api.mainnet-beta.solana.com'

// What a server offers. Requests for anything else are refused.
export interface RuntimeEnv {
  rooms?(body: Record<string, unknown>, network?: string): Promise<unknown>
  trading?: Trading
}
// Work that carries on after the answer, such as saving a receipt.
export interface Lifetime {
  waitUntil(task: Promise<unknown>): void
}
