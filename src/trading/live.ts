import { attempt, Stopped } from './attempt.ts'
import type { Order, Receipt, Signable } from './contracts.ts'
import { dispatch } from './execution.ts'
import { submitOnce } from './intent.ts'
import { type PreparedOrder, type ReviewedOrder, reviewOrder } from './orders.ts'
import { recordBasis } from './positions.ts'
import { type Connection, type Taker, signOrder } from './wallet.ts'

// Wait for the wallet only while its answer is still of use. A signature that comes later is dropped.
export function inTime<T>(
  answer: Promise<T>,
  { signBy }: Pick<Signable, 'signBy'>,
  signal: AbortSignal,
) {
  return new Promise<T>((resolve, reject) => {
    const late = () => reject(new Stopped('silent'))
    const timer = setTimeout(late, signBy - Date.now())
    signal.addEventListener('abort', late, { once: true })
    answer.then(resolve, reject).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', late)
    })
  })
}

interface Steps {
  // Whether this fresh price is one the person has agreed to.
  agreed(quote: ReviewedOrder): boolean
  // The wallet is about to open.
  asking(): void
  sent(): void
  cancel: AbortSignal
}

// Take one order from a tap to a receipt. It rejects with `Stopped`, which says whether money may have moved.
export function placeOrder(
  { taker, ...connection }: Connection & { taker: Taker },
  order: Order,
  prepared: PreparedOrder | undefined,
  { agreed, asking, sent, cancel }: Steps,
): Promise<Receipt> {
  const started = Date.now()
  return attempt(
    async (step) => {
      const quote = await reviewOrder(prepared, order, step.signal, taker).catch((e: Error) => {
        throw e.name === 'Error' ? new Stopped('failed', e.message) : e
      })
      if (!agreed(quote)) throw new Stopped('failed', 'The cost just changed. Have another look.')
      const { transaction, requestId, signBy, lastValidBlockHeight, cover } = quote
      const submission = {
        taker: taker.address,
        transaction: transaction!,
        requestId: requestId!,
        signBy,
        cover,
        lastValidBlockHeight,
        intent: crypto.randomUUID(),
        started,
      }
      const receipt = await submitOnce(
        submission,
        async () => {
          asking()
          const signed = await inTime(signOrder(connection, submission), submission, step.signal)
          step.signal.throwIfAborted()
          return signed
        },
        (signed) => {
          step.sent()
          return dispatch(submission, signed, order)
        },
      )
      recordBasis(taker.address, order, receipt)
      return receipt
    },
    sent,
    cancel,
  )
}
