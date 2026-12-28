import { type Allowance, coveredAccounts } from '../../src/shared/limits.ts'
import { deadlines, payOff, waitFor } from '../shared/allowances.ts'

// Keeps what opening token accounts for people costs under a ceiling. Whoever closes an account keeps the
// deposit Wyklo paid, so there are only so many for each wallet, each network and everyone together.
export function accountBudget() {
  const { wallet, network, everyone } = coveredAccounts
  const [wallets, networks, all] = [deadlines(4096), deadlines(4096), deadlines(1)]
  return {
    // Whether Wyklo can pay for one more. `take` spends it.
    opens(from: string, address: string, take = false) {
      const now = Date.now()
      const shares: [ReturnType<typeof deadlines>, string, Allowance][] = [
        [wallets, address, wallet],
        [networks, from, network],
        [all, '', everyone],
      ]
      if (shares.some(([held, key, allowance]) => waitFor(now, held.next(key, now), allowance) > 0))
        return false
      if (take)
        for (const [held, key, allowance] of shares)
          held.set(key, payOff(now, held.next(key, now), allowance))
      return true
    },
  }
}
