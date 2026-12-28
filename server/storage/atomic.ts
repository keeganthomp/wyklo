import { setTimeout as wait } from 'node:timers/promises'
import type { Firestore, Transaction, WriteBatch } from '@google-cloud/firestore'

// Firestore's codes for a write that lost a race: not found, already exists,
// failed precondition and aborted. Anything else may have been saved.
export const isConflict = (error: unknown) =>
  [5, 6, 9, 10].includes((error as { code?: number }).code ?? 0)

// Locking readers that all try to upgrade to writers can stall until an SDK
// retry. Read a consistent snapshot, then verify the exact document versions in
// one atomic write. Never retry an ambiguous network failure.
export async function atomic<T>(
  db: Firestore,
  prepare: (tx: Transaction, writes: () => WriteBatch) => Promise<T>,
) {
  for (let retry = 0; ; retry++) {
    const { result, batch } = await db.runTransaction(
      async (tx) => {
        let opened = undefined as WriteBatch | undefined
        return { result: await prepare(tx, () => (opened ??= db.batch())), batch: opened }
      },
      { readOnly: true },
    )
    try {
      await batch?.commit()
      return result
    } catch (error) {
      if (retry >= 6 || !isConflict(error)) throw error
      await wait(Math.random() * (8 << retry))
    }
  }
}
