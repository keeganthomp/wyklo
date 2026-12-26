import type { Ticker } from '../market/assets.ts'
import { dayMs } from '../market/timeline.ts'
import { Stopped, wait, type Step } from '../trading/attempt.ts'
import { testMoney, type Account, type Vault } from './vault.ts'

const week = 7 * dayMs

// A pretend vault for trying the panel. No wallet, network or money is involved.
//
// The cents pick the ending: .01 is declined in the wallet, .02 fails, .03 loses the connection after sending.
export function practiceVault(price: (symbol: Ticker) => number | undefined): Vault {
  let account: Account = {
    wallet: 0,
    cash: 0,
    held: {},
    until: 0,
    sol: 50000000,
    costs: { turnOn: 6831175, fund: 759475, add: 5000, withdraw: 5000, close: 10000 },
    refund: 0,
  }
  let lost: Account | undefined

  async function run(dollars: number, step: Step, popup: boolean, change: (next: Account) => void) {
    const ending = Math.round(dollars * 100) % 100
    if (popup) await wait(1400)
    if (popup && ending === 1) throw new Stopped('canceled')
    step.sent()
    await wait(popup ? 1100 : 600)
    if (ending === 2) throw new Stopped('failed', popup ? '' : 'The price moved.')
    const next = { ...account, held: { ...account.held }, costs: { ...account.costs } }
    change(next)
    if (ending === 3) {
      lost = next
      throw Error('Connection lost')
    }
    return (account = next)
  }

  return {
    label: 'Practice',
    wallets: () => ['Practice wallet'],
    async connect() {
      await wait(900)
      return account
    },
    read: async () => account,
    // Not a real address, so nothing can be sent to it.
    address: () => 'PracticeVaultWithNoRealMoney',
    fund: (step) => run(0, step, true, (next) => (next.wallet += testMoney)),
    add: (dollars, step) =>
      run(dollars, step, true, (next) => {
        next.wallet -= dollars
        next.cash += dollars
      }),
    withdraw: (dollars, step) =>
      run(dollars, step, true, (next) => {
        next.wallet += dollars
        next.cash -= dollars
      }),
    turnOn: (step) =>
      run(0, step, true, (next) => {
        next.until = Date.now() + week
        next.costs.turnOn = 5000
        next.refund = 6811175
      }),
    turnOff: (step) => run(0, step, false, (next) => (next.until = 0)),
    close: (step) =>
      run(0, step, true, (next) => {
        next.wallet += next.cash
        Object.assign(next, { cash: 0, held: {}, until: 0, refund: 0 })
        next.costs.turnOn = 6831175
      }),
    trade: ({ symbol, buy, dollars, all }, step) =>
      run(dollars, step, false, (next) => {
        const mark = price(symbol)
        if (!mark) throw new Stopped('failed', 'No price right now.')
        const units = (buy ? dollars : -dollars) / mark
        next.cash -= buy ? dollars : -dollars
        next.held[symbol] = all ? 0 : Math.max(0, (next.held[symbol] ?? 0) + units)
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
