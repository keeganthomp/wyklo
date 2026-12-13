import type { ExecutionContext } from '@cloudflare/workers-types'
import type { Database } from './database.ts'

export interface Env {
  DB: Database
  SOLANA_RPC_URL?: string
  JUPITER_API_KEY?: string
}
export type Lifetime = Pick<ExecutionContext, 'waitUntil'>
