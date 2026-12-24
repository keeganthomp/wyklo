import { eachAnchor, fibLevels, inside, moveAnchor, type Anchor } from './anchors.ts'
import type { ChartOptions } from './options.ts'
import { assets, type Ticker } from '../market/assets.ts'
import {
  type Candle,
  type Frame,
  candleIndex,
  daySeconds,
  historySize,
  latestCandle,
  timeline,
  frames,
} from '../market/timeline.ts'
import { palette } from '../shared/palette.ts'
import { autoRange } from './autoscale.ts'
import {
  brushOutside,
  brushPreview,
  outside,
  sameStroke,
  type Drawing,
  type Tool,
  type Point,
} from './drawings.ts'
import type { ChartRoom, Trade } from '../rooms/protocol.ts'
import { type Study, type Series, type SeriesKey, createSeries, studies } from './indicators.ts'
import { bindControls, candleWidth, snapTarget } from './controls.ts'
import { markers } from './markers.ts'
import { read, saveLater, storageKey } from '../shared/storage.ts'
import { clamp, number, compact, money, price, percent } from '../shared/format.ts'
import { $, rows } from '../ui/dom.ts'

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
const { bg, raise, ink, gray, quiet, up, down } = palette
const grid = palette.soft
const dash = [2, 4]
const overlays: SeriesKey[] = ['fast', 'slow', 'upper', 'lower', 'sma', 'vwap']
const dates = new Map<number, string>()
const spacingFor = (width: number, count: number) => width / (count + Math.max(3, count * 0.047))
// A day of minutes. Past this, candles are thinner than a pixel and only cost time to draw.
const maxVisible = 1440
const direction = (b: Candle) => (b[4] >= b[1] ? up : down)
const round = (x: number) => Math.round(x) + 0.5
function handle(c: Context, x: number, y: number, snapped: boolean) {
  c.beginPath()
  c.arc(x, y, snapped ? 4.5 : 3, 0, Math.PI * 2)
  c.fillStyle = bg
  c.fill()
  c.strokeStyle = ink
  c.lineWidth = snapped ? 1.5 : 1.25
  c.stroke()
}
function line(
  c: Context,
  x: number,
  y: number,
  a: number,
  b: number,
  color: string,
  width = 1,
  dashes: number[] = [],
) {
  c.beginPath()
  c.strokeStyle = color
  c.lineWidth = width
  if (dashes.length) c.setLineDash(dashes)
  c.moveTo(x, y)
  c.lineTo(a, b)
  c.stroke()
  if (dashes.length) c.setLineDash([])
}
function label(
  c: Context,
  text: string | number,
  x: number,
  y: number,
  color = quiet,
  align: CanvasTextAlign = 'left',
) {
  c.fillStyle = color
  c.textAlign = align
  c.fillText(String(text), x, y)
}
function block(
  c: Context,
  text: string,
  x: number,
  y: number,
  color: string,
  tone = bg,
  w = c.measureText(text).width + 14,
) {
  c.fillStyle = color
  c.beginPath()
  c.roundRect(x, y - 11, w, 22, 4)
  c.fill()
  label(c, text, x + w / 2, y + 0.5, tone, 'center')
}
// Only mask the axis on the overlay. The base (including exported images) always
// keeps its original prices, and neither price line moves when the two cross.
function clearLabelSpace(o: Context, left: number, width: number, y: number, labels: number[]) {
  for (let i = 0; i < labels.length; i++) {
    const half = i === 0 ? 12 : 8 // current price badge, then plain tick labels
    const gap = Math.abs(y - labels[i]) - half - 12
    if (gap < 8) {
      o.fillStyle = bg
      o.globalAlpha = 1 - Math.max(0, gap) / 8
      o.fillRect(left - 1, labels[i] - half, width + 1, half * 2)
      o.globalAlpha = 1
    }
  }
}
const year = (t: number) => new Date(t * 1000).getUTCFullYear()
function date(t: number, full = false, daily = false) {
  const key = t * 4 + (full ? 2 : daily ? 1 : 0)
  if (dates.has(key)) return dates.get(key)!
  const d = new Date(t * 1000)
  const hm = d.toISOString().slice(11, 16)
  const day =
    d.getUTCDate() +
    ' ' +
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]
  // Candles go back years, so name any year but this one.
  const past = year(t) === year(Date.now() / 1000) ? '' : ' ’' + String(year(t)).slice(2)
  const formatted = full ? day + past + '  ' + hm : daily || hm === '00:00' ? day : hm
  if (dates.size >= 1024) dates.clear()
  dates.set(key, formatted)
  return formatted
}
function stepFor(n: number) {
  const m = 10 ** Math.floor(Math.log10(n))
  return [1, 2, 2.5, 5, 10].find((k) => k * m >= n)! * m
}
function canvas(el: HTMLCanvasElement, w: number, h: number) {
  const dpr = devicePixelRatio || 1
  el.width = Math.round(w * dpr)
  el.height = Math.round(h * dpr)
  const c = el.getContext('2d', { alpha: el.id !== 'base' })!
  c.scale(dpr, dpr)
  c.font = (w < 550 ? '11' : '12') + 'px Inter, sans-serif'
  c.textBaseline = 'middle'
  return c
}
export type Pixel = [x: number, y: number]
type Transform = (v: number) => number
type Panel = 'rsi' | 'macd'
const panelTypes: Panel[] = ['rsi', 'macd']
const legendOrder: Study[] = ['fast', 'slow', 'sma', 'vwap', 'bands', 'volume']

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
}
export class Chart {
  readonly opts: ChartOptions
  readonly events: ChartEvents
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
  declare selection?: { line: Drawing; anchor: Anchor | null; moving: boolean }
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
  private axisLabels?: number[]
  private timeLabels?: number[]
  private axisChars = 0
  declare legendKey: number | null
  declare tradeInfo?: HTMLElement
  declare cursor?: Pixel | null
  pinned: Point | null = null
  declare motion?: {
    count: number
    offset: number
    fromOffset: number
    step(now: number): void
  }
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
  declare panelHeight: number
  panelLeft = 16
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
  constructor(options: ChartOptions, events: ChartEvents) {
    this.opts = options
    this.events = events
    new ResizeObserver(() => this.resize()).observe(this.el)
    document.fonts.ready.then(() => {
      this.axisChars = 0
      this.render()
    })
    // Reload another tab's edits on the next switch, never midway through a gesture.
    document.defaultView?.addEventListener('storage', ({ key }) => {
      if (key === null || key === storageKey('lines' + this.sym)) this.drawingsStale = true
    })
    bindControls(this)
  }
  resize() {
    const w = this.el.clientWidth
    const h = this.el.clientHeight
    if (!w || !h || (this.w === w && this.h === h)) return
    this.axisChars = 0
    this.w = w
    this.h = h
    this.backdrop = undefined
    this.c = canvas($('base'), w, h)
    this.o = canvas($('overlay'), w, h)
    // ResizeObserver runs after animation callbacks. Don't present a blank backing store.
    if (this.queued) cancelAnimationFrame(this.queued)
    this.queued = 0
    this.paint()
    if (this.glide || this.motion) this.render()
  }
  goLatest() {
    this.room?.detach?.()
    this.inspection = undefined
    this.unpin(false)
    this.stopMotion()
    this.offset = 0
    this.render()
  }
  reset(count?: number) {
    this.switching = false
    this.backdrop = this.inspection = this.restored = undefined
    this.unpin(false)
    this.stopMotion()
    this.deselect()
    this.count = count
    this.offset = this.panY = 0
    this.scale = 1
    this.cursor = this.snapped = this.preview = null
    this.points = []
    this.render()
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
  setData(s: Ticker, f: Frame, bars: Candle[], warmup: number[] = [], quote?: number) {
    if (!bars.length && this.bars?.length) this.unpin(false)
    if (s !== this.sym || f !== this.frame) {
      const sameMarket = s === this.sym
      if (!sameMarket) this.axisChars = 0
      this.awaitingProjection = true
      this.enabled = null
      this.sym = s
      this.frame = f
      this.resetDrawings(sameMarket)
    }
    const last = bars.at(-1)
    const lastPrice = price(s, last?.[4] ?? quote)
    const enabled = this.opts.enabled
    if (bars === this.bars && this.enabled === enabled && this.size === bars.length) {
      if (last ? last.every((v, i) => v === this.lastBar![i]) : lastPrice === this.lastPrice) return
      this.history.refresh()
      this.readouts[bars.length - 1] = this.panelValues[bars.length - 1] = null
    } else {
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
  refreshTrades(render = true) {
    this.fills?.layer.remove()
    this.fills = this.legendKey = null
    if (render) this.render()
  }
  render() {
    if (this.queued) return
    this.queued = requestAnimationFrame((now) => {
      this.queued = 0
      if (this.glide) {
        const { start, offset, velocity } = this.glide
        const elapsed = Math.max(0, now - start)
        // Time based decay feels the same on 60 and 120 Hz screens.
        this.offset = offset + (velocity * 100 * (1 - Math.exp(-elapsed / 100))) / this.dx
        if (elapsed > 360 || this.offset <= 0 || this.offset >= this.bars.length - this.visible)
          this.glide = null
      }
      this.motion?.step(now)
      this.paint()
      if (this.glide || this.motion) this.render()
    })
  }
  private layout(size: number) {
    const { c, w, h } = this
    const small = w < 570
    // Proportional digits would shift every candle as a quote changes. Reserve
    // room for wide digits and only grow until a resize or market change.
    if (this.axisChars < this.lastPrice.length) {
      this.axisChars = this.lastPrice.length
      const sample = this.lastPrice.replace(/\d/g, '0')
      this.axis = Math.max(small ? 55 : 72, Math.ceil(c.measureText(sample).width) + 16)
    }
    const W = w - this.axis
    return {
      W,
      H: h < 155 ? h : h - 31,
      count: clamp(
        this.count || Math.round(clamp(W / 10.3, small ? 42 : 72, 136)),
        12,
        Math.min(size, maxVisible),
      ),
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
    const spacing =
      [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128].find((v) => v * dx > (w < 570 ? 63 : 94)) ||
      160
    const interval = frames[this.frame]
    const times: number[] = []
    for (let i = first; i <= last; i++) {
      const t = time(i)
      const px = round(x(i))
      if (Math.floor(t / interval) % spacing || px < 20 || px > W - 16) continue
      if (this.opts.grid) line(c, px, 0, px, H, grid)
      const daily = interval >= daySeconds
      const newYear = daily && year(t) !== year(t - spacing * interval)
      label(c, newYear ? year(t) : date(t, false, daily), px, H + 16, quiet, 'center')
      times.push(px)
    }
    line(c, 0, H + 0.5, w, H + 0.5, raise)
    return times
  }
  // Candle times are known before their prices, so the time axis can already sit
  // where the chart will draw it. Price lines depend on the candles and wait for them.
  private paintPending() {
    const { W, H, count } = this.layout(Infinity)
    const step = frames[this.frame]
    const dx = spacingFor(W, count)
    const now = latestCandle(Date.now() / 1000, step)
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
  paint() {
    const { c, w, h, bars, opts, ind, sym, frame } = this
    // Axes and indicator panels can move on base redraws.
    this.cross = null
    if (!c || !w || !h) return
    // Keep only the previous interval's base image under the labeled loading
    // scrim. No old data, overlays or drawings remain interactive.
    if (bars.length || !this.backdrop) {
      c.fillStyle = bg
      c.fillRect(0, 0, w, h)
    }
    if (!bars.length) {
      this.latest.hidden = true
      this.o.clearRect(0, 0, w, h)
      this.paintDrawings()
      this.room?.redraw(true)
      this.legend.replaceChildren()
      this.legendKey = null
      this.legendStudies = null
      if (!this.backdrop && this.sym) this.paintPending()
      return
    }
    const n = bars.length
    const small = w < 570
    const { W, H, count } = this.layout(n)
    const axis = this.axis
    const panels = h < 280 ? [] : this.panels
    const ph = Math.floor(H * (panels.length > 1 ? 0.15 : 0.2))
    const bottom = H - panels.length * ph
    const dx = spacingFor(W, count)
    const anchor = this.switching && this.inspection
    let restorePin: Point | undefined
    if (anchor) {
      const i = candleIndex(bars, anchor.time)
      const found = i >= 0 && anchor.time < bars[i][0] + frames[frame]
      const target = found && anchor.value !== undefined ? i : this.axisTime.index(anchor.time)
      this.offset = this.offsetAt(target, count, anchor.fraction, W)
      // A fraction of a pixel of roundoff must not detach a live view.
      if (Math.abs(this.offset) < 1e-8) this.offset = 0
      if (found && anchor.value !== undefined) restorePin = [bars[i][0], anchor.value]
      if (!found) this.events.unavailable?.(frame)
    }
    this.backdrop = undefined
    this.switching = false
    this.offset = clamp(this.offset, 0, n - count)
    const start = n - count - this.offset
    const first = Math.max(0, Math.floor(start))
    const last = Math.min(n - 1, Math.ceil(start + W / dx) - 1)
    const x = (i: number) => (i - start + 0.5) * dx
    const trans = opts.log ? Math.log : (v: number) => v
    const inverse = opts.log ? Math.exp : (v: number) => v
    const vol = this.volume && h >= 155 ? bottom * 0.13 : 0
    const top = Math.min(bottom * 0.21, small ? 59 : 74)
    const bh = Math.max(5, bottom - vol - top - 22)
    const reach = Math.min(bh, W) / (4 * dx)
    const fit = autoRange(bars, this.bounds, opts.log, start, start + W / dx, reach)
    const span = fit.span / this.scale
    const mid = fit.mid + span * this.panY
    const maxV = fit.maxV
    const y = (p: number) => top + bh * (0.5 - (trans(p) - mid) / span)
    const value = (py: number) => inverse(mid + span * (0.5 - (py - top) / bh))
    const { time, index, sparse } = this.axisTime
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
      priceHeight: bh,
      bottom,
    })
    this.awaitingProjection = false
    if (restorePin) this.pinPrice(...restorePin)
    if (anchor) this.restored = { offset: this.offset, count, pin: this.pinned }
    const currentY = y(bars[n - 1][4])
    const badge = currentY > 0 && currentY < bottom ? clamp(currentY, 12, bottom - 12) : undefined
    const labels = (this.axisLabels ??= [])
    labels.length = 1
    labels[0] = badge ?? NaN
    const low = value(bottom)
    const high = value(0)
    const step = stepFor((high - low) / Math.max(2, bottom / (small ? 60 : 68)))
    if (Number.isFinite(step) && step > 0) {
      for (let p = Math.ceil(low / step) * step, j = 0; p <= high && j++ < 60; p += step) {
        const py = round(y(p))
        // Zooming out can put empty space below zero. A price never goes there.
        if (p <= 0 || py < 10 || py > bottom - 8) continue
        if (opts.grid) line(c, 0, py, W, py, grid)
        if (badge === undefined || Math.abs(py - badge) > 20) {
          labels.push(py)
          if (this.ticks.size > 128) this.ticks.clear()
          if (!this.ticks.has(p)) this.ticks.set(p, price(sym, p))
          label(c, this.ticks.get(p)!, w - 9, py, quiet, 'right')
        }
      }
    }
    this.timeLabels = this.paintTimes(W, H, first, last, dx, x, (i) => bars[i][0])
    c.save()
    c.beginPath()
    c.rect(0, 0, W, bottom)
    c.clip()
    const bw = candleWidth(dx)
    if (vol) {
      for (const color of [up, down]) {
        c.fillStyle = color + '47'
        for (let i = first; i <= last; i++) {
          const b = bars[i]
          if (!b[5] || direction(b) !== color) continue
          const v = Math.max(1, (vol * b[5]) / maxV)
          c.fillRect(Math.round(x(i) - bw / 2), bottom - v, bw, v)
        }
      }
    }
    // Stream visible points directly into the canvas instead of allocating a path array per series.
    function series(data: Float64Array, color: string, width = 1.3, convert = y) {
      c.beginPath()
      for (let i = first; i <= last; i++) {
        if (!Number.isFinite(data[i])) continue
        const py = convert(data[i])
        if (
          data === ind.vwap &&
          i > first &&
          (Math.floor(bars[i][0] / daySeconds) !== Math.floor(bars[i - 1][0] / daySeconds) ||
            !Number.isFinite(data[i - 1]))
        )
          c.moveTo(x(i), py)
        else c.lineTo(x(i), py)
      }
      c.strokeStyle = color
      c.lineWidth = width
      c.stroke()
    }
    if (ind.bands) {
      series(ind.upper!, gray + '99', 1)
      series(ind.lower!, gray + '99', 1, opts.log ? (v) => (v > 0 ? y(v) : bottom + 1) : y)
      for (let i = last; i >= first; i--) {
        if (Number.isFinite(ind.upper![i])) c.lineTo(x(i), y(ind.upper![i]))
      }
      c.fillStyle = ink + '0a'
      c.fill()
    }
    if (opts.type === 'candles') {
      // Draw the wicks and bodies as two batches with no per-candle style changes.
      for (const color of [up, down]) {
        c.beginPath()
        for (let i = first; i <= last; i++) {
          const b = bars[i]
          if (direction(b) !== color) continue
          const px = Math.round(x(i) - bw / 2)
          const py = Math.round(y(b[1]))
          const cy = Math.round(y(b[4]))
          const wick = Math.floor(y(b[2]))
          c.rect(Math.floor(x(i)), wick, 1, Math.max(1, Math.ceil(y(b[3])) - wick))
          c.rect(px, Math.min(py, cy), bw, Math.max(1, Math.abs(cy - py)))
        }
        c.fillStyle = color
        c.fill()
      }
    } else {
      c.beginPath()
      for (let i = first; i <= last; i++) c.lineTo(x(i), y(bars[i][4]))
      c.strokeStyle = ink
      c.lineWidth = 1.5
      c.stroke()
      if (opts.type === 'area') {
        c.lineTo(x(last), bottom)
        c.lineTo(x(first), bottom)
        const g = c.createLinearGradient(0, top, 0, bottom)
        g.addColorStop(0, ink + '26')
        g.addColorStop(1, ink + '00')
        c.fillStyle = g
        c.fill()
      }
    }
    for (const k of ['bands', 'sma', 'slow', 'fast', 'vwap'] as const)
      if (ind[k]) series(ind[k], studies[k][1], k === 'bands' ? 1 : 1.3)
    c.restore()
    const b = bars.at(-1)!
    const py = currentY
    const col = direction(b)
    if (badge !== undefined) {
      line(c, 0, round(py), W, round(py), col + 'b0', 1, dash)
      c.save()
      c.font = '500 ' + (small ? 11 : 12) + 'px Inter, sans-serif'
      block(c, this.lastPrice, W, badge, col, bg, axis - 2)
      c.restore()
    }
    const atLatest = this.offset === 0
    if (this.latest.hidden !== atLatest) this.latest.hidden = atLatest
    this.panelHeight = panels.length ? ph : 0
    panels.forEach((k, j) => {
      const base = bottom + j * ph
      const isRsi = k === 'rsi'
      const data = ind[k]!
      const color = studies[k][1]
      let peak = 1e-12
      if (!isRsi)
        for (let i = first; i <= last; i++)
          // A new market has no averages for its first candles.
          peak = Math.max(
            peak,
            Math.abs(data[i]) || 0,
            Math.abs(ind.signal![i]) || 0,
            Math.abs(data[i] - ind.signal![i]) || 0,
          )
      const pos = (v: number) => base + ph * (isRsi ? 1 - v / 100 : 0.5 - (0.39 * v) / peak)
      line(c, 0, base + 0.5, w, base + 0.5, raise)
      if (isRsi) {
        c.fillStyle = ink + '0a'
        c.fillRect(0, pos(70), W, ph * 0.4)
        for (const level of [30, 70]) {
          line(c, 0, pos(level), W, pos(level), raise, 1, dash)
          label(c, level, w - 9, pos(level), quiet, 'right')
        }
      } else {
        line(c, 0, pos(0), W, pos(0), grid)
        for (let i = first; i <= last; i++) {
          const d = data[i] - ind.signal![i]
          if (!Number.isFinite(d)) continue
          c.fillStyle = (d > 0 ? up : down) + '83'
          c.fillRect(x(i) - bw / 2, pos(0), bw, pos(d) - pos(0))
        }
        series(ind.signal!, quiet, 1.5, pos)
      }
      series(data, color, 1.5, pos)
      label(c, this.panelLabels(last)[j], this.panelLeft, base + 15, color)
    })
    // A live tick only affects annotations when it actually moves the axes.
    if (this.ink || this.drawings.length || this.room) {
      const next = [w, h, W, bottom, low, high, opts.log, timeAt(0), dx, frame, sym, sparse]
      if (!this.projection || next.some((v, i) => v !== this.projection[i])) {
        this.projection = next
        this.paintDrawings()
        this.room?.redraw(true)
      }
    }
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
  panelLabels(i: number) {
    return (this.panelValues[i] ??= this.panels.map((k) => {
      const v = this.ind[k]![i]
      return studies[k][0] + '   ' + (k === 'rsi' ? number(v) : money(v, assets[this.sym].digits + 2))
    }))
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
    const { o, w, h, W, bars, sym, ind, points } = this
    const H = this.H
    // Clear the previous cross and label strips. Tool previews may span the entire surface.
    if (this.cross) {
      const [x, y] = this.cross
      o.clearRect(x - 8, y - 8, 16, 16)
      // The furthest mask reaches 32 + 12px from the inspected label. A snapped
      // label may be offset another 22px to leave room for the drawing handle.
      const extent = this.snapped ? 68 : 46
      o.clearRect(W - 45, clamp(y, 12, this.bottom - 12) - extent, w - W + 45, extent * 2)
      o.clearRect(x - 2, 0, 4, h)
      o.clearRect(0, y - 2, w, 4)
      // Includes any whole labels hidden beside the time.
      o.clearRect(clamp(x - 55, 0, W - 110) - 52, H - 1, 214, h - H + 1)
      if (this.panelHeight)
        for (let base = this.bottom; base < H; base += this.panelHeight) o.clearRect(0, base, 260, 30)
      this.cross = null
    } else if (this.overlayDirty) o.clearRect(0, 0, w, h)
    const selected = this.selection
    const pin = this.pinned
    const cursor = pin ? [this.tx(pin[0]), this.y(pin[1])] : this.cursor
    this.overlayDirty = !!cursor || points.length > 0 || !!selected
    let i = this.last
    const drawing = selected?.moving || (this.tool && this.tool !== 'cross')
    const hit = (this.snapped = drawing && this.cursor ? snapTarget(this, this.cursor) : null)
    if (cursor) {
      const px = hit?.x ?? cursor[0]
      const py = hit?.y ?? cursor[1]
      const inTime = px >= 0 && px < W
      const inPrice = py >= 0 && py < this.bottom
      if (pin || (inTime && py >= 0 && py < H)) {
        if (inTime) i = clamp(Math.floor(this.start + px / this.dx), this.first, this.last)
        // A rolling window may move the pinned candle offscreen or drop it.
        // Keep the price line without showing OHLC from a different candle.
        if (pin && bars[i][0] !== pin[0]) i = this.last
        if (points.length && this.tool !== 'brush' && py < this.bottom) {
          const end: Point = hit?.point ?? [this.timeAt(px), this.value(py)]
          if (this.tool === 'horizontal' || this.tool === 'text') points[0] = end
          this.preview =
            this.tool === 'horizontal' || end[0] !== points[0][0] || end[1] !== points[0][1] ? end : null
        }
        if (i !== this.last && this.panelHeight) {
          const values = this.panelLabels(i)
          this.panels.forEach((k, j) => {
            const base = this.bottom + j * this.panelHeight
            o.fillStyle = bg
            o.fillRect(
              this.panelLeft - 3,
              base + 4,
              4 + o.measureText(this.panelLabels(this.last)[j]).width,
              22,
            )
            label(o, values[j], this.panelLeft, base + 15, studies[k][1])
          })
        }
        const cx = Math.floor(drawing || pin ? px : this.x(i)) + 0.5
        const cy = Math.floor(py) + 0.5
        if (!points.length && !selected && inTime && (!pin || inPrice)) this.cross = [cx, cy]
        if (inTime) line(o, cx, 0, cx, H, quiet, 1, dash)
        if (!pin || inPrice) line(o, 0, cy, W, cy, quiet, 1, dash)
        if (pin && this.cross) handle(o, cx, cy, true)
        if (pin || (inPrice && this.value(py) > 0)) {
          const value = price(sym, pin?.[1] ?? hit?.point[1] ?? this.value(py))
          let y = clamp(py, 12, this.bottom - 12)
          if (hit && px > W - 51) y = clamp(y + (y < 40 ? 22 : -22), 12, this.bottom - 12)
          if (this.axisLabels) clearLabelSpace(o, W, w - W, y, this.axisLabels)
          if (hit) {
            const width = w - W + 42
            block(o, hit.level + '  ' + value, w - width, y, ink, bg, width)
          } else if (pin) {
            const prefix = inPrice ? '' : py < 0 ? '↑ ' : '↓ '
            const left = inPrice ? W : W - 16
            block(o, prefix + value, left, y, ink, bg, w - left)
          } else block(o, value, W, y, raise, ink, w - W)
        }
        if (inTime) {
          const left = clamp(cx - 55, 0, W - 110)
          // Hide a label the time would otherwise cut in half.
          o.fillStyle = bg
          for (const at of this.timeLabels ?? [])
            if (Math.abs(at - left - 55) < 81) o.fillRect(at - 22, H + 4, 44, 24)
          block(
            o,
            date(pin?.[0] ?? (drawing ? (hit?.point[0] ?? this.timeAt(px)) : bars[i][0]), true),
            left,
            H + 14,
            raise,
            ink,
            110,
          )
        }
      }
    }
    if (points.length && this.tool !== 'cross') {
      const [time, value] = points[0]
      if (this.tool === 'brush' || this.tool === 'horizontal') this.draw(o, { kind: this.tool, points })
      else if (this.preview) this.draw(o, { kind: this.tool, points: [points[0], this.preview] })
      if (this.tool !== 'brush' && (!hit || hit.point[0] !== time || hit.point[1] !== value))
        handle(o, this.tx(time), this.y(value), false)
    }
    if (selected) {
      const { line: original, anchor, moving } = selected
      let draft = original
      o.save()
      o.beginPath()
      o.rect(0, 0, W, this.bottom)
      o.clip()
      if (moving && anchor && this.cursor) {
        const [x, y] = this.cursor
        if (inside(this, x, y))
          draft = moveAnchor(original, anchor, hit?.point ?? [this.timeAt(x), this.value(y)])
        this.draw(o, draft)
      }
      eachAnchor(this, draft, (x, y, a, b) => handle(o, x, y, anchor?.x === a && anchor.y === b))
      o.restore()
    } else if (hit) handle(o, hit.x, hit.y, true)
    if (this.touching && drawing && this.cursor && this.tool !== 'brush') {
      const [x, y] = this.cursor
      if (inside(this, x, y)) {
        const [time, value] = hit?.point ?? [this.timeAt(x), this.value(y)]
        const info = date(time, true) + ' UTC  ·  ' + price(sym, value)
        const width = Math.ceil(o.measureText(info).width) + 20
        block(
          o,
          info,
          clamp(x - width / 2, 4, w - width - 4),
          y > 80 ? y - 60 : Math.min(this.bottom - 14, y + 58),
          ink,
          bg,
          width,
        )
      }
    }
    if (this.room && (this.cursor || this.wasPointing)) {
      this.room.move()
      this.wasPointing = !!this.cursor
    }
    const reading = !!this.cursor || !!(pin && pin[0] === bars[i][0])
    const key = reading ? i : -i - 1
    if (this.legendKey === key) return
    this.legendKey = key
    this.legend.classList.toggle('reading', reading)
    if (this.legendStudies !== this.activeStudies) {
      this.legendStudies = this.activeStudies
      this.keys = legendOrder.filter((k) => this.activeStudies.includes(k))
      // Only the built-in study names and colors are markup. Prices update in place.
      this.legend.innerHTML =
        '<section>O<span></span>H<span></span>L<span></span>C<span></span><b></b></section>' +
        rows(this.keys, (k) => `<div>${studies[k][0]}<span style="color:${studies[k][1]}"></span></div>`)
      this.values = Array.from(this.legend.querySelectorAll('span, b'), (el) =>
        el.appendChild(document.createTextNode('')),
      )
    }
    const info = reading && this.fills?.labels.get(i)
    if (info || this.tradeInfo) {
      if (!this.tradeInfo?.isConnected)
        this.tradeInfo = this.legend.appendChild(document.createElement('aside'))
      this.tradeInfo.textContent = info || ''
    }
    const b = bars[i]
    if (reading) this.legend.style.setProperty('--direction', direction(b))
    const partial =
      ind.vwap &&
      bars[0][0] % daySeconds &&
      Math.floor(b[0] / daySeconds) === Math.floor(bars[0][0] / daySeconds)
    const labels = (this.readouts[i] ??= [
      price(sym, b[1]),
      price(sym, b[2]),
      price(sym, b[3]),
      price(sym, b[4]),
      percent(100 * (b[4] / b[1] - 1)),
      ...this.keys.map((k) => {
        if (k === 'volume') return '$' + compact(b[5])
        const value = price(sym, ind[k]![i])
        return k === 'vwap' && partial ? value + ' · partial' : value
      }),
    ])
    for (let j = reading ? 0 : 5; j < labels.length; j++)
      if (this.values[j].data !== labels[j]) this.values[j].data = labels[j]
  }
  deselect() {
    const previous = this.selection
    if (!previous) return
    this.selection = undefined
    if (previous.moving) this.updateDrawings()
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
        selected.line = next
        this.storeDrawings(this.drawings.with(index, next))
      }
    }
    if (moving && next === original) this.updateDrawings()
  }
  // Allocate only on the first drawing. Pending strokes and their server
  // acknowledgements share a uid, so confirming a stroke costs no canvas work.
  updateDrawings() {
    const selected = this.selection
    if (
      selected &&
      (!this.drawings.some((item) => sameStroke(item, selected.line)) ||
        this.hidden ||
        (this.room && !this.room.allowed))
    ) {
      this.selection = undefined
      this.hover()
    }
    this.historyChanged()
    if (this.inkFrame) return
    this.inkFrame = requestAnimationFrame(() => {
      this.inkFrame = 0
      this.paintDrawings()
    })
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
      this.ink = canvas(el, w, h)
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
  draw(c: Context, { kind, points, text }: Drawing) {
    if (!points.length) return
    const color = ink
    if (kind === 'brush') {
      if (c === this.ink && points !== this.points && brushOutside(this, points)) return
      c.strokeStyle = color
      c.lineWidth = 1.5
      c.lineJoin = 'round'
      if (points === this.points) return c.stroke(brushPreview(this))
      c.beginPath()
      for (const [t, p] of points) c.lineTo(this.tx(t), this.y(p))
      c.stroke()
      return
    }
    const y = this.y(points[0][1])
    if (kind === 'horizontal') {
      if (c !== this.ink || (y >= -2 && y <= this.bottom + 2)) line(c, 0, y, this.W, y, color, 1.5)
      return
    }
    const x = this.tx(points[0][0])
    if (kind === 'text') return label(c, text || '', x, y, 'white')
    const [time, value] = points.at(-1)!
    const a = this.tx(time)
    const b = this.y(value)
    if (c === this.ink && outside(this, x, y, a, b)) {
      if (kind === 'fib') {
        // A five-character level label starts 4px right and 8px above the left endpoint.
        const left = Math.min(x, a)
        if (outside(this, left, Math.min(y, b) - 24, left + 64, Math.max(y, b) + 8)) return
      } else if (kind === 'ruler') {
        // The label sticks to the right edge even when both endpoints leave the pane.
        if (b < 0 || b > this.bottom + 28) return
      } else return
    }
    if (kind === 'trend') line(c, x, y, a, b, color, 1.8)
    if (kind === 'rect' || kind === 'ruler') {
      c.fillStyle = color + '1a'
      c.strokeStyle = color
      c.lineWidth = 1
      c.fillRect(x, y, a - x, b - y)
      c.strokeRect(x, y, a - x, b - y)
      if (kind === 'ruler')
        block(
          c,
          percent((points.at(-1)![1] / points[0][1] - 1) * 100) +
            ' · ' +
            Math.round(Math.abs(a - x) / this.dx) +
            ' bars',
          Math.min(a, this.W - 129),
          b - 15,
          color,
        )
    }
    if (kind === 'fib')
      for (const level of fibLevels) {
        const py = y + (b - y) * level
        line(c, x, py, a, py, level === 0.618 ? ink : color)
        label(c, level, Math.min(x, a) + 4, py - 8, color)
      }
  }
  setRoom(room: ChartRoom | null) {
    this.stopMotion()
    this.room = room
    this.switching = false
    this.inspection = this.restored = undefined
    this.resetDrawings()
  }
  private resetDrawings(sameMarket = false) {
    this.unpin(false)
    this.deselect()
    // Private strokes and undo history use timestamps and prices, independent of interval.
    if (!sameMarket || this.room || this.drawingsStale) {
      this.past = []
      this.future = []
      this.drawings = this.room ? [] : read('lines' + this.sym, [])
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
  }
  add(obj: Drawing) {
    if (this.room) this.room.edit('add', obj)
    else this.storeDrawings([...this.drawings, obj])
    this.setTool('cross')
    const added = this.drawings.at(-1)
    if (obj.kind === 'horizontal' && added?.points === obj.points) {
      this.selection = {
        line: added,
        anchor: { index: this.drawings.length - 1, x: 0, y: 0 },
        moving: false,
      }
      this.hover()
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
    stack.push(this.drawings)
    this.drawings = lines
    this.updateDrawings()
    saveLater('lines' + this.sym, lines)
  }
  stopMotion() {
    this.glide = null
    this.motion = undefined
  }
  // The most candles that can be on screen at once.
  get most() {
    return Math.min(this.bars.length, maxVisible)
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
    const old = Math.min(this.count ?? this.visible, this.most)
    const offset = this.offset
    this.count = clamp(old * factor, 12, this.most)
    if (anchor !== undefined) {
      const shift = target! / spacingFor(this.W, this.count) - anchor / spacingFor(this.W, old)
      this.offset = clamp(offset + (old - this.count) + shift, 0, this.bars.length - this.count)
    } else this.offset = Math.min(this.offset, this.bars.length - this.count)
    this.events.custom()
    // At a zoom limit, a pinch can still pan by moving its midpoint.
    if (this.count !== old || this.offset !== offset) this.render()
  }
}
