import { serverTime } from '../shared/clock.ts'
import { inside, moveAnchor, type Anchor } from './anchors.ts'
import type { ChartOptions } from './options.ts'
import type { Ticker } from '../market/assets.ts'
import {
  type Candle,
  type Frame,
  candleIndex,
  daySeconds,
  historySize,
  lastSettled,
  latestCandle,
  timeline,
  frames,
} from '../market/timeline.ts'
import { palette } from '../shared/palette.ts'
import { autoRange, type Fit } from './autoscale.ts'
import {
  brushOutside,
  brushPreview,
  keyed,
  savedLines,
  outside,
  sameStroke,
  type Drawing,
  type Tool,
  type Point,
} from './drawings.ts'
import type { ChartRoom, Trade } from '../rooms/protocol.ts'
import { type Study, type Series, type SeriesKey, createSeries } from './indicators.ts'
import { paintCandles, type Pane } from './candles.ts'
import { bindControls, clampScale, type snapTarget } from './controls.ts'
import { clearCrosshair, paintCrosshair } from './crosshair.ts'
import { awayFrom, paintDots, type Dot } from './dots.ts'
import { updateLegend } from './legend.ts'
import { paintPanels, panelTypes, type Panel } from './panels.ts'
import { paintBadges, paintPrices, placeBadges } from './price-axis.ts'
import { markers } from './markers.ts'
import { dated, earliest, visits, type Scene, type Visit } from './visits.ts'
import {
  leaveMarket,
  lookAt,
  readReviews,
  reviewsKey,
  type Activity,
  type Look,
  type Reading,
} from './reviews.ts'
import { viewEnd, type View as SharedView } from './view.ts'
import { label, line, paintStroke } from './ink.ts'
import { timeLabels } from './time-axis.ts'
import { reducedMotion } from '../shared/motion.ts'
import { read, saveLater, storageKey } from '../shared/storage.ts'
import { clamp, price } from '../shared/format.ts'
import { $ } from '../ui/dom.ts'

type Context = CanvasRenderingContext2D
interface Inspection {
  time: number
  fraction: number
  value?: number
}
interface View {
  frame: Frame
  count?: number
  scale: number
  panY: number
  anchor?: Inspection
}
const { bg, raise, ink, quiet } = palette
const grid = palette.soft
const overlays: SeriesKey[] = ['fast', 'slow', 'upper', 'lower', 'sma', 'vwap']
// Leave a little room after the newest candle.
const spacingFor = (width: number, count: number) => width / (count + Math.max(3, count * 0.047))
const countFor = (width: number, spacing: number) =>
  Math.min(width / spacing - 3, width / spacing / 1.047)
// A day of minutes. Past this, candles are thinner than a pixel and only cost time to draw.
const maxVisible = 1440
// How fast the live candle and wheel zoom close in on where they are going.
const easeMs = 45
// How long a flicked chart takes to lose most of its speed.
const glideMs = 250
const settled = (elapsed: number) => 1 - Math.exp(-Math.max(0, elapsed) / easeMs)
function canvas(el: HTMLCanvasElement, w: number, h: number, dpr: number) {
  el.width = Math.round(w * dpr)
  el.height = Math.round(h * dpr)
  const c = el.getContext('2d', { alpha: el.id !== 'base' })!
  c.scale(dpr, dpr)
  c.font = (w < 550 ? '11' : '12') + 'px Inter, sans-serif'
  c.textBaseline = 'middle'
  c.lineJoin = 'round'
  return c
}
export type Pixel = [x: number, y: number]
export type Transform = (v: number) => number
// Which candles are on screen, and how far their prices are stretched and moved.
interface Camera {
  count: number
  offset: number
  scale: number
  panY: number
}

