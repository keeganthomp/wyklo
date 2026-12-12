import { type Submission, type Result, recoveryWindowMs } from './contracts.ts'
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
const prefix = 'wyklo:execution:'
const key = (address: string) => prefix + address
export class OrderBlocked extends Error {}
const blocked = () => new OrderBlocked('Enable site storage in a supported browser to trade live.')
const busy = () => new OrderBlocked('Another order is in progress. Check your wallet.')
export function previous(address: string): PendingOrder | undefined {
  try {
    const raw = localStorage.getItem(key(address))
    if (!raw) return
    const entry = JSON.parse(raw)
    if (!entry?.id || !Number.isSafeInteger(entry.at)) throw blocked()
    return entry
  } catch {
    throw blocked()
  }
}
export function outstanding() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i)
      if (!name?.startsWith(prefix)) continue
      const address = name.slice(prefix.length)
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) continue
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
  return navigator.locks.request(key(address), { ifAvailable: true }, (lock) => {
    if (!lock) throw busy()
    return action(previous(address))
  })
}
function finish(address: string, entry: PendingOrder) {
  save(address, { id: entry.id, at: entry.at, closed: Date.now() })
}

export function submitOnce(
  q: Submission,
  started: number,
  sign: () => Promise<{ signature?: string; bytes: Uint8Array } | undefined>,
  send: (bytes: Uint8Array) => Promise<Result>,
) {
  return exclusive(q.taker, async (last) => {
    if (last && !last.closed) throw busy()
    if (last && (last.id === q.requestId || (last.closed ?? 0) >= started))
      throw new OrderBlocked('Another order completed. Start a new ticket.')
    const signed = await sign()
    if (!signed) return
    const entry = {
      id: q.requestId,
      at: Date.now(),
      signature: signed.signature,
      intent: q.intent,
      op: q.op,
    }
    if (entry.at >= q.expires) throw Error('Price expired. Nothing sent.')
    save(q.taker, entry)
    const result = await send(signed.bytes)
    if (result.blocked) {
      finish(q.taker, entry)
      throw new OrderBlocked(
        'Similar order already submitted. Check your wallet before starting another.',
      )
    }
    if (entry.signature && entry.signature !== result.signature) throw Error('Unexpected receipt')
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
        if (status?.confirmed && (!entry.signature || status.signature === entry.signature)) {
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
