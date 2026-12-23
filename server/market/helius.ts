import { setTimeout as wait } from 'node:timers/promises'
import { createHelius } from 'helius-sdk'
import { symbols, type Ticker } from '../../src/market/assets.ts'
import { poolAddresses, priceBoard } from './pools.ts'
import type { LiveSource } from './source.ts'

const options = { commitment: 'processed', encoding: 'base64' } as const
type Client = ReturnType<typeof createHelius>
type Connection = Parameters<typeof createHelius>[0]

async function readPools(client: Client, apply: ReturnType<typeof priceBoard>) {
  const { context, value } = await client.getMultipleAccounts(poolAddresses, options)
  value.forEach((account, i) => {
    if (!account) throw Error('Missing pool for ' + symbols[i])
    apply(symbols[i], context.slot, account)
  })
}

// One read of every price, for the scheduled alert check.
export async function heliusPrices(connection: Connection) {
  const prices = new Map<Ticker, number>()
  await readPools(
    createHelius(connection),
    priceBoard((symbol, usd) => prices.set(symbol, usd)),
  )
  return prices
}

export function helius(connection: Connection): LiveSource {
  return {
    async stream(signal, on) {
      const client = createHelius(connection)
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
