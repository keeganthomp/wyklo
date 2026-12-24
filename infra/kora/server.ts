// Starts the gate beside Kora and Redis, on devnet. Its prices are unsigned, so it must never serve mainnet.
import {
  address,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  getBase64Decoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Base64EncodedWireTransaction,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit'
import { KoraClient } from '@solana/kora'
import { setTimeout as wait } from 'node:timers/promises'
import { createClient } from 'redis'
import { devnet, PRICE_SIZE } from '../../src/instant/program.ts'
import { buildTransaction } from '../../src/instant/transaction.ts'
import { gate } from './gate.ts'
import { jupiterPrices, priceKeeper } from './prices.ts'
import { sponsor } from './sponsor.ts'

function need(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name}`)
  return value
}

const rpc = createSolanaRpc(need('SOLANA_RPC_URL'))
const seed = need('KEEPER_SEED')
const payer = await createKeyPairSignerFromPrivateKeyBytes(Buffer.from(seed, 'hex'))
const redis = await createClient({ url: need('KORA_REDIS_URL') })
  .on('error', () => console.error('Redis connection lost'))
  .connect()
const kora = new KoraClient({
  rpcUrl: need('KORA_URL'),
  apiKey: need('KORA_API_KEY'),
  hmacSecret: need('KORA_HMAC_SECRET'),
})

async function send(instructions: Instruction[], signers: KeyPairSigner[]) {
  const { value: latest } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const bytes = await buildTransaction(instructions, signers, { feePayer: payer.address, latest })
  const wire = getBase64Decoder().decode(bytes) as Base64EncodedWireTransaction
  const id = getSignatureFromTransaction(getTransactionDecoder().decode(bytes))
  await rpc.sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' }).send()
  for (let tries = 0; tries < 25; tries++) {
    const { value } = await rpc
      .getSignatureStatuses([id])
      .send()
      .catch(() => ({ value: [null] }))
    if (value[0]?.err) throw new Error('Posting a price failed')
    if (value[0]?.confirmationStatus && value[0].confirmationStatus !== 'processed') return
    await wait(400)
  }
  throw new Error('Posting a price took too long')
}

const prices = priceKeeper({
  payer,
  seed,
  rent: Number(await rpc.getMinimumBalanceForRentExemption(BigInt(PRICE_SIZE)).send()),
  exists: async (account) =>
    (await rpc.getAccountInfo(account, { encoding: 'base64' }).send()).value !== null,
  send,
  dollars: jupiterPrices(),
})

const feeWallet = address(need('KORA_WALLET'))
const wyklo = {
  kora,
  rpc,
  vaultProgram: devnet.program,
  feeWallet,
  claim: async (id: string) =>
    (await redis.set(`sent:${id}`, '1', {
      condition: 'NX',
      expiration: { type: 'EX', value: 300 },
    })) !== null,
}

const server = gate({
  origins: need('ORIGINS').split(','),
  feeWallet,
  prices,
  send: (transaction) => sponsor(wyklo, transaction),
})
server.listen(Number(process.env.PORT ?? 8080), () =>
  console.log(`Posting prices from ${payer.address}`),
)
process.once('SIGTERM', () => server.close(() => process.exit()))
