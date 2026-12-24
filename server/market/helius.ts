import { setTimeout as wait } from 'node:timers/promises'
import { address } from '@solana/kit'
import { createHelius } from 'helius-sdk'
import { assets, symbols, type Ticker } from '../../src/market/assets.ts'
import { poolAddresses, priceBoard } from './pools.ts'
import { readScale, sharesIn, type Scales } from './shares.ts'
import type { LiveSource } from './source.ts'

const options = { commitment: 'processed', encoding: 'base64' } as const
type Client = ReturnType<typeof createHelius>

const scaled = symbols.filter((s) => assets[s].token2022)
const mints = scaled.map((s) => address(assets[s].mint))
async function readScales(client: Client): Promise<Scales> {
  const { value } = await client.getMultipleAccounts(mints, options)
  return new Map(
    value.map((account, i) => {
      if (!account) throw Error('Missing token ' + scaled[i])
      return [scaled[i], readScale(Buffer.from(account.data[0], 'base64'))]
    }),
  )
}

async function readPools(client: Client, apply: ReturnType<typeof priceBoard>) {
  const { context, value } = await client.getMultipleAccounts(poolAddresses, options)
  value.forEach((account, i) => {
    if (!account) throw Error('Missing pool for ' + symbols[i])
    apply(symbols[i], context.slot, account)
  })
}

// One read of every price, for the scheduled alert check.
export async function heliusPrices(apiKey: string) {
  const prices = new Map<Ticker, number>()
  const client = createHelius({ apiKey })
  const [scales] = await Promise.all([
    readScales(client),
    readPools(
      client,
      priceBoard((symbol, usd) => prices.set(symbol, usd)),
    ),
  ])
  for (const [symbol, scale] of scales) prices.set(symbol, prices.get(symbol)! / sharesIn(scale))
  return prices
}

export function helius(apiKey: string): LiveSource {
  return {
    scales: () => readScales(createHelius({ apiKey })),
    async stream(signal, on) {
      const client = createHelius({ apiKey })
      const live = await client.getKitRpcSubscriptions()
      const failed = new AbortController()
      const abortSignal = AbortSignal.any([signal, failed.signal])
      const apply = priceBoard(on.price)
      async function slots() {
        for await (const _ of await live.slotNotifications().subscribe({ abortSignal })) on.alive()
      }
      async function pool(symbol: Ticker, i: number) {
        const updates = live.accountNotifications(poolAddresses[i], options)
        for await (const { context, value } of await updates.subscribe({ abortSignal }))
          apply(symbol, context.slot, value)
      }
      // Subscriptions only report changes. Read the starting prices, then once a
      // minute, so a missed update cannot leave a quiet pool wrong for long.
      async function snapshots() {
        while (!abortSignal.aborted) {
          await readPools(client, apply)
          await wait(60000, undefined, { signal: abortSignal }).catch(() => {})
        }
      }
      try {
        await Promise.all([slots(), ...symbols.map(pool), snapshots()])
      } finally {
        // Ending every subscription closes the socket.
        failed.abort()
      }
    },
  }
}
