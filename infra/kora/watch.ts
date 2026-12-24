// Says when transactions are final. One socket to Solana serves everyone, and each transaction is asked about
// too, in case the socket drops.
import { setTimeout as wait } from 'node:timers/promises'
import type { GetSignatureStatusesApi, Rpc, Signature } from '@solana/kit'

const ASK_EVERY = 1_000
const RECONNECT_AFTER = 500

interface Waiting {
  signature: Signature
  /** Wakes whoever is waiting, who then asks the chain itself. */
  wake: () => void
}

/** Resolves true once a transaction is final and false if it failed. Gives up after `patience` milliseconds. */
export function watcher(rpc: Rpc<GetSignatureStatusesApi>, socketUrl: string, patience = 25_000) {
  const waiting = new Map<number, Waiting>()
  const subscriptions = new Map<number, number>()
  let socket: WebSocket
  let next = 1

  const subscribe = (id: number, { signature }: Waiting) =>
    socket.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'signatureSubscribe',
        params: [signature, { commitment: 'finalized' }],
      }),
    )
  function connect() {
    socket = new WebSocket(socketUrl)
    socket.onopen = () => waiting.forEach((one, id) => subscribe(id, one))
    socket.onmessage = ({ data }) => {
      const { id, result, params } = JSON.parse(String(data)) as {
        id?: number
        result?: number
        params?: { subscription: number }
      }
      if (id && result) subscriptions.set(result, id)
      if (!params) return
      waiting.get(subscriptions.get(params.subscription) ?? 0)?.wake()
      subscriptions.delete(params.subscription)
    }
    socket.onclose = () => {
      subscriptions.clear()
      setTimeout(connect, RECONNECT_AFTER).unref()
    }
  }
  connect()

  return async (signature: Signature) => {
    const id = next++
    const until = Date.now() + patience
    try {
      while (Date.now() < until) {
        const news = new Promise<void>((wake) => {
          const known = waiting.has(id)
          const one = { signature, wake }
          waiting.set(id, one)
          if (!known && socket.readyState === WebSocket.OPEN) subscribe(id, one)
        })
        await Promise.race([news, wait(ASK_EVERY)])
        const { value } = await rpc
          .getSignatureStatuses([signature])
          .send()
          .catch(() => ({ value: [null] }))
        const [status] = value
        if (status?.confirmationStatus === 'finalized') return !status.err
      }
      return undefined
    } finally {
      waiting.delete(id)
    }
  }
}
