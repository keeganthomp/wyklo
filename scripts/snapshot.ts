import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { symbols, type Ticker } from '../src/market/assets.ts'
import { candles, row, intervalName, normalize, snapshotPath } from '../src/market/market.ts'
import { frames, frameKeys, type Frame } from '../src/market/timeline.ts'

const now = Date.now()
const pending = frameKeys.flatMap((frame) => symbols.map((symbol) => ({ symbol, frame })))
const files = new Map<string, string>()

async function download(symbol: Ticker, frame: Frame) {
  const interval = intervalName(frame)
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await candles(symbol, interval, 400, now, 16000)
      const bars = data.map((c) => row(c).map((n, i) => (i ? Number(n.toPrecision(8)) : n)))
      if (bars.length <= 80 || !normalize(bars, frames[frame])) throw Error('Invalid history')
      files.set('public/' + snapshotPath(symbol, frame), JSON.stringify(bars))
      return
    } catch (cause) {
      if (attempt === 4) throw Error('Unable to refresh ' + symbol + ' ' + frame, { cause })
      await wait(1000 * 2 ** attempt)
    }
  }
}

async function fetchSeries() {
  for (let job = pending.pop(); job; job = pending.pop()) {
    await download(job.symbol, job.frame)
    await wait(700)
  }
}

// Leave the existing snapshots intact if a provider request fails.
await Promise.all(Array.from({ length: 4 }, fetchSeries))
await mkdir('public/data', { recursive: true })
for (const [path, data] of files) await writeFile(path, data)
