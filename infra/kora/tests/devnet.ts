// Opens a vault on devnet and trades it, with Kora paying. Fake money only.
//   PAYER=<path to a keypair with a little devnet SOL> node tests/devnet.ts
// It starts a gate here. Set GATE=<address> to test a deployed one that has http://localhost:4173 in its ORIGINS.
import type { Address, Instruction } from '@solana/kit'
import * as vault from '../../../src/instant/program.ts'
import { buildTransaction, freePort, newSigner } from './chain.ts'
import { payer, rpc, send, startGate } from './local.ts'

const DOLLAR = 1_000_000n
const [owner, trader] = await Promise.all([newSigner(), newSigner()])

const at = await vault.addresses(owner.address)
const { SOL } = vault.markets
const { usdc } = vault.devnet
const held = async (mint: Address) => {
  const [account] = await vault.tokenAccount(at.vault, mint)
  return BigInt((await rpc.getTokenAccountBalance(account).send()).value.amount)
}
const open = (holder: Address, mint: Address) => vault.openTokenAccount(payer.address, holder, mint)

const rent = Number(await rpc.getMinimumBalanceForRentExemption(BigInt(vault.VAULT_SIZE)).send())
await send(
  'Open a vault, add 100 test USDC and approve a trading key',
  [
    vault.sendSol(payer.address, at.vault, rent),
    vault.create(at),
    await open(at.vault, usdc),
    await open(at.vault, SOL.mint),
    await open(at.swapAuthority, usdc),
    await open(at.swapAuthority, SOL.mint),
    await vault.mintTestTokens(at.vault, usdc, 100n * DOLLAR),
    vault.approve(at, trader.address, Math.floor(Date.now() / 1000) + 3_600, {
      loss: 25_000_000,
      lossPerSecond: 289,
      volume: 10_000_000_000,
      volumePerSecond: 100_000,
    }),
  ],
  [owner],
)

const origin = 'http://localhost:4173'
async function deployed(url: string) {
  const response = await fetch(`${url}/wallet`, { headers: { origin } })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const { feeWallet } = (await response.json()) as { feeWallet: Address }
  return { url, feeWallet, stop() {} }
}
const { GATE } = process.env
const { url, feeWallet, stop } = await (GATE ? deployed(GATE) : startGate(await freePort(), [origin]))
async function ask<T>(path: string, content: object) {
  const response = await fetch(url + path, {
    method: 'POST',
    headers: { origin },
    body: JSON.stringify(content),
  })
  const answer = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(answer.error)
  return answer
}

try {
  const sponsored = async (name: string, instruction: Instruction) => {
    const transaction = await buildTransaction(rpc, [instruction], [trader], {
      feePayer: feeWallet,
    })
    const { signature, landed } = await ask<{ signature: string; landed?: boolean }>('/send', {
      transaction,
    })
    if (!landed) throw new Error(`${signature} did not land`)
    console.log(`${name}: ${signature}`)
  }
  /** Trade at a new price, asking for only `share` of what it is worth, and say how long that took. */
  const trade = async (name: string, buy: boolean, usd: number, share = 1) => {
    const started = performance.now()
    const { dollars, accounts } = await ask<{ dollars: number; accounts: [Address, Address] }>(
      '/prices',
      { symbol: 'SOL' },
    )
    const cash = BigInt(Math.round(usd * 1e6))
    const sol = BigInt(Math.floor((usd / dollars) * 1e9 * share))
    const [spend, receive] = buy ? [cash, sol] : [sol, cash]
    const order = { market: SOL, buy, spend, receive, prices: accounts }
    await sponsored(name, await vault.swap(at, trader.address, order))
    console.log(`  At $${dollars.toFixed(2)}, in ${Math.round(performance.now() - started)} ms.`)
    console.log(
      `  Now ${Number(await held(usdc)) / 1e6} USDC and ${Number(await held(SOL.mint)) / 1e9} SOL.`,
    )
  }

  await trade('Buy $10 of SOL', true, 10)
  await trade('Sell $9 of SOL', false, 9)
  await trade('Buy $50 of SOL and get a tenth of it', true, 50, 0.1).then(
    () => Promise.reject(new Error('The vault let a terrible trade through')),
    (error: Error) => console.log('A terrible trade is refused:', error.message),
  )
  await sponsored('Log out', vault.revoke(at, trader.address))
  await send(
    'Withdraw',
    [await open(owner.address, usdc), await vault.withdraw(at, usdc, 2n ** 60n)],
    [owner],
  )
  console.log(`  Now ${Number(await held(usdc)) / 1e6} USDC.`)
} finally {
  stop()
}
