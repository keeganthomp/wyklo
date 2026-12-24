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
import { createClient } from 'redis'
import { devnet } from '../../src/instant/program.ts'
import { buildTransaction } from '../../src/instant/transaction.ts'
import { gate } from './gate.ts'
import { jupiterPrices, PRICE_SIZE, priceKeeper } from './prices.ts'
import { sponsor } from './sponsor.ts'
import { watcher } from './watch.ts'

function need(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name}`)
  return value
}

const rpcUrl = need('SOLANA_RPC_URL')
const rpc = createSolanaRpc(rpcUrl)
const final = watcher(rpc, process.env.SOLANA_WS_URL ?? rpcUrl.replace(/^http/, 'ws'))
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
  if (!(await final(id))) throw new Error('Posting a price failed')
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
  send: async (transaction) => {
    const signature = await sponsor(wyklo, transaction)
    return { signature, landed: await final(signature) }
  },
})
server.listen(Number(process.env.PORT ?? 8080), () =>
  console.log(`Posting prices from ${payer.address}`),
)
process.once('SIGTERM', () => server.close(() => process.exit()))
