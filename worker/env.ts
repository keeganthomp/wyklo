import type { ExecutionContext } from '@cloudflare/workers-types'
import type { Claims } from './claims.ts'

export interface Trading {
  claims: Claims
  // Whether a wallet may not trade here.
  barred(address: string): boolean
  // Where the visitor is, as a two-letter code, if anyone can say.
  country?: string
  // Keeps a line in the server's log.
  report?(line: string): void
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
export type Lifetime = Pick<ExecutionContext, 'waitUntil'>
