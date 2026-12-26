import { type Submission, type Result, type Receipt, isAddress, recoveryWindowMs } from './contracts.ts'
import { Stopped } from './attempt.ts'
import { orderPrefix } from '../shared/storage.ts'
import { readOrder } from './execution.ts'

// One active submission per wallet, shared by every tab on this origin.
// Never persist signed bytes. Even a crash between recording and sending fails closed.
export interface PendingOrder {
  id: string
  at: number
  closed?: number
  signature?: string
  intent?: string
  lastValidBlockHeight?: number
}
const key = (address: string) => orderPrefix + address
const blocked = () =>
  new Stopped('failed', 'Allow this site to store data, so orders are never sent twice.')
const busy = () => new Stopped('failed', 'Another order is still going through.')
export function previous(address: string): PendingOrder | undefined {
  try {
    const raw = localStorage.getItem(key(address))
    if (raw == null) return
    const entry = JSON.parse(raw)
    if (
      typeof entry?.id !== 'string' ||
      !entry.id ||
      !Number.isSafeInteger(entry.at) ||
      (entry.closed !== undefined && !Number.isSafeInteger(entry.closed))
    )
      throw blocked()
    return entry
  } catch {
    throw blocked()
  }
}
export function outstanding() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i)
      if (!name?.startsWith(orderPrefix)) continue
      const address = name.slice(orderPrefix.length)
      if (!isAddress(address)) continue
      const entry = previous(address)
      if (entry && !entry.closed) return { address, entry }
    }
  } catch {
    /* Previous is checked again under the lock before signing. */
  }
  return undefined
}
function save(address: string, entry: PendingOrder) {
  try {
    const value = JSON.stringify(entry)
    localStorage.setItem(key(address), value)
    if (localStorage.getItem(key(address)) !== value) throw blocked()
  } catch {
    throw blocked()
  }
}
function exclusive<T>(address: string, action: (previous?: PendingOrder) => Promise<T>) {
  if (!navigator.locks) throw blocked()
  return navigator.locks.request(key(address), { ifAvailable: true }, async (lock) => {
    if (!lock) throw busy()
    return action(previous(address))
  })
}
function finish(address: string, entry: PendingOrder) {
  // A refreshed price can have a new request ID for the same ticket.
  save(address, { id: entry.id, intent: entry.intent, at: entry.at, closed: Date.now() })
}

function matches(entry: PendingOrder, signature?: string) {
  return (
    typeof signature === 'string' &&
    !!signature.trim() &&
    (!entry.signature || entry.signature === signature)
  )
}

function checkExpiry(expires: number) {
  const now = Date.now()
  if (!Number.isSafeInteger(expires) || expires <= now) throw new Stopped('failed', 'The price expired.')
  return now
}

export function submitOnce(
  q: Submission,
  sign: () => Promise<{ signature?: string; bytes: Uint8Array }>,
  send: (bytes: Uint8Array) => Promise<Result>,
) {
  return exclusive(q.taker, async (last): Promise<Receipt> => {
    if (last && !last.closed) throw busy()
    if (
      last &&
      (last.id === q.requestId ||
        (last.intent && last.intent === q.intent) ||
        (last.closed ?? 0) >= q.started)
    )
      throw new Stopped('failed', 'Another order just finished. Check it first.')
    checkExpiry(q.signBy)
    const signed = await sign()
    const entry = {
      id: q.requestId,
      at: checkExpiry(q.signBy),
      signature: signed.signature,
      intent: q.intent,
      lastValidBlockHeight: q.lastValidBlockHeight,
    }
    save(q.taker, entry)
    const result = await send(signed.bytes)
    if (result.status === 'Repeated' || result.status === 'Refused') {
      finish(q.taker, entry)
      throw new Stopped(
        'failed',
        result.status === 'Repeated' ? 'You just placed this same order.' : 'The order was turned down.',
      )
    }
    if (result.status === 'Unconfirmed') {
      // A market maker's signature is only known now. It makes the order easy to look up.
      if (!entry.signature && result.signature) save(q.taker, { ...entry, signature: result.signature })
      throw new Stopped('unknown')
    }
    if (!matches(entry, result.signature)) throw new Stopped('unknown')
    try {
      finish(q.taker, entry)
    } catch {
      // A storage fault after confirmation must never turn success into a retry.
    }
    return result
  })
}

export const overdue = (entry: PendingOrder) => Date.now() - entry.at >= recoveryWindowMs
// Look up an order that was sent. Undefined means nobody knows yet.
export function checkOrder(address: string, id: string, reviewed = false) {
  return exclusive<'closed' | 'confirmed' | 'failed' | undefined>(address, async (entry) => {
    if (!entry || entry.closed || entry.id !== id) return 'closed'
    if (reviewed && overdue(entry)) {
      finish(address, entry)
      return 'closed'
    }
    const { intent, signature, lastValidBlockHeight } = entry
    if (!intent) return undefined
    const late = overdue(entry)
    const order = await readOrder({ intent, signature, lastValidBlockHeight })
    if (order.state === 'confirmed' && matches(entry, order.signature)) {
      finish(address, entry)
      return 'confirmed'
    }
    // An order the server has no record of after this long never reached it, and can't any more.
    if (order.state === 'failed' || (order.state === 'missing' && late)) {
      finish(address, entry)
      return 'failed'
    }
    return undefined
  })
}
