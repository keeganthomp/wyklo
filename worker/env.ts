import type { ExecutionContext } from '@cloudflare/workers-types'
import type { Database } from './database.ts'

export interface Env {
  DB: Database
  SOLANA_RPC_URL?: string
  JUPITER_API_KEY?: string
}
// The Paper-only server has no trade database or provider credentials.
export type RuntimeEnv =
  | Env
  | {
      rooms(body: Record<string, unknown>, client: string): Promise<unknown>
    }
export type Lifetime = Pick<ExecutionContext, 'waitUntil'>
