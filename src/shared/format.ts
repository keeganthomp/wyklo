import { assets, type Ticker } from '../market/assets.ts'

const formats = new Map<number, Intl.NumberFormat>()
export function number(value: number, n = 2) {
  if (!Number.isFinite(value)) return '—'
  if (!formats.has(n))
    formats.set(
      n,
      new Intl.NumberFormat('en-US', { minimumFractionDigits: n, maximumFractionDigits: n }),
    )
  return formats.get(n)!.format(value)
}
export const money = (v: number | undefined, digits = 2) =>
  v !== undefined && Number.isFinite(v) ? (v < 0 ? '-$' : '$') + number(Math.abs(v), digits) : '—'
export const price = (sym: Ticker, v: number | undefined) => money(v, assets[sym].digits)
// Estimates stay in plain decimal notation, down to the asset's smallest unit.
export function quantity(sym: Ticker, value: number) {
  const digits = assets[sym].decimals
  const min = 1 / 10 ** digits
  const tiny = value > 0 && value < min
  const text = number(tiny ? min : value, digits).replace(/\.?0+$/, '')
  return (tiny ? '< ' : '') + text + ' ' + sym
}
// The same, short enough to read at a glance. Tiny positions keep every digit.
export function size(sym: Ticker, value: number) {
  if (value < 0.0001) return quantity(sym, value)
  return number(value, value >= 1 ? 4 : 6).replace(/\.?0+$/, '') + ' ' + sym
}
// Format first so half ticks and tiny assets use exactly the displayed price.
export function levelInput(sym: Ticker, value: number) {
  const digits = assets[sym].digits
  const text = number(value, digits).replaceAll(',', '')
  const units = Math.round(Number(text) * 10 ** digits)
  return units > 0 && Number.isSafeInteger(units) ? text : ''
}
const calendar = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
export const shortDate = (time: number) => calendar.format(time)
// In the reader's own time zone.
const moment = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
export const dateTime = (time: number) => moment.format(time)
// How long ago, in one unit.
export function ago(ms: number) {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return minutes + 'm ago'
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h ago'
  const days = Math.floor(minutes / 1440)
  return days < 7 ? days + 'd ago' : Math.floor(days / 7) + 'w ago'
}
export const percent = (v: number) =>
  Number.isFinite(v) ? (v >= 0 ? '+' : '') + number(v || 0) + '%' : '—'
// A price beside what it was 24 hours ago.
export interface DailyPrice {
  price: number
  open: number
}
export const dayChange = (q: DailyPrice) => 100 * (q.price / q.open - 1)
export const tone = (v: number) => (Number.isFinite(v) ? (v >= 0 ? 'positive' : 'negative') : '')
export const compact = (v: number) =>
  v >= 1e9
    ? number(v / 1e9) + 'B'
    : v >= 1e6
      ? number(v / 1e6) + 'M'
      : v >= 1e3
        ? number(v / 1e3) + 'K'
        : number(v)
// Only an Error has words meant for people.
export const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback)
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
export function val(s: string) {
  const value = Number(s)
  return Number.isFinite(value) && /^\d*\.?\d+$/.test(s) ? value : 0
}
