// Opens a vault on devnet and trades it, with Kora paying. Fake money only.
//   PAYER=<path to a keypair with a little devnet SOL> node tests/devnet.ts
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import {
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getBase64Encoder,
  type Address,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from '@solana/kit'
import * as vault from '../../../src/instant/program.ts'
import type { Posted } from '../prices.ts'
import { buildTransaction, freePort, newSigner, startKora } from './chain.ts'

const RPC = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com'
const DOLLAR = 1_000_000n
const rpc = createSolanaRpc(RPC)
const payer = await createKeyPairSignerFromBytes(
  Uint8Array.from(JSON.parse(readFileSync(process.env.PAYER!, 'utf8')) as number[]),
)
const [owner, trader] = await Promise.all([newSigner(), newSigner()])

async function landed(signature: Signature) {
  for (let tries = 0; tries < 60; tries++) {
    // Devnet's public RPC turns people away when it is busy.
    const { value } = await rpc
      .getSignatureStatuses([signature])
      .send()
      .catch(() => ({ value: [null] }))
    if (value[0]?.err)
      throw new Error(`${signature} failed: ${JSON.stringify(value[0].err, (_, v) => String(v))}`)
    if (value[0]?.confirmationStatus && value[0].confirmationStatus !== 'processed') return signature
    await wait(1_000)
  }
  throw new Error(`${signature} did not land`)
}

async function send(name: string, instructions: Instruction[], signers: KeyPairSigner[]) {
  const wire = await buildTransaction(rpc, instructions, [payer, ...signers], {
    feePayer: payer.address,
  })
  const id = getSignatureFromTransaction(getTransactionDecoder().decode(getBase64Encoder().encode(wire)))
  await rpc.sendTransaction(wire, { encoding: 'base64' }).send()
  await landed(id)
  console.log(`${name}: ${id}`)
}

const at = await vault.addresses(owner.address)
const { SOL } = vault.markets
const { usdc } = vault.devnet
const held = async (mint: Address) => {
  const [account] = await vault.tokenAccount(at.vault, mint)
  return BigInt((await rpc.getTokenAccountBalance(account).send()).value.amount)
}
const open = (holder: Address, mint: Address) => vault.openTokenAccount(payer.address, holder, mint)

await send(
  'Open a vault, add 100 test USDC and approve a trading key',
  [
    vault.sendSol(payer.address, at.vault, vault.vaultRent()),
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

const kora = await startKora({ program: vault.devnet.program, rpcUrl: RPC })
const port = await freePort()
const seed = randomBytes(32).toString('hex')
const keeper = await createKeyPairSignerFromPrivateKeyBytes(Buffer.from(seed, 'hex'))
const gate = spawn(process.execPath, [join(import.meta.dirname, '../server.ts')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: `${port}`,
    ORIGINS: 'http://localhost',
    SOLANA_RPC_URL: RPC,
    KEEPER_SEED: seed,
    KORA_URL: kora.url,
    KORA_WALLET: kora.feeWallet,
    KORA_API_KEY: kora.apiKey,
    KORA_HMAC_SECRET: kora.hmacSecret,
    KORA_REDIS_URL: kora.redisUrl,
  },
})
async function ask<T>(path: string, content: object) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: JSON.stringify(content),
  })
  const answer = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(answer.error)
  return answer
}

try {
  await send(
    'Fund the fee wallet and the price keeper',
    [
      vault.sendSol(payer.address, kora.feeWallet, 5_000_000),
      vault.sendSol(payer.address, keeper.address, 10_000_000),
    ],
    [],
  )
  while (!(await fetch(`http://127.0.0.1:${port}/healthz`).catch(() => null))?.ok) await wait(200)

  const sponsored = async (name: string, instruction: Instruction) => {
    const transaction = await buildTransaction(rpc, [instruction], [trader], {
      feePayer: kora.feeWallet,
    })
    const { signature } = await ask<{ signature: Signature }>('/send', { transaction })
    await landed(signature)
    console.log(`${name}: ${signature}`)
  }
  /** Trade at a new price, asking for only `share` of what it is worth, and say how long that took. */
  const trade = async (name: string, buy: boolean, usd: number, share = 1) => {
    const started = performance.now()
    const { dollars, accounts } = await ask<Posted>('/prices', { symbol: 'SOL' })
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
  gate.kill()
  kora.stop()
}
