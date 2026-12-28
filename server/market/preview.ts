import { setTimeout as wait } from 'node:timers/promises'
import type * as Canvas from '@napi-rs/canvas'
import { chartPath } from '../../src/chart/location.ts'
import { paintStroke } from '../../src/chart/ink.ts'
import { readSnapshot, type Snapshot } from '../../src/chart/snapshot.ts'
import { viewEnd } from '../../src/chart/view.ts'
import { listed, marketPath, type Ticker } from '../../src/market/assets.ts'
import {
  dayMs,
  frameKeys,
  frames,
  timeline,
  type Candle,
  type Frame,
} from '../../src/market/timeline.ts'
import { roomPath } from '../../src/rooms/invite.ts'
import { dataCredit } from '../../src/shared/credit.ts'
import { clamp, price } from '../../src/shared/format.ts'
import { chartAddress } from '../../src/shared/hosts.ts'
import { traffic } from '../../src/shared/limits.ts'
import { palette } from '../../src/shared/palette.ts'
import { allowances } from '../shared/allowances.ts'
import { cardHeight, cardWidth, drawCandles, startCard } from './card.ts'
import type { History } from './history.ts'
import { asOf } from './page.ts'
import type { MarketData } from './routes.ts'

interface Preview {
  symbol: Ticker
  frame: Frame
  // The picture from the build, for when there are no candles to draw.
  still: string
  room?: boolean
  // What someone drew, and the part of the chart they shared.
  shared?: Snapshot
}

const shown = 48
// Where the candles end and the words begin.
const chartBottom = 368
// Fewer would look broken, and a new market can have only a few weeks.
const fewest = 12
// Candles thinner than this many to a card can't be seen in a feed.
const mostShown = 240
// Apps give up on a slow picture and show none, so send the still one before that.
const waitMs = 2000
const minuteMs = 60_000

// The name of each page's picture, and what the picture shows. Retired markets keep the still one.
const pages = new Map<string, string>()
const pictures = new Map<string, Preview>()
for (const symbol of listed) {
  const market = marketPath(symbol).slice(1).replace('/', '-')
  pages.set(marketPath(symbol), market + '-1D')
  for (const frame of frameKeys) {
    const chart = market + '-' + frame
    const room = 'room-' + symbol + '-' + frame
    pages.set(chartPath(symbol, frame), chart)
    pages.set(roomPath(symbol, frame), room)
    pictures.set(chart, { symbol, frame, still: `/${market}.jpg` })
    pictures.set(room, { symbol, frame, still: `/${room}.jpg`, room: true })
  }
}

// A shared chart, from its own address. Undefined unless it holds something the plain one doesn't.
function sharedPreview(path: string): Preview | undefined {
  const at = chartAddress(path)
  const plain = at?.snapshot ? pictures.get(pages.get(at.page) ?? '') : undefined
  const shared = plain && readSnapshot(plain.symbol, at!.snapshot)
  return shared?.view && { ...plain!, shared }
}

// The candles in someone's view, unless they have rolled out of what the server holds.
function viewed(bars: Candle[], { view }: Snapshot) {
  const end = viewEnd(view!, bars.at(-1)![0])
  const inside = bars.filter(([time]) => time >= view!.from && time <= end).slice(-mostShown)
  return inside.length < fewest ? undefined : inside
}

// The card's strokes are twice the chart's, because feeds shrink it. Notes stay out: anyone can
// write a link, and a picture from this site shouldn't carry a stranger's words.
const strokeScale = 2
function drawLines(
  c: Canvas.SKRSContext2D,
  { lines }: Snapshot,
  bars: Candle[],
  frame: Frame,
  y: (value: number) => number,
) {
  const { index } = timeline(bars, frames[frame])
  const dx = cardWidth / bars.length / strokeScale
  const surface = {
    dx,
    W: cardWidth / strokeScale,
    tx: (time: number) => (index(time) + 0.5) * dx,
    y: (value: number) => y(value) / strokeScale,
  }
  c.save()
  c.beginPath()
  c.rect(0, 0, cardWidth, chartBottom)
  c.clip()
  c.scale(strokeScale, strokeScale)
  c.font = '12px Inter'
  c.textBaseline = 'middle'
  c.lineJoin = 'round'
  for (const line of lines)
    if (line.kind !== 'text') paintStroke(c as unknown as CanvasRenderingContext2D, line, surface)
  c.restore()
}

// Leave structured data alone. Search engines want one lasting picture for each page.
export const withPreview = (page: string, name: string) =>
  page.replace(/((?:"og:image"|"twitter:image") content="[^"]+\/)[^/"]+"/g, `$1${name}"`)

