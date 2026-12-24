import type { Ticker } from '../market/assets.ts'
import { Stopped } from './attempt.ts'
import type { Account, Step, Vault } from './vault.ts'

const week = 7 * 86_400_000
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A pretend vault for trying the panel. No wallet, network or money is involved.
 *
 * The cents pick the ending: .01 is declined in the wallet, .02 fails, .03 loses the connection after sending.
 */
export function practiceVault(price: (symbol: Ticker) => number | undefined): Vault {
  let account: Account = { wallet: 1000, cash: 0, held: {}, until: 0 }
  let lost: Account | undefined

  async function run(dollars: number, step: Step, popup: boolean, change: (next: Account) => void) {
    const ending = Math.round(dollars * 100) % 100
    if (popup) await wait(1400)
    if (popup && ending === 1) throw new Stopped('canceled')
    step.sent()
    await wait(popup ? 1100 : 600)
    if (ending === 2) throw new Stopped('failed', popup ? '' : 'The price moved.')
    const next = { ...account, held: { ...account.held } }
    change(next)
    if (ending === 3) {
      lost = next
      throw Error('Connection lost')
    }
    return (account = next)
  }

  return {
    practice: true,
    wallets: () => ['Practice wallet'],
    async connect() {
      await wait(900)
      return account
    },
    add: (dollars, step) =>
      run(dollars, step, true, (next) => {
        next.wallet -= dollars
        next.cash += dollars
        if (next.until < Date.now()) next.until = Date.now() + week
      }),
    withdraw: (dollars, step) =>
      run(dollars, step, true, (next) => {
        next.wallet += dollars
        next.cash -= dollars
      }),
    turnOn: (step) => run(0, step, true, (next) => (next.until = Date.now() + week)),
    turnOff: (step) => run(0, step, false, (next) => (next.until = 0)),
    trade: ({ symbol, buy, dollars }, step) =>
      run(dollars, step, false, (next) => {
        const mark = price(symbol)
        if (!mark) throw new Stopped('failed', 'No price right now.')
        const units = (buy ? dollars : -dollars) / mark
        next.cash -= buy ? dollars : -dollars
        next.held[symbol] = Math.max(0, (next.held[symbol] ?? 0) + units)
      }),
    async check() {
      await wait(1500)
      const landed = !!lost
      if (lost) account = lost
      lost = undefined
      return { landed, account }
    },
  }
}
