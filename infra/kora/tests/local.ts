// Kora and the gate on this computer, trading on devnet. For the app's own screens, see the README.
//   PAYER=<path to a keypair with a little devnet SOL> node tests/local.ts
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import {
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from '@solana/kit'
import { devnet, sendSol } from '../../../src/instant/program.ts'
import { buildTransaction, startKora } from './chain.ts'

const RPC = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com'
export const rpc = createSolanaRpc(RPC)
export const payer = await createKeyPairSignerFromBytes(
  Uint8Array.from(JSON.parse(readFileSync(process.env.PAYER!, 'utf8')) as number[]),
)

export async function landed(signature: Signature) {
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

/** Send what the payer pays for, and wait for it. */
export async function send(name: string, instructions: Instruction[], signers: KeyPairSigner[]) {
  const wire = await buildTransaction(rpc, instructions, [payer, ...signers], {
    feePayer: payer.address,
  })
  const id = getSignatureFromTransaction(getTransactionDecoder().decode(getBase64Encoder().encode(wire)))
  await rpc.sendTransaction(wire, { encoding: 'base64' }).send()
  await landed(id)
  console.log(`${name}: ${id}`)
}

/** Fresh wallets every time, with a little devnet SOL each. */
export async function startGate(port: number, origins: string[]) {
  const kora = await startKora({ program: devnet.program, rpcUrl: RPC })
  const seed = randomBytes(32).toString('hex')
  const keeper = await createKeyPairSignerFromPrivateKeyBytes(Buffer.from(seed, 'hex'))
  const server = spawn(process.execPath, [join(import.meta.dirname, '../server.ts')], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: `${port}`,
      ORIGINS: origins.join(),
      SOLANA_RPC_URL: RPC,
      KEEPER_SEED: seed,
      KORA_URL: kora.url,
      KORA_WALLET: kora.feeWallet,
      KORA_API_KEY: kora.apiKey,
      KORA_HMAC_SECRET: kora.hmacSecret,
      KORA_REDIS_URL: kora.redisUrl,
    },
  })
  const stop = () => {
    server.kill()
    kora.stop()
  }
  try {
    await send(
      'Fund the fee wallet and the price keeper',
      [
        sendSol(payer.address, kora.feeWallet, 5_000_000),
        sendSol(payer.address, keeper.address, 10_000_000),
      ],
      [],
    )
    const url = `http://127.0.0.1:${port}`
    while (!(await fetch(`${url}/healthz`).catch(() => null))?.ok) await wait(200)
    return { url, feeWallet: kora.feeWallet, stop }
  } catch (error) {
    stop()
    throw error
  }
}

if (import.meta.main) {
  const { url, stop } = await startGate(8787, ['http://localhost:4173', 'http://127.0.0.1:4173'])
  console.log(`Ready at ${url}`)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
