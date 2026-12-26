import { assets, type Ticker } from '../market/assets.ts'
import { shape } from '../rooms/protocol.ts'
import { fromBase64, toBase64 } from '../shared/bytes.ts'
import { chartOptions, defaults, type ChartOptions } from './options.ts'
import type { Drawing, Point } from './drawings.ts'
import type { View } from './view.ts'

// Everything someone sees on a chart, short enough to travel in its link. Nothing is stored: the
// link is the chart. Parts are split by ~ and fields by _, which every chat app leaves alone:
//   candles_slow_volume ~ from_length[_scale_shift][_live] ~ trend_x_y_x_y ~ text_note_x_y
// Every part ends in a letter or number, since apps drop other endings from a link.
// Whole numbers are in base 36. Times are seconds, prices are ticks, and each point counts from
// the one before it.
export type Look = Pick<ChartOptions, 'type' | 'log' | 'enabled'>
export interface Snapshot {
  look: Look
  view?: View
  lines: Drawing[]
}
// Discord cuts a message at 2,000 characters, and the person sending the link may want to say something.
export const longest = 1500

export const lookOf = ({ type, log, enabled }: ChartOptions): Look => ({ type, log, enabled })
const sameLook = (a: Look, b: Look) =>
  a.type === b.type &&
  a.log === b.log &&
  a.enabled.length === b.enabled.length &&
  a.enabled.every((key) => b.enabled.includes(key))

const write = (value: number) => Math.round(value).toString(36)
const isNumber = (field: string) => /^-?[0-9a-z]{1,9}$/.test(field)
const readNumber = (field: string) => (isNumber(field) ? parseInt(field, 36) : NaN)
const writeText = (text: string) =>
  toBase64(new TextEncoder().encode(text)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const readText = (text: string) =>
  new TextDecoder().decode(fromBase64(text.replaceAll('-', '+').replaceAll('_', '/')))

function writeLine(symbol: Ticker, from: number, { kind, points, text }: Drawing) {
  const tick = 10 ** assets[symbol].digits
  const fields: string[] = text ? [kind, writeText(text)] : [kind]
  let [x, y] = [Math.round(from), 0]
  for (const [time, price] of points) {
    const next = [Math.round(time), Math.max(1, Math.round(price * tick))]
    fields.push(write(next[0] - x), write(next[1] - y))
    ;[x, y] = next
  }
  return fields.join('_')
}
function readLine(symbol: Ticker, from: number, part: string): Drawing | undefined {
  const tick = 10 ** assets[symbol].digits
  const [kind, ...fields] = part.split('_')
  // A note can hold the separator, so it is whatever comes before its one point.
  const note = kind === 'text' ? readText(fields.splice(0, fields.length - 2).join('_')) : undefined
  if (fields.length % 2) return
  const points: Point[] = []
  let [x, y] = [from, 0]
  for (let i = 0; i < fields.length; i += 2) {
    x += readNumber(fields[i])
    y += readNumber(fields[i + 1])
    if (!(x >= 0 && y > 0)) return
    points.push([x, y / tick])
  }
  return shape({ kind, points, text: note })
}

// Empty for an ordinary chart, which needs nothing but its address.
export function writeSnapshot(symbol: Ticker, { look, view, lines }: Snapshot) {
  if (!view && sameLook(look, defaults)) return ''
  const parts = [[look.type, ...(look.log ? ['log'] : []), ...look.enabled].join('_')]
  if (view) {
    const { from, to, scale, panY, live } = view
    const stretched = scale !== 1 || panY ? [scale * 1000, panY * 1000] : []
    parts.push(
      [from, to - from, ...stretched]
        .map(write)
        .concat(live ? 'live' : [])
        .join('_'),
    )
    for (const line of lines) parts.push(writeLine(symbol, from, line))
  }
  return parts.join('~')
}

// Anyone can make up a link, so nothing here is trusted. One bad part spoils the whole.
export function readSnapshot(symbol: Ticker, text: string): Snapshot | undefined {
  if (text.length > longest) return
  const [first, second, ...rest] = text.split('~')
  const [type, ...names] = first.split('_')
  const log = names[0] === 'log'
  const wanted = log ? names.slice(1) : names
  const look = lookOf(chartOptions({ type, log, enabled: wanted } as Partial<ChartOptions>))
  if (look.type !== type || look.enabled.length !== wanted.length) return
  if (new Set(wanted).size !== wanted.length) return
  if (second === undefined) return { look, lines: [] }
  const fields = second.split('_')
  const live = fields.at(-1) === 'live'
  if (live) fields.pop()
  if (fields.length !== 2 && fields.length !== 4) return
  const [from, length, scale = 1000, panY = 0] = fields.map(readNumber)
  if (!(from >= 0 && from < 1e11 && length > 0 && length < 1e11)) return
  if (!(scale > 0 && Math.abs(panY) < 1e6)) return
  const view = { from, to: from + length, scale: scale / 1000, panY: panY / 1000, live }
  try {
    const lines = rest.map((part) => readLine(symbol, from, part))
    return lines.every((line) => !!line) ? { look, view, lines } : undefined
  } catch {
    // A note that isn't valid base64.
    return undefined
  }
}

// Keep only the points that bend a freehand stroke by more than this, in pixels.
export function simplify(
  points: Point[],
  [x, y]: [(t: number) => number, (p: number) => number],
  bend: number,
) {
  if (points.length < 3) return points
  const at = points.map(([time, price]) => [x(time), y(price)])
  const kept = new Set([0, points.length - 1])
  const spans = [[0, points.length - 1]]
  while (spans.length) {
    const [a, b] = spans.pop()!
    const [ax, ay] = at[a]
    const [dx, dy] = [at[b][0] - ax, at[b][1] - ay]
    let far = bend
    let split = 0
    for (let i = a + 1; i < b; i++) {
      const [px, py] = [at[i][0] - ax, at[i][1] - ay]
      const along = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)))
      const away = Math.hypot(px - along * dx, py - along * dy)
      if (away > far) [far, split] = [away, i]
    }
    if (split) {
      kept.add(split)
      spans.push([a, split], [split, b])
    }
  }
  return points.filter((_, i) => kept.has(i))
}
