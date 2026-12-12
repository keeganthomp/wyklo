import type { D1Database, ExecutionContext } from '@cloudflare/workers-types'

export interface Env {
  DB: D1Database
  SOLANA_RPC_URL?: string
  JUPITER_API_KEY?: string
}
export type Lifetime = Pick<ExecutionContext, 'waitUntil'>
