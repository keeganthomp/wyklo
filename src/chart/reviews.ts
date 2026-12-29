import type { Ticker } from '../market/assets.ts'
import { frames, type Frame } from '../market/timeline.ts'
import { isObject } from '../shared/checks.ts'
import { read, save, saveLater } from '../shared/storage.ts'
import type { Drawing } from './drawings.ts'
import { earliest, endOf, visits, type Scene, type Visit } from './visits.ts'

// One visit that has been on screen: its first and last candle then, in seconds, and when it was
// last new there, in milliseconds.
type Review = [start: number, end: number, at: number]
// By drawing, interval and edge, oldest first. Each interval has its own candles, so it tells its
// own story, and seeing one says nothing about another.
type Reviews = Record<string, Review[]>
// One sitting at a market.
export interface Look {
  symbol: Ticker
  // When it began. What is reviewed from here on stays on screen until the next one.
  from: number
  // Visits up to here were settled market by market, before each was kept on its own.
  before: number
  reviews: Reviews
}
type Looks = Partial<Record<Ticker, { from: number; left: number; seen?: number }>>

// Glancing at another tab or market keeps the same news on screen.
const glanceMs = 5 * 60_000
// Per drawing, interval and edge.
const maxReviews = 500
// Undo can bring a deleted drawing back, so its reviews outlive it for a while.
const forgetMs = 30 * 86_400_000

export const reviewsKey = (symbol: Ticker) => 'reviews' + symbol
const isReviews = (value: unknown): value is Reviews =>
  isObject(value) &&
  Object.values(value).every(
    (list) =>
      Array.isArray(list) &&
      list.every((r) => Array.isArray(r) && r.length === 3 && r.every(Number.isFinite)),
  )
export const readReviews = (symbol: Ticker) => read<Reviews>(reviewsKey(symbol), {}, isReviews)

export function lookAt(symbol: Ticker, now = Date.now()): Look {
  const last = read<Looks>('looks', {})[symbol]
  return {
    symbol,
    from: last && now - last.left < glanceMs ? last.from : now,
    before: last ? (last.seen ?? last.left) : 0,
    reviews: readReviews(symbol),
  }
}
export const leaveMarket = ({ symbol, from, before }: Look) =>
  save('looks', { ...read<Looks>('looks', {}), [symbol]: { from, left: Date.now(), seen: before } })

const nameOf = ({ key }: Drawing, frame: Frame, { edge }: Visit) => [key, frame, edge].join(':')
// More touches after a review are the same story. A close through the line after it is a new one.
const reviewOf = ({ reviews }: Look, line: Drawing, frame: Frame, visit: Visit) =>
  reviews[nameOf(line, frame, visit)]?.findLast(
    ([start, end]) => start <= visit.time && visit.time <= end,
  )
const isOld = ({ before }: Look, frame: Frame, visit: Visit) => endOf(visit, frames[frame]) <= before

export const isUnread = (look: Look, line: Drawing, frame: Frame, visit: Visit) =>
  !isOld(look, frame, visit) && !reviewOf(look, line, frame, visit)
// Unread, or read during this look.
export function isNews(look: Look, line: Drawing, frame: Frame, visit: Visit) {
  if (isOld(look, frame, visit)) return false
  const known = reviewOf(look, line, frame, visit)
  return !known || known[2] >= look.from
}

// This visit has been on screen, and no other.
export function review(look: Look, line: Drawing, frame: Frame, visit: Visit) {
  const known = reviewOf(look, line, frame, visit)
  if (known && known[1] >= visit.last) return
  const now = Date.now()
  // Another tab may have reviewed others since.
  const saved = readReviews(look.symbol)
  const keys = new Set(read<Drawing[]>('lines' + look.symbol, []).map((l) => l.key))
  const kept = Object.entries(saved).filter(
    ([name, list]) => keys.has(name.split(':')[0]) || list.some(([, , at]) => now - at < forgetMs),
  )
  const name = nameOf(line, frame, visit)
  const { last } = visit
  // The oldest candle loaded can cut a visit short.
  const start = Math.min(visit.start, known?.[0] ?? visit.start)
  const list = (saved[name] ?? []).filter(([first, end]) => end < start || first > last)
  list.push([start, last, known?.[2] ?? now])
  list.sort(([a], [b]) => a - b)
  // Fold the two oldest into one rather than let either come back as new.
  if (list.length > maxReviews) {
    const [[first], [, end, at]] = list.splice(0, 2)
    list.unshift([first, end, at])
  }
  look.reviews = { ...Object.fromEntries(kept), [name]: list }
  saveLater(reviewsKey(look.symbol), look.reviews)
}

// Whether a market not on screen has met one of its drawings unseen, and how far back to read
// before that can be told.
export function newsOf(symbol: Ticker, frame: Frame, scene: Scene) {
  const look = lookAt(symbol)
  const lines = read<Drawing[]>('lines' + symbol, [])
  return {
    news: lines.some((line) => visits(line, scene)?.some((v) => isUnread(look, line, frame, v))),
    missing: earliest(lines, scene),
  }
}
