// What a room request must look like, how often one is allowed and how it is refused.
// The room store and the access check follow these.
import { randomUUID } from 'node:crypto'
import { isTicker, type Ticker } from '../../src/market/assets.ts'
import { dayMs, isFrame } from '../../src/market/timeline.ts'
import { shape, type Line } from '../../src/rooms/protocol.ts'
import { roomDrawings, roomSize, roomText } from '../../src/shared/limits.ts'

export type Input = Record<string, unknown>

export const expired = 'This room has ended or the link has expired.'
export const outsider = 'Join the room first.'
export const hostOnly = 'Only the host can do that.'
export const denied = 'The host controls drawing access.'
export const full = 'The room is full of drawings. Remove a few first.'
const ownFull = 'That’s all the drawings one person can add. Remove a few first.'
export const removed = 'The host removed you from this room.'
export const closed = 'The host closed this room to new people.'
export const chartChanged = 'The chart changed. Try again.'

export function slowDown(ms: number): never {
  throw new Response('Slow down and try again shortly.', {
    status: 429,
    headers: { 'retry-after': String(Math.ceil(ms / 1000)), 'cache-control': 'no-store' },
  })
}
export function check(ok: unknown, message = 'Invalid request', status = 400): asserts ok {
  if (!ok) throw new Response(message, { status })
}
export const validId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
export function text(value: unknown, max: number) {
  check(typeof value === 'string' && value.trim() && value.length <= max)
  return value.trim()
}
// Without hidden characters, or marks stacked over what is around them.
const plain = (value: string) => value.replace(/\p{C}/gu, '').replace(/(\p{M}{2})\p{M}+/gu, '$1')
// Some characters take six times their size to store, so a few messages of them could fill a room.
export const message = (value: unknown) =>
  text(typeof value === 'string' ? value.replace(/[^\P{Cc}\n]|\p{Cs}/gu, '') : value, roomText.message)
// A drawing as it is stored.
export function stroke(input: unknown) {
  const line = shape(input)
  check(line)
  if (line.text === undefined) return line
  const label = plain(line.text).trim()
  check(label)
  return { ...line, text: label }
}
// The drawings already on a chart when its owner starts a room.
export function firstLines(input: unknown, author: string, symbol: Ticker): Line[] {
  if (input === undefined) return []
  check(Array.isArray(input) && input.length <= roomDrawings.room.count)
  const lines = input.map((line) => ({ ...stroke(line), id: author, uid: randomUUID(), symbol }))
  checkSpace(lines, author, author)
  return lines
}
export function checkSpace(lines: Line[], author: string, host: string) {
  const used = {
    room: { count: 0, bytes: 0 },
    guests: { count: 0, bytes: 0 },
    person: { count: 0, bytes: 0 },
  }
  for (const line of lines) {
    const bytes = JSON.stringify(line).length
    for (const share of [used.room, line.id !== host && used.guests, line.id === author && used.person])
      if (share) {
        share.count++
        share.bytes += bytes
      }
  }
  const over = (who: keyof typeof used) =>
    used[who].count > roomDrawings[who].count || used[who].bytes > roomDrawings[who].bytes
  check(!over('room'), full, 409)
  if (author === host) return
  check(!over('person'), ownFull, 409)
  check(!over('guests'), full, 409)
}
// A name others can trust at a glance. Nobody can pass as the host, copy a name already in the
// room, hide characters in one or stack marks over the chat.
export function displayName(value: unknown, others: string[] = [], host = false) {
  const tidy = plain(text(value, roomText.name).normalize('NFKC'))
    .replaceAll('·', '')
    .replace(/\s+/g, ' ')
    .trim()
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const cut = (name: string, room: number) => [...name].slice(0, room).join('').trim()
  const reserved = !host && ['host', 'you'].some((word) => same(word, tidy))
  const base = (!reserved && cut(tidy, roomText.name)) || (host ? 'Host' : 'Guest')
  let name = base
  for (let n = 2; others.some((other) => same(other, name)); n++) {
    const suffix = ' ' + n
    name = cut(base, roomText.name - suffix.length) + suffix
  }
  return name
}
// Only the relay's address may reach another visitor or be stored, whatever a browser sends.
export function relayedOnly(sdp: string) {
  return sdp
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('a=candidate:') || / typ relay( |$)/.test(line))
    .map((line) =>
      line
        .replace(/ raddr \S+ rport \d+/, ' raddr 0.0.0.0 rport 0')
        .replace(/^c=.*/, 'c=IN IP4 0.0.0.0')
        .replace(/^m=application \d+/, 'm=application 9'),
    )
    .join('\r\n')
}
export function view({ symbol, frame }: Input) {
  check(isTicker(symbol) && isFrame(frame))
  return { symbol, frame }
}
export function checkTradeVersions(versions: unknown) {
  if (versions === undefined) return
  check(
    versions &&
      typeof versions === 'object' &&
      !Array.isArray(versions) &&
      Object.keys(versions).length <= roomSize.people &&
      Object.entries(versions).every(
        ([key, rev]) => /^[a-f0-9]{32}$/.test(key) && Number.isSafeInteger(rev),
      ),
  )
}
// The markers a peer shares, ready to store, or null once there are none.
export function tradeMarkers({ trades, tradeRev }: Input, now: number) {
  check(
    typeof tradeRev === 'number' &&
      Number.isSafeInteger(tradeRev) &&
      tradeRev > 0 &&
      Array.isArray(trades) &&
      trades.length <= roomSize.trades,
  )
  for (const marker of trades) {
    check(Array.isArray(marker) && marker.length === 4)
    const [minute, symbol, buy, paper] = marker
    check(
      Number.isSafeInteger(minute) &&
        Math.abs(minute * 60000 - now) < dayMs + 60000 &&
        isTicker(symbol) &&
        typeof buy === 'boolean' &&
        typeof paper === 'boolean',
    )
  }
  return { tradeRev, trades: trades.length ? JSON.stringify(trades) : null }
}