// What a drawing made before the chart's size is known has to settle. All of it follows from the
// width at most. The scale always takes in this many candles, and looks this far past them.
export interface PageLayout {
  spacing: number
  axis: number
  fits: number
  reach: number
  ticks(fit: Fit, price: number): number[]
}
interface ChartEvents {
  level?(value?: number): void
  unavailable?(frame: Frame): void
  tool(k: Tool): void
  text(done: (value: string) => void): void
  custom(): void
  // Read back to an earlier time. False if it isn't available.
  reach?(time: number): Promise<boolean>
  trades(): Trade[]
  paint?(): void
  history?(canUndo: boolean, canRedo: boolean): void
  // A drawing was selected or let go.
  select?(): void
  // A horizontal line went to another price.
  moved?(key: string, from: number, to: number): void
}
export class Chart {
  readonly opts: ChartOptions
  readonly events: ChartEvents
  // Set where the chart is part of a longer page. An upright scroll then moves the page and not
  // the zoom, and everything sits where the drawing the page came with has it.
  readonly inPage?: (width: number) => PageLayout
  readonly el = $('plot')
  readonly legend = $('legend')
  readonly latest = $('return')
  readonly ticks = new Map<number, string>()
  declare sym: Ticker
  declare frame: Frame
  declare c: Context
  declare o: Context
  declare ink?: Context | null
  declare fills?: ReturnType<typeof markers> | null
  declare room?: ChartRoom | null
  private past: Drawing[][] = []
  private future: Drawing[][] = []
  private drawingsStale = false
  declare drawings: Drawing[]
  // Drawings from a shared link. They stand in for this person's own, which stay as they were.
  private shared?: Drawing[]
  // `reading` is the event someone chose, from its dot or the watchlist.
  declare selection?: {
    line: Drawing
    anchor: Anchor | null
    moving: boolean
    reading?: Reading
    reveal?: boolean
  }
  private replayed?: Map<Drawing, Visit[]>
  private replayedLog?: boolean
  private seeking?: boolean
  // What the watchlist promised, until the candles that show it are here.
  private arriving?: Activity
  private whole = false
  // When the provider last answered for these candles.
  confirmed = 0
  look?: Look
  dots?: Dot[]
  // The view on screen, and since when it has held still.
  rest?: { view: string; since: number }
  restTimer?: ReturnType<typeof setTimeout>
  dotLayer?: HTMLElement
  declare painted?: { projection: unknown[]; lines: Drawing[]; omit?: Drawing } | null
  declare projection: unknown[]
  declare enabled: Study[] | null
  declare activeStudies: Study[]
  declare legendStudies: Study[] | null
  declare panels: Panel[]
  declare keys: Study[]
  declare values: Text[]
  declare ind: Series
  declare bounds: Float64Array[]
  declare history: ReturnType<typeof createSeries>
  declare axisTime: ReturnType<typeof timeline>
  declare lastBar?: Candle
  declare readouts: (string[] | null)[]
  declare panelValues: (string[] | null)[]
  declare lastPrice: string
  axisLabels?: number[]
  axisBadges?: number
  // The drawn prices on the axis, and which of them sit above the live one.
  levels?: number[]
  levelSides?: Map<number, boolean>
  timeLabels?: number[]
  private axisChars = 0
  declare legendKey: number | null
  declare tradeInfo?: HTMLElement
  declare cursor?: Pixel | null
  pinned: Point | null = null
  declare motion?: Camera & { fromOffset: number; step(now: number): void }
  // The newest candle as drawn. It glides to each price while the labels show the exact one,
  // and a new candle slides the chart along instead of jumping.
  private live?: { bar: Candle; slide: number; at: number; until: number }
  // Time and price zoom still to apply, as logarithms.
  zooming?: { left: number; tall: number; anchor?: number; at: number }
  // Remember the original timestamp across coarser intervals and edge clamps.
  // Only reuse it while the user has left that restored view alone.
  private inspection?: Inspection
  private views?: Map<Ticker, View>
  private restored?: { offset: number; count: number; pin: Point | null }
  private switching = false
  awaitingProjection = false
  backdrop?: Frame
  viewRevision = 0
  declare preview?: Point | null
  declare glide?: { start: number; offset: number; velocity: number } | null
  declare count?: number
  declare x: Transform
  declare y: Transform
  declare tx: Transform
  declare value: Transform
  declare timeAt: Transform
  tool: Tool = 'cross'
  bars: Candle[] = []
  offset = 0
  scale = 1
  panY = 0
  points: Point[] = []
  private drafting = false
  dpr = 1
  declare w: number
  declare h: number
  declare W: number
  declare H: number
  declare dx: number
  declare bottom: number
  declare priceHeight: number
  declare first: number
  declare last: number
  declare start: number
  declare visible: number
  declare axis: number
  // The prices in view before anyone stretches or moves them.
  declare fit: Fit
  declare panelHeight: number
  // How much of the left edge the open drawing toolbar covers.
  rail = 0
  declare size: number
  declare inkFrame: number
  declare queued: number
  declare overlayDirty: boolean
  declare cross?: Pixel | null
  declare volume: boolean
  declare hidden: boolean
  declare firstPaint: boolean
  declare wasPointing: boolean
  snap = read('snap', true)
  declare touching: boolean
  declare bypass: boolean
  declare snapped: ReturnType<typeof snapTarget>
  constructor(options: ChartOptions, events: ChartEvents, inPage?: Chart['inPage']) {
    this.opts = options
    this.events = events
    this.inPage = inPage
    // Whole screen pixels, where the browser reports them. The plot is often a fraction wider.
    const observer = new ResizeObserver((entries) =>
      this.resize(entries?.at(-1)?.devicePixelContentBoxSize?.[0]),
    )
    try {
      observer.observe(this.el, { box: 'device-pixel-content-box' })
    } catch {
      observer.observe(this.el)
      this.watchDensity()
    }
    document.fonts.ready.then(() => {
      this.axisChars = 0
      this.render()
    })
    // Reload another tab's edits on the next switch, never midway through a gesture.
    document.defaultView?.addEventListener('storage', ({ key }) => {
      if (key === null || key === storageKey('lines' + this.sym)) this.drawingsStale = true
      if (this.look && (key === null || key === storageKey(reviewsKey(this.sym)))) {
        this.look.reviews = readReviews(this.sym)
        this.render()
      }
    })
    document.addEventListener?.('visibilitychange', () => {
      if (document.hidden) return this.leave()
      if (!this.sym) return
      this.look = lookAt(this.sym)
      this.rest = undefined
      // Another tab may have drawn here meanwhile. Saving over its lines would lose them.
      if (this.drawingsStale && !this.points.length && !this.room) this.resetDrawings(true)
      this.render()
    })
    document.defaultView?.addEventListener('pagehide', () => this.leave())
    // Nothing counts as seen behind a dialog, so look again once it closes.
    document.addEventListener?.('close', () => this.render(), true)
    bindControls(this)
  }
  // Safari doesn't report a move to a sharper screen as a change of size.
  private watchDensity() {
    const change = () => {
      this.resize()
      this.watchDensity()
    }
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', change, {
      once: true,
    })
  }
  resize(screen?: ResizeObserverSize) {
    const dpr = devicePixelRatio || 1
    // Emulated screens report sizes for the real one, so only trust a close match.
    const exact = (css: number, pixels = NaN) =>
      Math.abs(pixels - css * dpr) <= dpr ? pixels / dpr : css
    const w = exact(this.el.clientWidth, screen?.inlineSize)
    const h = exact(this.el.clientHeight, screen?.blockSize)
    if (!w || !h || (this.w === w && this.h === h && this.dpr === dpr)) return
    this.dpr = dpr
    this.axisChars = 0
    this.w = w
    this.h = h
    this.backdrop = undefined
    this.c = canvas($('base'), w, h, dpr)
    this.o = canvas($('overlay'), w, h, dpr)
    // ResizeObserver runs after animation callbacks. Don't present a blank backing store.
    if (this.queued) cancelAnimationFrame(this.queued)
    this.queued = 0
    this.paint()
    if (this.moving) this.render()
  }
  goLatest() {
    this.room?.detach?.()
    this.inspection = undefined
    this.unpin(false)
    this.moveTo(0)
  }
  autoScale() {
    this.room?.detach?.()
    this.moveTo(this.offset, this.visible, 1, 0)
  }
  // Whether prices fit themselves to the pane, or are on their way to.
  get auto(): boolean {
    const { scale, panY } = this.motion ?? this
    return scale === 1 && !panY
  }
  // Skip long flights through unrelated history.
  moveTo(offset: number, count = this.visible, scale = this.scale, panY = this.panY) {
    const { offset: fromOffset, visible: fromCount, scale: fromScale, panY: fromPan, motion: old } = this
    if (old?.count === count && old.offset === offset && old.scale === scale && old.panY === panY) return
    this.stopMotion()
    // The usual size follows the width of the pane, so leave it free to.
    const finish = () => {
      if (count !== fromCount) this.count = count === this.usualCount ? undefined : count
      this.scale = scale
      this.panY = panY
      this.motion = undefined
    }
    if (reducedMotion() || Math.abs(offset - fromOffset) >= fromCount * 2) {
      finish()
      this.offset = offset
    } else {
      const start = performance.now()
      const step = (now: number) => {
        const remaining = (1 - clamp((now - start) / 180, 0, 1)) ** 3
        const ease = (from: number, to: number) => to + (from - to) * remaining
        if (count !== fromCount) this.count = ease(fromCount, count)
        this.offset = ease(motion.fromOffset, motion.offset)
        this.scale = ease(fromScale, scale)
        this.panY = ease(fromPan, panY)
        if (!remaining) finish()
      }
      const motion = (this.motion = { count, offset, scale, panY, fromOffset, step })
    }
    this.render()
  }
  // Let go of everything someone was holding, reading or drawing.
  private release() {
    this.switching = false
    this.backdrop = this.inspection = this.restored = undefined
    this.unpin(false)
    this.stopMotion()
    this.deselect()
    this.cursor = this.snapped = this.preview = null
    this.points = []
  }
  reset(count?: number) {
    this.release()
    this.count = count
    this.offset = this.panY = 0
    this.scale = 1
    this.render()
  }
  // Glide back to the view the chart opened with.
  home() {
    this.room?.detach?.()
    if (!this.bars.length || !this.W || this.awaitingProjection) return this.reset()
    this.release()
    this.moveTo(0, this.usualCount, 1, 0)
  }
  private viewAnchor(): Inspection | undefined {
    const { restored, pinned, offset, W } = this
    if (
      restored &&
      restored.offset === offset &&
      restored.count === this.visible &&
      restored.pin === pinned
    )
      return this.inspection
    if (!pinned && !offset) return
    return {
      time: pinned?.[0] ?? this.timeAt(W / 2),
      fraction: pinned ? clamp(this.tx(pinned[0]) / W, 0, 1) : 0.5,
      value: pinned?.[1],
    }
  }
  // The time a switched chart will open at, if it isn't the latest.
  get restoringTime() {
    return this.switching ? this.inspection?.time : undefined
  }
  marketFrame(symbol: Ticker) {
    if (this.room || symbol === this.sym) return this.frame
    return this.views?.get(symbol)?.frame ?? this.frame
  }
  // One private camera per symbol, for this tab only. Reuse the interval
  // projection so a rolling or sparse history can never move a pin to a new bar.
  changeMarket(symbol: Ticker) {
    const views = (this.views ??= new Map())
    if (this.switching || (this.bars.length && this.W && !this.awaitingProjection)) {
      const { frame, count, scale, panY } = this
      const anchor = this.switching ? this.inspection : this.viewAnchor()
      views.set(this.sym, { frame, count, scale, panY, anchor })
    }
    const view = views.get(symbol)
    this.reset(view?.count)
    if (!view) return
    this.scale = view.scale
    this.panY = view.panY
    this.inspection = view.anchor
    this.switching = !!view.anchor
  }
  changeInterval() {
    // A second click before the first response/paint must keep the initial view.
    if (this.switching) return
    this.stopMotion()
    this.switching = true
    if (this.bars.length && this.W && !this.awaitingProjection) {
      this.backdrop = this.frame
      this.inspection = this.viewAnchor()
    }
    this.restored = undefined
    this.offset = 0
  }
  setData(
    s: Ticker,
    f: Frame,
    bars: Candle[],
    warmup: number[] = [],
    quote?: number,
    confirmed = 0,
    whole = false,
  ) {
    if (!bars.length && this.bars?.length) this.unpin(false)
    if (s !== this.sym || f !== this.frame) {
      const sameMarket = s === this.sym
      if (!sameMarket) {
        this.axisChars = 0
        this.leave()
        this.look = lookAt(s)
      }
      this.awaitingProjection = true
      this.enabled = null
      this.sym = s
      this.frame = f
      this.resetDrawings(sameMarket)
    }
    if (this.confirmed !== confirmed || this.whole !== whole) {
      this.confirmed = confirmed
      this.whole = whole
      this.replayed = undefined
      this.render()
    }
    const last = bars.at(-1)
    const lastPrice = price(s, last?.[4] ?? quote)
    const enabled = this.opts.enabled
    if (bars === this.bars && this.enabled === enabled && this.size === bars.length) {
      if (last ? last.every((v, i) => v === this.lastBar![i]) : lastPrice === this.lastPrice) return
      this.history.refresh()
      if (last) this.follow(this.live?.bar ?? this.lastBar!, this.live?.slide)
      this.readouts[bars.length - 1] = this.panelValues[bars.length - 1] = null
    } else {
      this.live = this.replayed = undefined
      if (last && bars === this.bars && bars.length === this.size + 1) {
        const [time, open] = last
        this.follow([time, open, open, open, open, 0], this.offset || this.motion ? 0 : 1)
      }
      this.refreshTrades(false)
      this.ticks.clear()
      this.readouts = []
      this.panelValues = []
      if (bars.length) {
        const axis = timeline(bars, frames[f])
        // Pin a real candle when history rolls, grows or fills gaps while panned.
        if (this.enabled && this.size && (this.offset > 0 || this.motion?.offset)) {
          const back = Math.round(this.offset)
          const anchor = this.axisTime.time(this.size - 1 - back)
          const shift = bars.length - 1 - axis.index(anchor) - back
          // A rollover isn't a user pan. Keep a finer inspection timestamp
          // even if new bars arrive while viewing a coarser interval.
          if (this.restored?.offset === this.offset) this.restored.offset += shift
          this.offset += shift
          if (this.glide) this.glide.offset += shift
          if (this.motion) {
            this.motion.fromOffset += shift
            if (this.motion.offset) this.motion.offset += shift
          }
        }
        this.axisTime = axis
      }
      this.bars = bars
      this.size = bars.length
      this.enabled = enabled
      this.activeStudies =
        frames[f] >= daySeconds && enabled.includes('vwap')
          ? enabled.filter((k) => k !== 'vwap')
          : enabled
      this.history = createSeries(bars, this.activeStudies, warmup)
      this.ind = this.history.values
      this.bounds = overlays.filter((k) => this.ind[k]).map((k) => this.ind[k]!)
      this.panels = panelTypes.filter((k) => this.ind[k])
      this.volume = enabled.includes('volume')
    }
    this.lastBar = last && [...last]
    this.legendKey = null
    this.lastPrice = lastPrice
    this.render()
  }
  private follow(bar: Candle, slide = 0) {
    const at = performance.now()
    this.live = reducedMotion()
      ? undefined
      : { bar: [...bar], slide, at: this.live?.at ?? at, until: at + 250 }
  }
  private stepLive(now: number) {
    const { live } = this
    const target = this.bars.at(-1)
    if (!live || !target || now >= live.until) return (this.live = undefined)
    const part = settled(now - live.at)
    for (let i = 1; i <= 4; i++) live.bar[i]! += (target[i]! - live.bar[i]!) * part
    live.slide *= 1 - part
    live.at = now
  }
  refreshTrades(render = true) {
    this.fills?.layer.remove()
    this.fills = this.legendKey = null
    if (render) this.render()
  }
  private get moving() {
    return !!(this.glide || this.motion || this.zooming || this.live)
  }
  render() {
    if (this.queued) return
    this.queued = requestAnimationFrame((now) => {
      this.queued = 0
      if (this.glide) {
        const { start, offset, velocity } = this.glide
        const elapsed = Math.max(0, now - start)
        // Time based decay feels the same on 60 and 120 Hz screens.
        this.offset = offset + (velocity * glideMs * (1 - Math.exp(-elapsed / glideMs))) / this.dx
        if (elapsed > 5 * glideMs || this.offset <= 0 || this.offset >= this.bars.length - this.visible)
          this.glide = null
      }
      this.motion?.step(now)
      this.stepZoom(now)
      this.stepLive(now)
      this.paint()
      if (this.moving) this.render()
    })
  }
  // The thinnest line: one CSS pixel, or the whole screen pixels just under it.
  get hair() {
    return Math.max(1, Math.floor(this.dpr)) / this.dpr
  }
  // The nearest edge between screen pixels. Anything drawn off one is blurred.
  // The nudge sends exact halves the same way, whatever the rounding error.
  align(v: number) {
    return Math.round(v * this.dpr + 1e-6) / this.dpr
  }
  // Where a hairline starts when centered on a point. Wicks, grid and cursor all agree.
  hairAt(v: number) {
    return this.align(v - this.hair / 2)
  }
  across(c: Context, y: number, to: number, color: string, dashes?: number[]) {
    const at = this.hairAt(y) + this.hair / 2
    line(c, 0, at, to, at, color, this.hair, dashes)
  }
  upright(c: Context, x: number, to: number, color: string, dashes?: number[]) {
    const at = this.hairAt(x) + this.hair / 2
    line(c, at, 0, at, to, color, this.hair, dashes)
  }
  // Until someone zooms, candles are a whole number of screen pixels apart, so every gap matches.
  private evenCount(width: number, small: boolean) {
    const spacing =
      this.inPage?.(this.w).spacing ??
      this.align(spacingFor(width, clamp(width / 10.3, small ? 42 : 72, 136)))
    return countFor(width, spacing)
  }
  private get usualCount() {
    return clamp(this.evenCount(this.W, this.w < 570), 12, this.most)
  }
  private layout(size: number) {
    const { c, w, h } = this
    const small = w < 570
    // Proportional digits would shift every candle as a quote changes. Reserve
    // room for wide digits and only grow until a resize or market change.
    if (this.axisChars < this.lastPrice.length) {
      this.axisChars = this.lastPrice.length
      const sample = this.lastPrice.replace(/\d/g, '0')
      this.axis =
        this.inPage?.(w).axis ?? Math.max(small ? 55 : 72, Math.ceil(c.measureText(sample).width) + 16)
    }
    const W = w - this.axis
    return {
      W,
      H: h < 155 ? h : this.align(h - 31),
      count: clamp(this.count || this.evenCount(W, small), 12, Math.min(size, this.widest(W))),
    }
  }
  private paintTimes(
    W: number,
    H: number,
    first: number,
    last: number,
    dx: number,
    x: Transform,
    time: Transform,
  ) {
    const { c, w } = this
    const interval = frames[this.frame]
    const spacing = ((w < 570 ? 56 : 94) / dx) * interval
    const times: number[] = []
    for (const [i, text] of timeLabels(first, last, interval, spacing, time)) {
      const px = this.hairAt(x(i)) + this.hair / 2
      // In a page the chart runs off the edge of the screen, and so can a label.
      if (px < (this.inPage ? -20 : 20) || px > W - 16) continue
      if (this.opts.grid) this.upright(c, px, H, grid)
      label(c, text, px, H + 16, quiet, 'center')
      times.push(px)
    }
    this.across(c, H + 0.5, w, raise)
    return times
  }
  // Candle times are known before their prices, so the time axis can already sit
  // where the chart will draw it. Price lines depend on the candles and wait for them.
  private paintPending() {
    const { W, H, count } = this.layout(Infinity)
    const step = frames[this.frame]
    const dx = spacingFor(W, count)
    const now = latestCandle(serverTime() / 1000, step)
    // Count back from the newest candle, at zero.
    let start = 1 - count
    if (this.switching && this.inspection) {
      const { time, fraction, value } = this.inspection
      const index = (time - now) / step
      const target = value === undefined ? index : Math.floor(index)
      start = Math.min(start, target + 0.5 - (fraction * W) / dx)
    }
    // All of history starts wherever the market did, so its spacing isn't known yet.
    const first = count < historySize ? Math.floor(start) : 1
    const last = Math.min(0, Math.ceil(start + W / dx) - 1)
    this.paintTimes(
      W,
      H,
      first,
      last,
      dx,
      (i) => (i - start + 0.5) * dx,
      (i) => now + i * step,
    )
  }
  // Put a switched chart where the last one was. Returns the price to pin again.
  private restoreView({ time, value, fraction }: Inspection, count: number, W: number) {
    const { bars, frame } = this
    const i = candleIndex(bars, time)
    const found = i >= 0 && time < bars[i][0] + frames[frame]
    const target = found && value !== undefined ? i : this.axisTime.index(time)
    this.offset = this.offsetAt(target, count, fraction, W)
    // A fraction of a pixel of roundoff must not detach a live view.
    if (Math.abs(this.offset) < 1e-8) this.offset = 0
    if (!found) this.events.unavailable?.(frame)
    return found && value !== undefined ? ([bars[i][0], value] satisfies Point) : undefined
  }
  // Decide where every time and price lands. Everything drawn after this reads it from the chart.
  private project(W: number, H: number, count: number, panels: number, page?: PageLayout): Pane {
    const { w, h, bars, opts } = this
    const n = bars.length
    const ph = this.align(H * (panels > 1 ? 0.15 : 0.2))
    const bottom = this.align(H - panels * ph)
    const dx = spacingFor(W, count)
    this.offset = clamp(this.offset, 0, n - count)
    const newest = this.live?.bar ?? bars[n - 1]
    const start = n - count - this.offset - (this.live?.slide ?? 0)
    const first = Math.max(0, Math.floor(start))
    const last = Math.min(n - 1, Math.ceil(start + W / dx) - 1)
    const x = (i: number) => (i - start + 0.5) * dx
    const trans = opts.log ? Math.log : (v: number) => v
    const inverse = opts.log ? Math.exp : (v: number) => v
    const volume = this.volume && h >= 155 ? bottom * 0.13 : 0
    const top = Math.min(bottom * 0.21, w < 570 ? 59 : 74)
    const priceHeight = Math.max(5, bottom - volume - top - 22)
    const reach = page?.reach ?? Math.min(priceHeight, W) / (4 * dx)
    const from = page ? Math.min(start, start + count - page.fits) : start
    const fit = autoRange(bars, this.bounds, opts.log, from, start + W / dx, reach, newest)
    const span = fit.span / this.scale
    const mid = fit.mid + span * this.panY
    const y = (p: number) => top + priceHeight * (0.5 - (trans(p) - mid) / span)
    const value = (py: number) => inverse(mid + span * (0.5 - (py - top) / priceHeight))
    const { time, index } = this.axisTime
    const timeAt = (px: number) => time(start + px / dx - 0.5)
    const tx = (t: number) => x(index(t))
    Object.assign(this, {
      x,
      y,
      W,
      H,
      tx,
      value,
      timeAt,
      dx,
      first,
      last,
      start,
      visible: count,
      priceHeight,
      fit,
      bottom,
      panelHeight: panels ? ph : 0,
    })
    this.awaitingProjection = false
    return { top, volume, mostVolume: fit.maxV, newest }
  }
  private paintEmpty() {
    this.latest.hidden = true
    this.o.clearRect(0, 0, this.w, this.h)
    this.paintDrawings()
    this.room?.redraw(true)
    this.legend.replaceChildren()
    this.legendKey = null
    this.legendStudies = null
    if (!this.backdrop && this.sym) this.paintPending()
  }
  paint() {
    const { c, w, h, bars } = this
    // Axes and indicator panels can move on base redraws.
    this.cross = null
    if (!c || !w || !h) return
    // Keep only the previous interval's base image under the labeled loading
    // scrim. No old data, overlays or drawings remain interactive.
    if (bars.length || !this.backdrop) {
      c.fillStyle = bg
      c.fillRect(0, 0, w, h)
    }
    if (!bars.length) return this.paintEmpty()
    const { W, H, count } = this.layout(bars.length)
    const anchor = this.switching ? this.inspection : undefined
    const pin = anchor && this.restoreView(anchor, count, W)
    this.backdrop = undefined
    this.switching = false
    const panels = h < 280 ? [] : this.panels
    const page = this.inPage?.(w)
    let pane = this.project(W, H, count, panels.length, page)
    const arrived = this.arrive()
    // A long way is one jump. Start there, rather than flash the newest candles first.
    if (arrived) pane = this.project(W, H, count, panels.length, page)
    if (pin) this.pinPrice(...pin)
    if (anchor) this.restored = { offset: this.offset, count, pin: this.pinned }
    const { newest } = pane
    const badges = placeBadges(this, newest)
    paintPrices(this, newest, page)
    this.timeLabels = this.paintTimes(W, H, this.first, this.last, this.dx, this.x, (i) => bars[i][0])
    paintCandles(this, pane)
    paintBadges(this, newest, badges)
    // A page has no other button to undo a stretched scale.
    const atLatest = this.offset === 0 && (!page || this.auto)
    if (this.latest.hidden !== atLatest) this.latest.hidden = atLatest
    paintPanels(this, panels)
    this.projectDrawings()
    paintDots(this)
    if (arrived) this.events.select?.()
    if (!this.fills && (this.opts.trades || this.room?.trades?.length))
      this.fills = markers(this, this.events.trades())
    this.fills?.paint()
    this.hover()
    if (this.events.paint) this.events.paint()
    this.room?.viewport?.()
    if (!this.firstPaint) {
      this.firstPaint = true
      performance.mark('first-chart')
    }
  }
  // A live tick only affects annotations when it actually moves the axes.
  private projectDrawings() {
    if (!this.ink && !this.drawings.length && !this.room) return
    const { w, h, W, bottom, value, opts, timeAt, dx, frame, sym } = this
    const { sparse } = this.axisTime
    const next = [w, h, W, bottom, value(bottom), value(0), opts.log, timeAt(0), dx, frame, sym, sparse]
    if (this.projection && next.every((v, i) => v === this.projection[i])) return
    this.projection = next
    this.paintDrawings()
    this.room?.redraw(true)
  }
  // Keep pinned inspection local. Room pointers follow the active cursor,
  // never a saved market coordinate, and exports omit the overlay entirely.
  pin([x, y]: Pixel) {
    if (!inside(this, x, y) || !this.bars.length) return
    const value = this.value(y)
    if (!Number.isFinite(value) || value <= 0) return
    const i = clamp(Math.floor(this.start + x / this.dx), this.first, this.last)
    // The next batch may have replaced bars before its paint. Use the time
    // projection the user saw rather than indexing into unpainted history.
    this.pinPrice(Math.round(this.timeAt(this.x(i))), value)
  }
  pinPrice(time: number, value: number) {
    // A pending view restoration can finish after a drawing tool was picked.
    if (this.tool !== 'cross' || this.selection) return
    this.pinned = [time, value]
    this.events.level?.(value)
  }
  unpin(redraw = true) {
    // Invalidate an unfinished hold too, even if its pointer is still captured.
    this.viewRevision = (this.viewRevision ?? 0) + 1
    if (!this.pinned) return
    this.pinned = null
    this.events.level?.()
    if (redraw) this.hover()
  }
  hover() {
    if (this.drafting !== !!this.points.length && this.events?.history) this.historyChanged()
    if (!this.bars.length || !this.o || !this.x || this.queued) return
    clearCrosshair(this)
    const i = paintCrosshair(this)
    if (this.room && (this.cursor || this.wasPointing)) {
      this.room.move()
      this.wasPointing = !!this.cursor
    }
    updateLegend(this, i, !!this.cursor || this.pinned?.[0] === this.bars[i][0])
  }
  deselect() {
    const previous = this.selection
    if (!previous) return
    this.selection = undefined
    if (previous.moving) this.updateDrawings()
    this.selected()
  }
  // Dots and the tray follow whichever line is held.
  selected() {
    if (this.o) paintDots(this)
    this.events?.select?.()
  }
  // This person's own lines, and not a room's or a shared link's. The homepage's chart only shows
  // the market, so a visit there never counts as having looked.
  private get own() {
    return !this.room && !this.shared && !this.inPage
  }
  // Where panel names start.
  get panelLeft() {
    return this.rail + 16
  }
  // Remember when this look ended. Whatever never came on screen is still unread.
  private leave() {
    if (this.look && this.own) leaveMarket(this.look)
  }
  // Open a market at its newest candles, whatever was last looked at there.
  forgetPosition(symbol: Ticker) {
    const view = this.views?.get(symbol)
    if (view) this.views!.set(symbol, { frame: view.frame, count: view.count, scale: 1, panY: 0 })
  }
  // Whether a market's chart would show this person's own drawings.
  showsLines(symbol: Ticker) {
    return !this.hidden && !this.room && !(this.shared && symbol === this.sym)
  }
  private get scene(): Scene {
    const { bars, axisTime: axis, confirmed, whole, opts } = this
    return { bars, axis, step: frames[this.frame], log: opts.log, confirmed, whole }
  }
  get lineVisits() {
    const { log } = this.opts
    if (this.replayed && this.replayedLog === log) return this.replayed
    this.replayed = new Map()
    this.replayedLog = log
    if (!this.own || !this.bars.length) return this.replayed
    const { scene } = this
    for (const drawing of this.drawings ?? []) {
      const list = visits(drawing, scene)
      if (list) this.replayed.set(drawing, list)
    }
    if (this.confirmed) void this.seek(scene)
    return this.replayed
  }
  // Read back to where the oldest sloped line starts, or it could not be placed exactly.
  private async seek(scene: Scene) {
    const time = earliest(this.drawings ?? [], scene)
    if (time === undefined || this.seeking) return
    this.seeking = true
    await this.events.reach?.(time)
    this.seeking = false
  }
  // What the tray is about: the event someone chose, or the newest one at the selected drawing.
  get chosenVisit() {
    const { selection } = this
    if (!selection) return
    const { line: drawing, reading } = selection
    return (reading && this.recall(drawing, reading)) ?? this.lineVisits.get(drawing)?.at(-1)
  }
  // Find an event again among the candles held now. If one that closed since has moved the visit
  // on, replay only what was known when it was chosen.
  private recall(drawing: Drawing, { visit: { edge, time }, confirmed }: Reading) {
    const same = (v: Visit) => v.edge === edge && v.time === time
    return (
      this.lineVisits.get(drawing)?.find(same) ??
      visits(drawing, { ...this.scene, confirmed })?.find(same)
    )
  }
  // Read this once its candles are here. Any gesture before then calls it off.
  reveal(activity: Activity) {
    this.setTool('cross')
    this.arriving = activity
    this.render()
  }
  private arrive() {
    const { arriving, scene, confirmed } = this
    if (!arriving) return false
    const { time } = arriving.visit
    const drawing = this.drawings.find(({ key }) => key === arriving.line.key)
    const visit = drawing && this.recall(drawing, arriving)
    // Wait only while more candles could still show it.
    const newest = scene.bars[lastSettled(scene.bars, scene.step, confirmed)]
    if (!visit && drawing && !(newest?.[0] >= time && earliest([drawing], scene) === undefined))
      return false
    this.arriving = undefined
    if (!visit) return false
    this.selection = { line: drawing!, anchor: null, moving: false, reading: arriving }
    if (awayFrom(this, this.x(visit.index), this.y(visit.level))) this.showVisit()
    return true
  }
  // Bring the visit being read into view, and keep reading it.
  showVisit() {
    const visit = this.chosenVisit
    if (!visit) return
    this.events.custom()
    const y = this.y(visit.level)
    const offset = clamp(this.offsetAt(visit.index, this.visible), 0, this.bars.length - this.visible)
    // Prices fit themselves to the candles in view, so a stretched scale may not show it elsewhere.
    const fits = offset === this.offset && y >= 0 && y < this.bottom
    this.moveTo(offset, this.visible, fits ? this.scale : 1, fits ? this.panY : 0)
  }
  // Commit once, against the stroke that was grabbed, never a replacement
  // that happened to inherit the same array position while the pointer was down.
  finishEdit(point: Point) {
    const selected = this.selection
    if (!selected?.anchor) return
    const { line: original, anchor, moving } = selected
    const index = this.drawings.findIndex((item) => sameStroke(item, original))
    if (index < 0 || this.hidden || (this.room && !this.room.allowed)) return this.deselect()
    const next = moving ? moveAnchor(original, anchor, point) : original
    selected.moving = false
    if (next !== original) {
      if (this.room) {
        this.selection = undefined
        this.room.edit('replace', next)
        const updated = this.drawings.find((l) => l.uid === original.uid)
        if (!updated) return this.updateDrawings()
        selected.line = updated
        this.selection = selected
      } else {
        selected.line = dated(next)
        this.storeDrawings(this.drawings.with(index, selected.line))
      }
    }
    if (moving && next === original) this.updateDrawings()
  }
  // Allocate only on the first drawing. Pending strokes and their server
  // acknowledgements share a uid, so confirming a stroke costs no canvas work.
  updateDrawings() {
    this.replayed = undefined
    const selected = this.selection
    if (
      selected &&
      (!this.drawings.some((item) => sameStroke(item, selected.line)) ||
        this.hidden ||
        (this.room && !this.room.allowed))
    ) {
      this.selection = undefined
      this.hover()
      this.selected()
    }
    this.historyChanged()
    const { levels = [] } = this
    const next = this.drawnLevels()
    if (next.length !== levels.length || next.some((at, i) => at !== levels[i])) this.render()
    if (this.inkFrame) return
    this.inkFrame = requestAnimationFrame(() => {
      this.inkFrame = 0
      this.paintDrawings()
      if (this.o) paintDots(this)
    })
  }
  // Every horizontal line keeps its price on the axis. One being dragged shows it at the cursor instead.
  drawnLevels() {
    if (this.hidden || !this.drawings?.length) return []
    const held = this.selection?.moving ? this.selection.line : undefined
    const levels = this.drawings
      .filter((d) => d.kind === 'horizontal' && !(held && sameStroke(d, held)))
      .map((d) => d.points[0][1])
    return [...new Set(levels)].sort((a, b) => b - a)
  }
  paintDrawings() {
    if (this.inkFrame) {
      cancelAnimationFrame(this.inkFrame)
      this.inkFrame = 0
    }
    const { drawings, w, h, W, bottom, projection } = this
    if (!this.bars.length || !drawings?.length || !this.tx) {
      this.ink?.canvas.remove()
      this.ink = this.painted = null
      return
    }
    if (this.ink && this.ink.canvas.hidden !== !!this.hidden) this.ink.canvas.hidden = !!this.hidden
    if (this.hidden) return
    if (
      !this.ink ||
      this.ink.canvas.width !== this.c.canvas.width ||
      this.ink.canvas.height !== this.c.canvas.height
    ) {
      const el = this.ink?.canvas || document.createElement('canvas')
      if (!this.ink) this.o.canvas.before(el)
      this.ink = canvas(el, w, h, this.dpr)
      this.painted = null
    }
    const c = this.ink
    const old = this.painted
    const omit = this.selection?.moving ? this.selection.line : undefined
    const append =
      old &&
      old.omit === omit &&
      old.projection === projection &&
      old.lines.length <= drawings.length &&
      old.lines.every((l, i) => sameStroke(l, drawings[i]))
    const first = append ? old.lines.length : 0
    if (first === drawings.length) return
    if (!append && old) c.clearRect(0, 0, w, h)
    c.save()
    c.beginPath()
    c.rect(0, 0, W, bottom)
    c.clip()
    for (let i = first; i < drawings.length; i++)
      if (!omit || !sameStroke(drawings[i], omit)) this.draw(c, drawings[i])
    c.restore()
    this.painted = { projection, lines: drawings, omit }
  }
  draw(c: Context, drawing: Drawing) {
    const { kind, points } = drawing
    if (!points.length) return
    if (kind === 'brush' && points === this.points) {
      c.strokeStyle = ink
      c.lineWidth = 1.5
      return c.stroke(brushPreview(this))
    }
    if (c !== this.ink || !this.strokeOutside(drawing)) paintStroke(c, drawing, this)
  }
  // Label bounds count too, since a label can still show once both endpoints have left the pane.
  private strokeOutside({ kind, points }: Drawing) {
    if (kind === 'text') return false
    if (kind === 'brush') return brushOutside(this, points)
    const y = this.y(points[0][1])
    if (kind === 'horizontal') return y < -2 || y > this.bottom + 2
    const x = this.tx(points[0][0])
    const a = this.tx(points.at(-1)![0])
    const b = this.y(points.at(-1)![1])
    if (!outside(this, x, y, a, b)) return false
    if (kind === 'fib') {
      // A five-character level label starts 4px right and 8px above the left endpoint.
      const left = Math.min(x, a)
      return outside(this, left, Math.min(y, b) - 24, left + 64, Math.max(y, b) + 8)
    }
    // A measurement's label sticks to the right edge.
    return kind !== 'ruler' || b < 0 || b > this.bottom + 28
  }
  setRoom(room: ChartRoom | null) {
    this.leave()
    this.stopMotion()
    this.room = room
    this.switching = false
    this.inspection = this.restored = undefined
    this.resetDrawings()
  }
  // Show a shared chart's drawings, or go back to this person's own.
  share(lines?: Drawing[]) {
    if (!lines && !this.shared) return
    this.leave()
    this.shared = lines?.map(keyed)
    this.resetDrawings()
    this.updateDrawings()
  }
  // Open on these times and prices at the next paint.
  open(view: SharedView) {
    const { size, axisTime } = this
    const start = axisTime.index(view.from)
    const end = axisTime.index(viewEnd(view, this.bars[size - 1][0]))
    const count = clamp(end - start + 1, 12, size)
    const offset = clamp(size - count - start, 0, size - count)
    this.stopMotion()
    this.count = count
    // Links round to the second. That must not leave a live chart just short of the newest candle.
    this.offset = offset < 0.05 ? 0 : offset
    this.scale = clampScale(view.scale)
    this.panY = view.panY
    this.render()
  }
  private resetDrawings(sameMarket = false) {
    this.unpin(false)
    this.deselect()
    // Private strokes and undo history use timestamps and prices, independent of interval.
    if (!sameMarket || this.room || this.drawingsStale) {
      this.past = []
      this.future = []
      this.drawings = this.room ? [] : (this.shared ?? savedLines(this.sym))
      this.replayed = undefined
      this.drawingsStale = false
    }
    this.cursor = this.snapped = this.preview = null
    this.points = []
    this.historyChanged()
  }
  private historyChanged() {
    this.drafting = !!this.points.length
    this.events?.history?.(this.canUndo, this.canRedo)
  }
  get canUndo() {
    if (this.points.length) return true
    const room = this.room
    if (!room) return !!(this.drawings?.length || this.past?.length)
    if (!room.allowed) return false
    return 'me' in room && this.drawings.some((stroke) => 'id' in stroke && stroke.id === room.me)
  }
  get canRedo() {
    return !this.room && !this.points.length && !this.selection?.moving && !!this.future?.length
  }
  setTool(k: Tool) {
    this.unpin(false)
    this.deselect()
    this.stopMotion()
    const changed = this.tool !== k
    this.tool = k
    this.points = []
    this.preview = null
    if (changed) this.events.tool(k)
    this.hover()
    // Catch up with a host who moved while this hand was busy.
    this.room?.viewport?.()
  }
  add(obj: Drawing) {
    if (this.room) this.room.edit('add', obj)
    else this.storeDrawings([...this.drawings, dated(keyed(obj))])
    this.setTool('cross')
    const added = this.drawings.at(-1)
    if (obj.kind === 'horizontal' && added?.points === obj.points) {
      this.selection = {
        line: added,
        anchor: { index: this.drawings.length - 1, x: 0, y: 0 },
        moving: false,
      }
      this.hover()
      this.selected()
    }
  }
  remove(all = false) {
    if (this.selection?.moving && !all) return this.setTool('cross')
    if (this.points.length) {
      this.setTool('cross')
      if (!all) return
    }
    if (all ? !this.drawings.length : !this.canUndo) return
    if (this.room) return this.room.edit(all ? 'clear' : 'undo')
    if (all) this.storeDrawings([])
    else {
      // Drawings loaded from disk predate this session's edit history.
      this.storeDrawings(this.past.pop() ?? this.drawings.slice(0, -1), 'undo')
    }
  }
  redo() {
    if (this.canRedo) this.storeDrawings(this.future.pop()!, 'redo')
  }
  private storeDrawings(lines: Drawing[], action: 'edit' | 'undo' | 'redo' = 'edit') {
    // Completed drawings are immutable. Keep bounded lists of references, never copy point arrays.
    if (action === 'edit') this.future.length = 0
    const stack = action === 'undo' ? this.future : this.past
    if (stack.length === 64) stack.shift()
    const before = this.drawings
    stack.push(before)
    this.drawings = lines
    if (this.shared) this.shared = lines
    else saveLater('lines' + this.sym, lines)
    this.updateDrawings()
    for (const { kind, key, points } of lines) {
      const old = kind === 'horizontal' && key && before.find((l) => l.key === key)
      if (!old) continue
      const [from, to] = [old.points[0][1], points[0][1]]
      if (from !== to) this.events?.moved?.(key, from, to)
    }
  }
  stopMotion() {
    this.glide = null
    this.motion = this.zooming = this.arriving = undefined
  }
  // Every candle needs a screen pixel of its own, or the last one drawn hides its neighbors.
  private widest(width: number) {
    return Math.min(maxVisible, Math.floor((width * this.dpr) / 1.05))
  }
  // The most candles that can be on screen at once.
  get most() {
    return Math.min(this.bars.length, this.widest(this.W))
  }
  offsetAt(index: number, count: number, fraction = 0.5, width = this.W) {
    return this.bars.length - count - index + (fraction * width) / spacingFor(width, count) - 0.5
  }
  centerOnNextPaint(time: number, value: number) {
    this.switching = true
    this.inspection = { time, fraction: 0.5, value }
    this.render()
  }
  zoom(factor: number, anchor?: number, target = anchor) {
    if (!this.bars.length || !this.W) return
    this.room?.detach?.()
    this.stopMotion()
    this.events.custom()
    if (this.applyZoom(factor, anchor, target)) this.render()
  }
  // One notch of a mouse wheel or one key press is a big step. Spread it over a few frames,
  // and add the next step to whatever is left of this one.
  glideZoom(factor: number, anchor?: number) {
    if (reducedMotion()) return this.zoom(factor, anchor)
    if (!this.bars.length || !this.W) return
    this.events.custom()
    this.easeZoom(Math.log(factor), 0, anchor)
  }
  stretch(factor: number) {
    this.stopMotion()
    const scale = clampScale(this.scale * factor)
    if (scale === this.scale) return
    this.scale = scale
    this.render()
  }
  glideStretch(factor: number) {
    if (reducedMotion()) return this.stretch(factor)
    this.easeZoom(0, Math.log(factor), this.zooming?.anchor)
  }
  private easeZoom(more: number, taller: number, anchor?: number) {
    const { left = 0, tall = 0, at = performance.now() } = this.zooming ?? {}
    this.room?.detach?.()
    this.stopMotion()
    this.zooming = { left: left + more, tall: tall + taller, anchor, at }
    this.render()
  }
  private stepZoom(now: number) {
    const { zooming } = this
    if (!zooming) return
    const share = settled(now - zooming.at)
    const next = (left: number) => (Math.abs(left) < 0.002 ? left : left * share)
    const part = next(zooming.left)
    const taller = next(zooming.tall)
    const moved = this.applyZoom(Math.exp(part), zooming.anchor)
    this.scale = clampScale(this.scale * Math.exp(taller))
    zooming.left = part && !moved ? 0 : zooming.left - part
    zooming.tall -= taller
    zooming.at = now
    if (!zooming.left && !zooming.tall) this.zooming = undefined
  }
  private applyZoom(factor: number, anchor?: number, target = anchor) {
    const old = Math.min(this.count ?? this.visible, this.most)
    const offset = this.offset
    this.count = clamp(old * factor, 12, this.most)
    if (anchor !== undefined) {
      const shift = target! / spacingFor(this.W, this.count) - anchor / spacingFor(this.W, old)
      this.offset = clamp(offset + (old - this.count) + shift, 0, this.bars.length - this.count)
    } else this.offset = Math.min(this.offset, this.bars.length - this.count)
    // At a zoom limit, a pinch can still pan by moving its midpoint.
    return this.count !== old || this.offset !== offset
  }
}
