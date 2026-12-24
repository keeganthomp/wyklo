// The only part of this folder that browsers reach. It posts prices and passes transactions to sponsor.ts.
//
//   GET  /wallet                       the fee wallet, which must pay for every transaction
//   POST /prices {"symbol":"SOL"}      a new price on chain, its age and the accounts that hold it
//   POST /send   {"transaction":"…"}   Wyklo pays for it if it is one trade or one log out, and answers when final
import { createServer, type IncomingMessage } from 'node:http'
import { KoraError, KoraErrorCode } from '@solana/kora'
import { markets } from '../../src/instant/program.ts'
import { hasKey } from '../../src/shared/keys.ts'
import type { Ticker } from '../../src/market/assets.ts'
import { refusal } from '../../src/instant/program.ts'
import type { Posted } from './prices.ts'
import { Refused } from './sponsor.ts'

// A version 1 transaction is at most 4,096 bytes, which is 5,464 in base64.
const maxBody = 6000
const maxAtOnce = 32

export interface Gate {
  // The pages that may use it.
  origins: string[]
  feeWallet: string
  prices: (symbol: Ticker) => Promise<Posted>
  // `landed` is undefined when it was sent and nobody knows yet what became of it.
  send: (transaction: string) => Promise<{ signature: string; landed: boolean | undefined }>
}

export function gate({ origins, feeWallet, prices, send }: Gate) {
  let active = 0

  async function answer(path: string | undefined, req: IncomingMessage) {
    if (path === '/prices') {
      const { symbol } = await body(req)
      if (!hasKey(markets, symbol)) throw new Refused('No such market')
      const { time, ...posted } = await prices(symbol)
      // An age, because the browser's clock may be wrong.
      return { ...posted, age: Date.now() - time * 1000 }
    }
    const { transaction } = await body(req)
    if (typeof transaction !== 'string') throw new Refused('Not a transaction')
    return send(transaction)
  }

  return createServer({ headersTimeout: 10000, requestTimeout: 15000 }, async (req, res) => {
    function reply(code: number, content?: object) {
      res.writeHead(code, content && { 'content-type': 'application/json' })
      res.end(content && JSON.stringify(content))
    }
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    if (req.url === '/healthz') return reply(200, { ok: true })
    if (!['/wallet', '/prices', '/send'].includes(req.url ?? '')) return reply(404)
    const { origin } = req.headers
    res.setHeader('vary', 'Origin')
    if (!origin || !origins.includes(origin)) return reply(403)
    res.setHeader('access-control-allow-origin', origin)
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-headers', 'Content-Type')
      res.setHeader('access-control-max-age', '7200')
      return reply(204)
    }
    if (req.url === '/wallet') return reply(200, { feeWallet })
    if (req.method !== 'POST') return reply(405)
    if (active >= maxAtOnce) return reply(429, { error: 'Busy. Try again in a moment.' })
    active++
    try {
      reply(200, await answer(req.url, req))
    } catch (error) {
      // Kora's and the RPC's own errors stay here. They can name addresses and settings.
      const reason = reasonFor(error)
      if (reason) reply(400, { error: reason })
      else {
        console.error(error instanceof Error ? error.message : error)
        reply(502, { error: 'That didn’t go through.' })
      }
    } finally {
      active--
    }
  })
}

// Why nothing was sent. Undefined when it might have been, so nobody is told that it is safe to try again.
function reasonFor(error: unknown) {
  if (error instanceof Refused) return error.message
  if (!(error instanceof KoraError)) return
  if (error.code === KoraErrorCode.InvalidTransaction)
    return refusal(error.message) ?? 'The vault refused it.'
  if (error.code === KoraErrorCode.UsageLimitExceeded) return 'No free trades left today.'
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > maxBody) throw new Refused('Too large')
  }
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object') return value as Record<string, unknown>
  } catch {}
  throw new Refused('Not JSON')
}
