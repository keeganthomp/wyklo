import type { Firestore } from '@google-cloud/firestore'
import { recoveryWindowMs } from '../../src/trading/contracts.ts'
import { type Claims, claimLifeMs, settledBefore } from './claims.ts'
import { atomic } from '../storage/atomic.ts'

interface Latest {
  id: string
  created: number
  completed: number | null
}

// Order claims in Firestore. One document stands for each thing that must never repeat, and one more
// for the latest order of its kind. They hold hashes and times, and carry their own expiry.
// Orders are rare, so the database opens with the first one.
export function firestoreClaims(open: () => Promise<Firestore>): Claims {
  return {
    async claim({ id, request, message, fingerprint, started }, now = Date.now()) {
      const { db, orders } = await collection()
      const once = [id, 'request-' + request, 'message-' + message].map((key) => orders.doc(key))
      const latest = orders.doc('latest-' + fingerprint)
      const expiresAt = new Date(now + claimLifeMs)
      return atomic(db, async (tx, writes) => {
        const [last, ...claimed] = await tx.getAll(latest, ...once)
        if (claimed.some((doc) => doc.exists)) return false
        const before = last.data() as Latest | undefined
        if (
          before &&
          before.created > now - recoveryWindowMs &&
          (before.completed === null || before.completed > settledBefore(now, started))
        )
          return false
        const batch = writes()
        const [order, ...rest] = once
        batch.create(order, { fingerprint, signature: null, expiresAt })
        for (const ref of rest) batch.create(ref, { expiresAt })
        const next = { id, created: now, completed: null, expiresAt }
        if (last.updateTime) batch.update(latest, next, { lastUpdateTime: last.updateTime })
        else batch.create(latest, next)
        return true
      })
    },
    async find(id) {
      return (await (await collection()).orders.doc(id).get()).data() as
        { signature: string | null } | undefined
    },
    complete: finish,
    release: (id) => finish(id),
  }

  async function collection() {
    const db = await open()
    return { db, orders: db.collection('orders') }
  }
  async function finish(id: string, signature?: string) {
    const { db, orders } = await collection()
    const order = orders.doc(id)
    return atomic(db, async (tx, writes) => {
      const doc = await tx.get(order)
      if (!doc.exists) return
      const latest = orders.doc('latest-' + doc.get('fingerprint'))
      const last = await tx.get(latest)
      const batch = writes()
      const unchanged = { lastUpdateTime: doc.updateTime }
      if (signature) batch.update(order, { signature }, unchanged)
      else batch.delete(order, unchanged)
      // A later order of the same kind has taken its place.
      if (last.get('id') !== id) return
      if (signature) batch.update(latest, { completed: Date.now() }, { lastUpdateTime: last.updateTime })
      else batch.delete(latest, { lastUpdateTime: last.updateTime })
    })
  }
}
