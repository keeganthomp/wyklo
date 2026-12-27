import { assets, type Ticker } from '../market/assets.ts'
import { readClosed } from './execution.ts'

const retryMs = 3000

// Stock issuers don't allow their tokens everywhere, and only the server knows where someone is.
// It has the last word on every order. This lets the ticket say so first.
export function region(changed: () => void) {
  let closed: Ticker[] | undefined
  let due = 0
  function ask() {
    if (closed || Date.now() < due) return
    due = Infinity
    readClosed()
      .then((symbols) => {
        closed = symbols
        changed()
      })
      .catch(() => (due = Date.now() + retryMs))
  }
  // Whether real money can trade a market from here. Undefined until the server answers.
  return (symbol: Ticker) => {
    if (!assets[symbol].stock) return true
    ask()
    return closed && !closed.includes(symbol)
  }
}
