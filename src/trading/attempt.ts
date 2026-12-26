import { declined } from './contracts.ts'

export interface Step {
  // Once aborted, a signature that arrives late must be thrown away, never sent.
  signal: AbortSignal
  // Call this just before sending. From then on the outcome can be unknown.
  sent(): void
}

type Reason = 'canceled' | 'silent' | 'failed' | 'unknown'

// Why something did not finish. Only `unknown` leaves any doubt about whether money moved.
export class Stopped extends Error {
  readonly reason: Reason
  constructor(reason: Reason, message = '') {
    super(message)
    this.reason = reason
  }
}

// The network or Wyklo's gate did not help. Its message is fit to show.
export class Unreachable extends Error {}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const patience = { wallet: 120000, network: 60000 }

// Run one action to a definite end, however the wallet or network behaves.
//
// Until it is sent, stopping is safe, so silence and errors both mean nothing moved. After that, only an
// explicit failure does. Anything else is `unknown`, and must be checked before trying again.
export function attempt<T>(act: (step: Step) => Promise<T>, sent: () => void, cancel?: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController()
    let sending = false
    let timer: ReturnType<typeof setTimeout>
    function stop(e: unknown) {
      clearTimeout(timer)
      controller.abort()
      if (e instanceof Stopped) reject(e)
      else if (sending) reject(new Stopped('unknown'))
      else if (declined(e)) reject(new Stopped('canceled'))
      else reject(new Stopped('failed', e instanceof Unreachable ? e.message : ''))
    }
    timer = setTimeout(() => stop(new Stopped('silent')), patience.wallet)
    cancel?.addEventListener('abort', () => {
      if (!sending) stop(new Stopped('canceled'))
    })
    const step = {
      signal: controller.signal,
      sent() {
        controller.signal.throwIfAborted()
        sending = true
        clearTimeout(timer)
        timer = setTimeout(() => stop(new Stopped('unknown')), patience.network)
        sent()
      },
    }
    act(step).then((value) => {
      clearTimeout(timer)
      resolve(value)
    }, stop)
  })
}