function drawPreview(
  c: Canvas.SKRSContext2D,
  { symbol, frame, room, shared }: Preview,
  { bars, updated }: History,
) {
  const theirs = shared && viewed(bars, shared)
  const visible = theirs ?? bars.slice(-shown)
  const high = Math.max(...visible.map((b) => b[2]))
  const low = Math.min(...visible.map((b) => b[3]))
  // Make room for a target or a stop drawn beyond the candles, within reason.
  const spare = (high - low) / 2
  const drawn = theirs ? shared.lines.flatMap(({ points }) => points.map((p) => p[1])) : []
  const top = Math.max(high, ...drawn.map((p) => clamp(p, low, high + spare)))
  const bottom = Math.min(low, ...drawn.map((p) => clamp(p, low - spare, high)))
  const y = (value: number) => 44 + ((top - value) / (top - bottom || 1)) * 300
  function write(text: string, x: number, baseline: number, size: number, tracking: number) {
    c.font = `400 ${size}px Inter`
    c.letterSpacing = tracking + 'px'
    c.fillText(text, x, baseline)
  }
  startCard(c)
  drawCandles(c, visible, y, theirs?.length ?? shown)
  if (theirs) drawLines(c, shared, theirs, frame, y)
  c.fillStyle = palette.gray
  write(`${symbol}/USD · ${frame}${room ? ' · Join the live chart' : ''}`, 71, 416, 36, -0.8)
  write(`${asOf(updated)} · ${dataCredit}`, 72, 566, 26, -0.4)
  c.fillStyle = palette.ink
  write(price(symbol, bars.at(-1)![4]), 67, 510, 92, -5.4)
}

// Link previews drawn from the market's own candles. `load` reads a file from the build.
export function previews({ history }: MarketData, load: (path: string) => Promise<Response>) {
  // The first preview opens the drawing library, so the server starts without it.
  let opened: Promise<typeof Canvas> | undefined
  async function open() {
    const [library, font] = await Promise.all([import('@napi-rs/canvas'), load('/inter.woff2')])
    library.GlobalFonts.register(Buffer.from(await font.arrayBuffer()), 'Inter')
    return library
  }
  async function draw(preview: Preview, network?: string) {
    const chart = await history.read(preview.symbol, preview.frame, undefined, network)
    // No price is better than an old one that looks new.
    if (chart.bars.length < fewest || Date.now() - chart.updated > dayMs) return
    const { createCanvas } = await (opened ??= open())
    const canvas = createCanvas(cardWidth, cardHeight)
    drawPreview(canvas.getContext('2d'), preview, chart)
    return canvas.encode('jpeg', 90)
  }

  // Everyone who asks within a minute shares one picture, whatever version they name.
  const drawn = new Map<string, Promise<Buffer | undefined>>()
  let minute = 0
  function current(name: string, preview: Preview, network?: string) {
    const now = Math.floor(Date.now() / minuteMs)
    if (now !== minute) drawn.clear()
    minute = now
    const ready = drawn.get(name)
    if (ready) return ready
    const picture = draw(preview, network).catch(() => undefined)
    drawn.set(name, picture)
    // Try again for the next person.
    void picture.then((data) => data || drawn.get(name) !== picture || drawn.delete(name))
    return picture
  }

  const takeShared = allowances(1)

  return {
    // The picture a page should name. Cloudflare and chat apps keep a picture by its address, so
    // there is a new one every minute. It looks like any other version. See `versioned` in
    // scripts/discovery.ts. Whoever reads the page asks for the picture next, so get its candles. A
    // market's page already reads its own.
    offer(path: string, network?: string) {
      const plain = pages.get(chartAddress(path)?.page ?? path)
      if (!plain) return
      const { symbol, frame } = pictures.get(plain)!
      const name = sharedPreview(path) ? path.slice(1) : plain
      if (path !== marketPath(symbol)) history.read(symbol, frame, undefined, network).catch(() => {})
      const seconds = (Math.floor(Date.now() / minuteMs) * minuteMs) / 1000
      return `${name}.${seconds.toString(16)}.jpg`
    },
    // Undefined for a path that isn't one of these pictures.
    picture(path: string, network?: string) {
      const [, name, version] = /^\/([\w~/-]+)\.([0-9a-f]{8})\.jpg$/.exec(path) ?? []
      if (!name) return
      const at = parseInt(version, 16) * 1000
      const preview = pictures.get(name)
      if (preview) return respond(name, preview, at, network)
      const shared = sharedPreview('/' + name)
      if (!shared) return
      // Each one is drawn for a single link, so a flood of made-up links must not keep the server busy.
      if (drawn.has(name) || takeShared('', traffic.sharedPictures) <= 0)
        return respond(name, shared, at, network)
      const plain = pages.get(chartAddress('/' + name)!.page)!
      return respond(plain, pictures.get(plain)!, 0, network)
    },
  }
  async function respond(name: string, preview: Preview, version: number, network?: string) {
    const late = wait(waitMs, undefined, { ref: false })
    const data = await Promise.race([current(name, preview, network), late])
    const about = {
      'content-type': 'image/jpeg',
      // Nothing people make belongs in search results.
      ...(preview.room || preview.shared ? { 'x-robots-tag': 'noindex' } : {}),
    }
    if (!data)
      return new Response((await load(preview.still)).body, {
        headers: { ...about, 'cache-control': 'no-store' },
      })
    // Let Cloudflare keep it only under the minute it shows. Any other address was made up or is old.
    const matches = Math.abs(Date.now() - version) < 2 * minuteMs
    return new Response(new Uint8Array(data), {
      headers: { ...about, 'cache-control': matches ? 'public,max-age=86400' : 'no-cache' },
    })
  }
}
