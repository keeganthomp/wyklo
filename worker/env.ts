import type { ExecutionContext } from '@cloudflare/workers-types'
import type { Database } from './database.ts'

export interface Env {
  DB: Database
  HELIUS_API_KEY?: string
  JUPITER_API_KEY?: string
}
// Every Solana read uses the Helius key. The public node is only for development.
export const rpcUrl = (key?: string) =>
  key ? 'https://mainnet.helius-rpc.com/?api-key=' + key : 'https://api.mainnet-beta.solana.com'

// The Paper-only server has no trade database or provider credentials.
export type RuntimeEnv =
  | Env
  | {
      rooms(body: Record<string, unknown>, network?: string): Promise<unknown>
    }
export type Lifetime = Pick<ExecutionContext, 'waitUntil'>
