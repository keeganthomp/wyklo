import type { Ticker } from '../../src/market/assets.ts'

// How many shares one token counts as, and a change that may already be scheduled.
interface Scale {
  now: number
  next: number
  // When the next one takes over, in seconds.
  at: number
}
export type Scales = Map<Ticker, Scale>
const rereadMs = 60000

const accountType = 165
const transferFeeType = 1
const scaledAmountType = 25
// Each extension is a type, a length and its data, after the mint and a type byte.
function extension(data: Buffer, wanted: number): Buffer | undefined {
  for (let i = accountType + 1; i + 4 <= data.length;) {
    const type = data.readUInt16LE(i)
    const start = i + 4
    const end = start + data.readUInt16LE(i + 2)
    if (type === wanted) return data.subarray(start, end)
    i = end
  }
  return undefined
}
// Read it from a mint account. Solana calls this the scaled UI amount.
export function readScale(data: Buffer): Scale {
  const found = extension(data, scaledAmountType)
  if (!found) return { now: 1, next: 1, at: 0 }
  // An authority comes first.
  const now = found.readDoubleLE(32)
  const at = Number(found.readBigInt64LE(40))
  const next = found.readDoubleLE(48)
  if (![now, next].every((n) => n > 0 && Number.isFinite(n))) throw Error('Invalid share count')
  return { now, next, at }
}
// Whether the issuer keeps part of every transfer, now or from a coming epoch.
export function transferFee(data: Buffer) {
  const found = extension(data, transferFeeType)
  // Two authorities and the amount withheld, then two fees that end in basis points.
  return !!found && (found.readUInt16LE(88) > 0 || found.readUInt16LE(106) > 0)
}
export const sharesIn = ({ now, next, at }: Scale) => (Date.now() / 1000 < at ? now : next)

// Pools and candles price a whole token. Dividing by this gives the price of one share, and
// adjusts older candles for every dividend and split since, as stock charts do.
export function shareCounts(read: () => Promise<Scales>) {
  let scales: Scales | undefined
  let checked = -Infinity
  let loading: Promise<void> | undefined
  const reload = () =>
    (loading ??= read()
      .then((next) => {
        scales = next
        checked = Date.now()
      })
      .finally(() => (loading = undefined)))

  return {
    // Settles at once after the first read. A later failure keeps the last answer.
    async ready() {
      if (!scales) return reload()
      if (Date.now() - checked < rereadMs) return
      checked = Date.now()
      void reload().catch(() => console.error('Share counts could not be read.'))
    },
    per(symbol: Ticker) {
      const scale = scales?.get(symbol)
      return scale ? sharesIn(scale) : 1
    },
    current: () => Object.fromEntries(Array.from(scales ?? [], ([s, scale]) => [s, sharesIn(scale)])),
  }
}
export type ShareCounts = ReturnType<typeof shareCounts>
