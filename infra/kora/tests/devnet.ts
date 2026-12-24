// Opens a vault on devnet and trades it, with Kora paying. Fake money only.
//   PAYER=<path to a keypair with a little devnet SOL> node tests/devnet.ts
import { readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import {
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getBase64Encoder,
  type Address,
  type Base64EncodedWireTransaction,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from '@solana/kit'
import { KoraClient } from '@solana/kora'
import * as vault from '../../../src/instant/program.ts'
import { sponsor } from '../sponsor.ts'
import { buildTransaction, newSigner, startKora } from './chain.ts'

const RPC = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com'
const DOLLAR = 1_000_000n
const rpc = createSolanaRpc(RPC)
const payer = await createKeyPairSignerFromBytes(
  Uint8Array.from(JSON.parse(readFileSync(process.env.PAYER!, 'utf8')) as number[]),
)
const [owner, trader, solPrice, usdcPrice] = await Promise.all([
  newSigner(),
  newSigner(),
  newSigner(),
  newSigner(),
])

async function landed(signature: Signature) {
  for (let tries = 0; tries < 60; tries++) {
    const { value } = await rpc.getSignatureStatuses([signature]).send()
    if (value[0]?.err)
      throw new Error(`${signature} failed: ${JSON.stringify(value[0].err, (_, v) => String(v))}`)
    if (value[0]?.confirmationStatus && value[0].confirmationStatus !== 'processed') return signature
    await wait(500)
  }
  throw new Error(`${signature} did not land`)
}

async function send(name: string, instructions: Instruction[], signers: KeyPairSigner[]) {
  const wire = await buildTransaction(rpc, instructions, [payer, ...signers], {
    feePayer: payer.address,
  })
  const id = getSignatureFromTransaction(getTransactionDecoder().decode(getBase64Encoder().encode(wire)))
  await rpc.sendTransaction(wire as Base64EncodedWireTransaction, { encoding: 'base64' }).send()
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

const rent = Number(await rpc.getMinimumBalanceForRentExemption(BigInt(vault.PRICE_SIZE)).send())
await send(
  'Create two price accounts',
  [solPrice, usdcPrice].map(({ address }) => vault.createPriceAccount(payer.address, address, rent)),
  [solPrice, usdcPrice],
)

const kora = await startKora({ program: vault.devnet.program, rpcUrl: RPC })
try {
  await send('Fund the fee wallet', [vault.sendSol(payer.address, kora.feeWallet, 5_000_000)], [])
  const client = new KoraClient({ rpcUrl: kora.url, apiKey: kora.apiKey, hmacSecret: kora.hmacSecret })
  const seen = new Set<string>()
  const claim = async (id: string) => !seen.has(id) && Boolean(seen.add(id))
  const wyklo = {
    kora: client,
    rpc,
    vaultProgram: vault.devnet.program,
    feeWallet: kora.feeWallet,
    claim,
  }
  const sponsored = async (name: string, instruction: Instruction) => {
    const started = performance.now()
    const wire = await buildTransaction(rpc, [instruction], [trader], { feePayer: kora.feeWallet })
    const id = await landed(await sponsor(wyklo, wire))
    console.log(`${name}: ${id} (${Math.round(performance.now() - started)} ms)`)
  }
  const post = () => {
    const now = Math.floor(Date.now() / 1000)
    return send(
      'Post prices',
      [
        vault.postPrice(solPrice.address, SOL, 100, now),
        vault.postPrice(usdcPrice.address, vault.usdcFeed, 1, now),
      ],
      [solPrice, usdcPrice],
    )
  }
  const prices = [solPrice.address, usdcPrice.address] as const
  const sol = 100_000_000n

  await post()
  await sponsored(
    'Buy 0.1 SOL for 10 USDC',
    await vault.swap(at, trader.address, {
      market: SOL,
      buy: true,
      spend: 10n * DOLLAR,
      receive: sol,
      prices,
    }),
  )
  console.log('Vault holds', await held(usdc), 'USDC units and', await held(SOL.mint), 'SOL units')
  await post()
  await sponsored(
    'Sell 0.1 SOL for 10 USDC',
    await vault.swap(at, trader.address, {
      market: SOL,
      buy: false,
      spend: sol,
      receive: 10n * DOLLAR,
      prices,
    }),
  )
  console.log('Vault holds', await held(usdc), 'USDC units and', await held(SOL.mint), 'SOL units')

  await post()
  const robbery = await vault.swap(at, trader.address, {
    ...{ market: SOL, buy: true, spend: 90n * DOLLAR, receive: 1_000_000n, prices },
  })
  await sponsored('A terrible trade', robbery).then(
    () => Promise.reject(new Error('The vault let a terrible trade through')),
    (error: Error) => console.log('A terrible trade is refused:', error.message.slice(0, 160)),
  )
  await sponsored('Log out', vault.revoke(at, trader.address))
  await send(
    'Withdraw',
    [await open(owner.address, usdc), await vault.withdraw(at, usdc, 2n ** 60n)],
    [owner],
  )
  console.log('Vault holds', await held(usdc), 'USDC units')
} finally {
  kora.stop()
}
