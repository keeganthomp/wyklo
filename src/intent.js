import { api, rpc } from './execution.js'
// One active submission per wallet, shared by every tab on this origin.
// Never persist signed bytes. Even a crash between recording and sending fails closed.
const prefix = 'wyklo:execution:'
const key = (address) => prefix + address
export class OrderBlocked extends Error {}
const blocked = () => new OrderBlocked('Enable site storage in a supported browser to trade live.')
const busy = () => new OrderBlocked('Another order is in progress. Check your wallet.')
export function previous(address) {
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
}
function save(address, entry) {
  try {
    const value = JSON.stringify(entry)
    localStorage.setItem(key(address), value)
    if (localStorage.getItem(key(address)) !== value) throw blocked()
  } catch {
    throw blocked()
  }
}
function exclusive(address, action) {
  if (!navigator.locks) throw blocked()
  return navigator.locks.request(key(address), { ifAvailable: true }, (lock) => {
    if (!lock) throw busy()
    return action(previous(address))
  })
}
function finish(address, entry) {
  save(address, { id: entry.id, at: entry.at, closed: Date.now() })
}

export function submitOnce(q, started, sign, send) {
  return exclusive(q.taker, async (last) => {
    if (last && !last.closed) throw busy()
    if (last && (last.id === q.requestId || last.closed >= started))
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
    // A storage fault after confirmation must never turn success into a retry.
    try {
      finish(q.taker, entry)
    } catch {}
    return result
  })
}

export const canDismiss = (entry) => Date.now() - entry.at >= 180000
export function checkOrder(address, id, reviewed = false) {
  return exclusive(address, async (entry) => {
    if (!entry || entry.closed || entry.id !== id) return 'changed'
    if (reviewed && canDismiss(entry)) {
      finish(address, entry)
      return 'reviewed'
    }
    if (entry.intent) {
      const status = await api({ op: 'status', intent: entry.intent }).catch(() => null)
      if (status?.confirmed && (!entry.signature || status.signature === entry.signature)) {
        finish(address, entry)
        return 'confirmed'
      }
    }
    if (!entry.signature) return
    const status = (await rpc('getSignatureStatuses', { signature: entry.signature })).value?.[0]
    if (status?.confirmationStatus !== 'finalized' || status.err === undefined) return
    finish(address, entry)
    return status.err !== null ? 'failed' : entry.op && entry.op !== 'market' ? 'deposited' : 'confirmed'
  })
}
