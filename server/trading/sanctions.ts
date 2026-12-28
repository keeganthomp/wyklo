import { isAddress } from '../../src/trading/contracts.ts'

// The Solana wallets on the US Treasury's sanctions list, from a copy that is rebuilt every day.
const source =
  'https://raw.githubusercontent.com/0xB10C/ofac-sanctioned-digital-currency-addresses/lists/sanctioned_addresses_SOL.txt'
const refreshMs = 24 * 3600_000
const retryMs = 10 * 60_000
// Listed on 26 December 2026. These hold while the current list loads, or if it can't be reached.
const known = [
  '42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi',
  '6wjqWWra8ombzaw6VHrG5xpQ972jCYF6bbHiFCbWmr4U',
  'Fc1EwQUZyTEagaDvA1utHXCcZNyG1x2PLt2DfNu1cJdH',
  'FuCC7GoYwt5TsNTjWL23Xx9UKCvC18chjMEFPL3vJDCC',
]

// Whether a wallet is barred from trading. The list loads in the background, so no order waits for it,
// and no address ever leaves the server.
export function sanctions() {
  let listed = new Set(known)
  let due = 0
  async function refresh() {
    due = Date.now() + retryMs
    const response = await fetch(source, { signal: AbortSignal.timeout(10_000) })
    const addresses = (await response.text()).split('\n').filter(Boolean)
    if (!response.ok || !addresses.length || !addresses.every(isAddress)) return
    listed = new Set(addresses)
    due = Date.now() + refreshMs
  }
  const check = () => {
    if (Date.now() >= due) refresh().catch(() => {})
  }
  check()
  return (address: string) => {
    check()
    return listed.has(address)
  }
}
