import { type Submission, type Result, isAddress, recoveryWindowMs } from './contracts.ts'
import { orderPrefix } from '../shared/storage.ts'
import { api, rpc } from './execution.ts'

// One active submission per wallet, shared by every tab on this origin.
// Never persist signed bytes. Even a crash between recording and sending fails closed.
export interface PendingOrder {
  id: string
  at: number
  closed?: number
  signature?: string
  intent?: string
  op?: Submission['op'] | 'market'
}
const key = (address: string) => orderPrefix + address
export class OrderBlocked extends Error {}
const blocked = () => new OrderBlocked('Enable site storage in a supported browser to trade live.')
const busy = () => new OrderBlocked('Another order is in progress. Check your wallet.')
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
  if (!Number.isSafeInteger(expires) || expires <= now) throw Error('Price expired. Nothing sent.')
  return now
}

export function submitOnce(
  q: Submission,
  started: number,
  sign: () => Promise<{ signature?: string; bytes: Uint8Array } | undefined>,
  send: (bytes: Uint8Array) => Promise<Result>,
) {
  return exclusive(q.taker, async (last) => {
    if (last && !last.closed) throw busy()
    if (
      last &&
      (last.id === q.requestId ||
        (last.intent && last.intent === q.intent) ||
        (last.closed ?? 0) >= started)
    )
      throw new OrderBlocked('Another order completed. Start a new ticket.')
    checkExpiry(q.expires)
    const signed = await sign()
    if (!signed) return
    const entry = {
      id: q.requestId,
      at: checkExpiry(q.expires),
      signature: signed.signature,
      intent: q.intent,
      op: q.op,
    }
    save(q.taker, entry)
    const result = await send(signed.bytes)
    if (result.blocked) {
      finish(q.taker, entry)
      throw new OrderBlocked(
        'Similar order already submitted. Check your wallet before starting another.',
      )
    }
    if (!matches(entry, result.signature)) throw Error('Unexpected receipt')
    try {
      finish(q.taker, entry)
    } catch {
      // A storage fault after confirmation must never turn success into a retry.
    }
    return result
  })
}

export const canDismiss = (entry: PendingOrder) => Date.now() - entry.at >= recoveryWindowMs
export function checkOrder(address: string, id: string, reviewed = false) {
  return exclusive<'changed' | 'reviewed' | 'confirmed' | 'failed' | 'deposited' | undefined>(
    address,
    async (entry) => {
      if (!entry || entry.closed || entry.id !== id) return 'changed'
      if (reviewed && canDismiss(entry)) {
        finish(address, entry)
        return 'reviewed'
      }
      if (entry.intent) {
        const status = await api<{ confirmed: boolean; signature?: string }>({
          op: 'status',
          intent: entry.intent,
        }).catch(() => null)
        if (status?.confirmed === true && matches(entry, status.signature)) {
          finish(address, entry)
          return 'confirmed'
        }
      }
      if (!entry.signature) return
      const status = (await rpc('getSignatureStatuses', { signature: entry.signature })).value?.[0]
      if (status?.confirmationStatus !== 'finalized' || status.err === undefined) return
      finish(address, entry)
      return status.err !== null
        ? 'failed'
        : entry.op && entry.op !== 'market'
          ? 'deposited'
          : 'confirmed'
    },
  )
}
