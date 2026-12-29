import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import type { Firestore } from '@google-cloud/firestore'
import { assets, type Ticker } from '../../src/market/assets.ts'
import { decodeHistory, encodeHistory, type ChartHistory } from '../../src/market/feed.ts'
import { dayMs, frames, normalize, type Frame } from '../../src/market/timeline.ts'

// A chart as the provider sent it, before live prices.
export interface Copy extends Omit<ChartHistory, 'confirmed'> {
  // How many shares one token counted as.
  per: number
  // When every candle was last read, not only the newest.
  whole: number
}
interface Stored {
  body: Buffer
  per: number
  whole: number
  expiresAt: Date
}

// Every candle is read again each day, so a correction never waits longer than that.
export const copyMs = dayMs
const compress = promisify(gzip)
const expand = promisify(gunzip)
// A visitor may be waiting. The provider answers in about half a second.
const waitMs = 1500
// After a failure, charts do without for a while instead of each waiting in turn.
const pauseMs = 10000

// The last copy of each chart, in Firestore. Servers share it, and a new release starts with it.
// It only saves time and budget, so a failure here never reaches a chart.
export function sharedCharts(open: () => Promise<Firestore>) {
  let pausedUntil = 0

  // The token is part of the name, so a ticker that moves to another one starts over.
  const chart = async (symbol: Ticker, frame: Frame) =>
    (await open()).collection('charts').doc(assets[symbol].mint + '-' + frame)

  // Not an error for the alerts, because charts carry on without it.
  const report = () => console.info('Shared charts are unavailable.')

  async function find(symbol: Ticker, frame: Frame): Promise<Copy | undefined> {
    const stored = (await (await chart(symbol, frame)).get()).data() as Stored | undefined
    // Firestore can take a day to delete what has expired.
    if (!stored || Date.now() >= stored.whole + copyMs) return undefined
    const { updated, bars, warmup } = decodeHistory(JSON.parse(String(await expand(stored.body))))
    if (!normalize(bars, frames[frame])) return undefined
    return { updated, bars, warmup, per: stored.per, whole: stored.whole }
  }

  return {
    async load(symbol: Ticker, frame: Frame) {
      if (Date.now() < pausedUntil) return undefined
      try {
        return await new Promise<Copy | undefined>((resolve, reject) => {
          setTimeout(reject, waitMs).unref()
          find(symbol, frame).then(resolve, reject)
        })
      } catch {
        if (Date.now() >= pausedUntil) report()
        pausedUntil = Date.now() + pauseMs
        return undefined
      }
    },
    // Nobody waits for this. Between requests Cloud Run leaves a server almost no CPU, so a slow
    // save says nothing about the database and must not stop the next visitor's charts loading.
    async save(symbol: Ticker, frame: Frame, copy: Copy) {
      if (Date.now() < pausedUntil) return
      try {
        const { per, whole } = copy
        const body = await compress(encodeHistory(copy))
        const stored: Stored = { body, per, whole, expiresAt: new Date(whole + copyMs) }
        await (await chart(symbol, frame)).set(stored)
      } catch {
        report()
      }
    },
  }
}
export type SharedCharts = ReturnType<typeof sharedCharts>
