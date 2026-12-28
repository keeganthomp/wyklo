import { recoveryWindowMs } from '../../src/trading/contracts.ts'
import { dayMs } from '../../src/market/timeline.ts'
import { type Database, guardedWrite } from '../storage/database.ts'

interface Claim {
  id: string
  request: string
  message: string
  // The same wallet, market, side and amount.
  fingerprint: string
  started: unknown
}
// Every order is claimed once before it is sent, so nothing can send it twice.
export interface Claims {
  // False when this order, or one just like it, already has a claim.
  claim(order: Claim, now?: number): Promise<boolean>
  // The signature is there once the order went through.
  find(id: string): Promise<{ signature?: string | null } | undefined>
  complete(id: string, signature: string): Promise<void>
  // Nothing moved and nothing can any more, so the same order may be placed again.
  release(id: string): Promise<void>
}

export const claimLifeMs = 7 * dayMs
// An order like an earlier one waits until that one is over, and the person has seen it end.
export const settledBefore = (now: number, started: unknown) =>
  Math.min(now - 3000, typeof started === 'number' && Number.isSafeInteger(started) ? started : now)

export function sqlClaims(db: Database): Claims {
  return {
    async claim({ id, request, message, fingerprint, started }, now = Date.now()) {
      // This conditional insert is the only path to dispatch. Never retry an ambiguous write.
      const insert = db
        .prepare(
          `INSERT INTO intents(id,request,message,fingerprint,created)
    SELECT ?,?,?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM intents WHERE fingerprint=? AND created>? AND (completed IS NULL OR completed>?)
    ) ON CONFLICT DO NOTHING`,
        )
        .bind(
          id,
          request,
          message,
          fingerprint,
          now,
          fingerprint,
          now - recoveryWindowMs,
          settledBefore(now, started),
        )
      const result = await guardedWrite(db, 'intent:' + fingerprint, insert)
      return result.meta.changes === 1
    },
    async find(id) {
      const row = await db
        .prepare('SELECT signature FROM intents WHERE id=?')
        .bind(id)
        .first<{ signature: string | null }>()
      return row ?? undefined
    },
    async complete(id, signature) {
      const now = Date.now()
      await db
        .prepare('UPDATE intents SET completed=?,signature=? WHERE id=?')
        .bind(now, signature, id)
        .run()
      if (Math.random() < 0.02)
        await db
          .prepare('DELETE FROM intents WHERE created<?')
          .bind(now - claimLifeMs)
          .run()
    },
    async release(id) {
      await db.prepare('DELETE FROM intents WHERE id=?').bind(id).run()
    },
  }
}
