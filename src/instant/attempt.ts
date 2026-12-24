import type { Step } from './vault.ts'

type Reason = 'canceled' | 'silent' | 'failed' | 'unknown'

/** Why something did not finish. Only `unknown` leaves any doubt about whether money moved. */
export class Stopped extends Error {
  readonly reason: Reason
  constructor(reason: Reason, message = '') {
    super(message)
    this.reason = reason
  }
}

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const patience = { wallet: 120_000, network: 60_000 }

const declined = (e: unknown) =>
  e instanceof Error && (('code' in e && e.code === 4001) || /cancel|reject|denied/i.test(e.message))

/**
 * Run one action to a definite end, however the wallet or network behaves.
 *
 * Until it is sent, stopping is safe, so silence and errors both mean nothing moved. After that, only an
 * explicit failure does. Anything else is `unknown`, and must be checked before trying again.
 */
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
      else reject(new Stopped(declined(e) ? 'canceled' : 'failed'))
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
