import { markers } from './markers.js'
import {
  createSeries,
  timeline,
  read,
  save,
  frames,
  clamp,
  number,
  compact,
  price,
  studies,
  percent,
} from './core.js'
import { $, rows } from './dom.js'
const up = '#54c59c',
  down = '#eb7981',
  grid = '#171718',
  muted = '#86868b',
  mint = '#e7e7e8'
const overlays = ['fast', 'slow', 'upper', 'lower', 'sma', 'vwap']
const dates = new Map()
const spacingFor = (width, count) => width / (count + Math.max(3, count * 0.047))
const direction = (b) => (b[4] >= b[1] ? up : down)
const round = (x) => Math.round(x) + 0.5
function line(c, x, y, a, b, color, width = 1, dash = []) {
  c.beginPath()
  c.strokeStyle = color
  c.lineWidth = width
  if (dash.length) c.setLineDash(dash)
  c.moveTo(x, y)
  c.lineTo(a, b)
  c.stroke()
  if (dash.length) c.setLineDash([])
}
function label(c, text, x, y, color = muted, align = 'left') {
  c.fillStyle = color
  c.textAlign = align
  c.fillText(text, x, y)
}
function block(c, text, x, y, color, ink = '#0a1614', w = c.measureText(text).width + 14) {
  c.fillStyle = color
  c.beginPath()
  c.roundRect(x, y - 11, w, 22, 4)
  c.fill()
  label(c, text, x + w / 2, y + 0.5, ink, 'center')
}
function date(t, full = false, daily = false) {
  const key = t * 4 + (full ? 2 : daily ? 1 : 0)
  if (dates.has(key)) return dates.get(key)
  const d = new Date(t * 1000),
    hm = d.toISOString().slice(11, 16)
  const day =
    d.getUTCDate() +
    ' ' +
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]
  const label = full ? day + '  ' + hm : daily || hm === '00:00' ? day : hm
  if (dates.size >= 1024) dates.clear()
  dates.set(key, label)
  return label
}
function stepFor(n) {
  const m = 10 ** Math.floor(Math.log10(n))
  return [1, 2, 2.5, 5, 10].find((k) => k * m >= n) * m
}
function canvas(el, w, h) {
  const dpr = devicePixelRatio || 1
  el.width = Math.round(w * dpr)
  el.height = Math.round(h * dpr)
  const c = el.getContext('2d', { alpha: el.id !== 'base' })
  c.scale(dpr, dpr)
  c.font = (w < 550 ? '11' : '12') + 'px Inter, sans-serif'
  c.textBaseline = 'middle'
  return c
}
export class Chart {
  tool = 'cross'
  bars = []
  offset = 0
  scale = 1
  panY = 0
  points = []
  touches = new Map()
  constructor(options, events) {
    this.opts = options
    this.events = events
    this.el = $('plot')
    this.legend = $('legend')
    this.latest = $('return')
    this.ticks = new Map()
    new ResizeObserver(() => this.resize()).observe(this.el)
    document.fonts.ready.then(() => {
      this.axisText = null
      this.render()
    })
    this.controls()
  }
  resize() {
    const w = this.el.clientWidth,
      h = this.el.clientHeight
    if (!w || !h || (this.w === w && this.h === h)) return
    this.axisText = null
    this.w = w
    this.h = h
    this.c = canvas($('base'), w, h)
    this.o = canvas($('overlay'), w, h)
    this.render()
  }
  reset(count) {
    this.stopMotion()
    this.count = count
    this.offset = this.panY = 0
    this.scale = 1
    this.cursor = null
    this.points = []
    this.render()
  }
  setData(s, f, bars) {
    if (s !== this.sym || f !== this.frame) {
      this.enabled = null
      this.sym = s
      this.frame = f
      this.drawings = this.room ? [] : read('lines' + s, [])
      this.cursor = null
      this.points = []
    }
    const last = bars.at(-1)
    const enabled = this.opts.enabled
    if (bars === this.bars && this.enabled === enabled && this.size === bars.length) {
      if (!last || last.every((v, i) => v === this.lastBar[i])) return
      this.history.refresh()
      this.readouts[bars.length - 1] = this.panelValues[bars.length - 1] = null
    } else {
      this.refreshTrades(false)
      this.ticks.clear()
      this.readouts = []
      this.panelValues = []
      this.bars = bars
      this.size = bars.length
      this.enabled = enabled
      this.axisTime = bars.length && timeline(bars, frames[f])
      this.activeStudies =
        frames[f] >= 86400 && enabled.includes('vwap') ? enabled.filter((k) => k !== 'vwap') : enabled
      this.history = createSeries(bars, this.activeStudies)
      this.ind = this.history.values
      this.bounds = overlays.filter((k) => this.ind[k]).map((k) => this.ind[k])
      this.panels = ['rsi', 'macd'].filter((k) => this.ind[k])
      this.volume = enabled.includes('volume')
    }
    this.lastBar = last?.slice()
    this.legendKey = null
    this.lastPrice = price(s, last?.[4])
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
      this.paint()
      if (this.glide) this.render()
    })
  }
  paint() {
    const { c, w, h, bars, opts, ind, sym, frame } = this
    if (!c || !w || !h) return
    c.fillStyle = '#0c0c0d'
    c.fillRect(0, 0, w, h)
    if (!bars.length) {
      this.o.clearRect(0, 0, w, h)
      this.paintDrawings()
      this.room?.redraw()
      this.legend.replaceChildren()
      this.legendKey = null
      this.legendStudies = null
      return
    }
    const n = bars.length,
      small = w < 570
    if (this.axisText !== this.lastPrice) {
      this.axisText = this.lastPrice
      this.axis = Math.max(small ? 55 : 72, Math.ceil(c.measureText(this.lastPrice).width) + 16)
    }
    const axis = this.axis
    const W = w - axis,
      H = h < 155 ? h : h - 31,
      panels = h < 280 ? [] : this.panels
    const ph = Math.floor(H * (panels.length > 1 ? 0.15 : 0.2)),
      bottom = H - panels.length * ph
    const count = clamp(this.count || Math.round(clamp(W / 10.3, small ? 42 : 72, 136)), 12, n)
    const dx = spacingFor(W, count)
    this.offset = clamp(this.offset, 0, n - count)
    const start = n - count - this.offset,
      first = Math.max(0, Math.floor(start)),
      last = Math.min(n - 1, Math.ceil(start + W / dx) - 1)
    const x = (i) => (i - start + 0.5) * dx
    const trans = opts.log ? Math.log : (v) => v,
      inverse = opts.log ? Math.exp : (v) => v
    let lo = Infinity,
      hi = -Infinity,
      maxV = 1
    for (let i = first; i <= last; i++) {
      const b = bars[i]
      if (b[3] < lo) lo = b[3]
      if (b[2] > hi) hi = b[2]
      if (b[5] > maxV) maxV = b[5]
    }
    for (const values of this.bounds) {
      for (let i = first; i <= last; i++) {
        const v = values[i]
        if (v < lo && (!opts.log || v > 0)) lo = v
        if (v > hi) hi = v
      }
    }
    const span = (trans(hi) - trans(lo) || (opts.log ? 0.001 : hi * 0.001)) / this.scale,
      mid = (trans(hi) + trans(lo)) / 2 + span * this.panY
    const vol = this.volume && h >= 155 ? bottom * 0.13 : 0
    const top = Math.min(bottom * 0.21, small ? 59 : 74),
      bh = Math.max(5, bottom - vol - top - 22)
    const y = (p) => top + bh * (0.5 - (trans(p) - mid) / span)
    const value = (py) => inverse(mid + span * (0.5 - (py - top) / bh))
    const { time, index, sparse } = this.axisTime
    const timeAt = (px) => time(start + px / dx - 0.5)
    const tx = (t) => x(index(t))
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
      bottom,
    })
    const currentY = y(bars[n - 1][4])
    const low = value(bottom),
      high = value(0)
    const step = stepFor((high - low) / Math.max(2, bottom / (small ? 60 : 68)))
    if (Number.isFinite(step) && step > 0) {
      for (let p = Math.ceil(low / step) * step, j = 0; p <= high && j++ < 60; p += step) {
        const py = round(y(p))
        if (py < 10 || py > bottom - 8) continue
        if (opts.grid) line(c, 0, py, W, py, grid)
        if (Math.abs(py - currentY) > 19) {
          if (this.ticks.size > 128) this.ticks.clear()
          if (!this.ticks.has(p)) this.ticks.set(p, price(sym, p))
          label(c, this.ticks.get(p), w - 9, py, muted, 'right')
        }
      }
    }
    const spacing =
      [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128].find((v) => v * dx > (small ? 63 : 94)) || 160
    const interval = frames[frame]
    for (let i = first; i <= last; i++) {
      const t = bars[i][0],
        px = round(x(i))
      if (Math.floor(t / interval) % spacing || px < 20 || px > W - 16) continue
      if (opts.grid) line(c, px, 0, px, H, '#141415')
      label(c, date(t, false, interval >= 86400), px, H + 16, muted, 'center')
    }
    line(c, 0, H + 0.5, w, H + 0.5, '#212123')
    c.save()
    c.beginPath()
    c.rect(0, 0, W, bottom)
    c.clip()
    const bw = Math.max(1, Math.round(dx * 0.66))
    if (vol) {
      for (const color of [up, down]) {
        c.fillStyle = color + '61'
        for (let i = first; i <= last; i++) {
          const b = bars[i]
          if (!b[5] || direction(b) !== color) continue
          const v = Math.max(1, (vol * b[5]) / maxV)
          c.fillRect(Math.round(x(i) - bw / 2), bottom - v, bw, v)
        }
      }
    }
    // Stream visible points directly into the canvas instead of allocating a path array per series.
    const series = (data, color, width = 1.3, convert = y) => {
      c.beginPath()
      for (let i = first; i <= last; i++) {
        if (!Number.isFinite(data[i])) continue
        const py = convert(data[i])
        if (
          data === ind.vwap &&
          i > first &&
          (Math.floor(bars[i][0] / 86400) !== Math.floor(bars[i - 1][0] / 86400) ||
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
      series(ind.upper, '#cccccc99', 1)
      series(ind.lower, '#cccccc99', 1, opts.log ? (v) => (v > 0 ? y(v) : bottom + 1) : y)
      for (let i = last; i >= first; i--) {
        if (Number.isFinite(ind.upper[i])) c.lineTo(x(i), y(ind.upper[i]))
      }
      c.fillStyle = '#cccccc0f'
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
          const py = Math.round(y(b[1])),
            cy = Math.round(y(b[4])),
            wick = Math.floor(y(b[2]))
          c.rect(px + Math.floor(bw / 2), wick, 1, Math.max(1, Math.ceil(y(b[3])) - wick))
          c.rect(px, Math.min(py, cy), bw, Math.max(1, Math.abs(cy - py)))
        }
        c.fillStyle = color
        c.fill()
      }
    } else {
      c.beginPath()
      for (let i = first; i <= last; i++) c.lineTo(x(i), y(bars[i][4]))
      c.strokeStyle = mint
      c.lineWidth = 2
      c.stroke()
      if (opts.type === 'area') {
        c.lineTo(x(last), bottom)
        c.lineTo(x(first), bottom)
        const g = c.createLinearGradient(0, top, 0, bottom)
        g.addColorStop(0, '#d4d4d744')
        g.addColorStop(1, '#d4d4d700')
        c.fillStyle = g
        c.fill()
      }
    }
    for (const k of ['bands', 'sma', 'slow', 'fast', 'vwap'])
      if (ind[k]) series(ind[k], studies[k][1], k === 'bands' ? 1 : 1.3)
    c.restore()
    const b = bars.at(-1),
      py = currentY,
      col = direction(b)
    if (py > 0 && py < bottom) {
      line(c, 0, round(py), W, round(py), col + 'b0', 1, [4, 4])
      c.save()
      c.font = '600 ' + (small ? 11 : 12) + 'px Inter, sans-serif'
      block(c, this.lastPrice, W, clamp(py, 12, bottom - 12), col, '#0b1515', axis - 2)
      c.restore()
    }
    const atLatest = this.offset === 0 && this.scale === 1 && !this.panY
    if (this.latest.hidden !== atLatest) this.latest.hidden = atLatest
    this.panelHeight = panels.length ? ph : 0
    panels.forEach((k, j) => {
      const base = bottom + j * ph,
        isRsi = k === 'rsi',
        data = ind[k],
        color = studies[k][1]
      let peak = 1e-12
      if (!isRsi)
        for (let i = first; i <= last; i++)
          peak = Math.max(
            peak,
            Math.abs(data[i]),
            Math.abs(ind.signal[i]),
            Math.abs(data[i] - ind.signal[i]),
          )
      const pos = (v) => base + ph * (isRsi ? 1 - v / 100 : 0.5 - (0.39 * v) / peak)
      line(c, 0, base + 0.5, w, base + 0.5, '#292929')
      if (isRsi) {
        c.fillStyle = '#c5c5c50d'
        c.fillRect(0, pos(70), W, ph * 0.4)
        for (const level of [30, 70]) {
          line(c, 0, pos(level), W, pos(level), '#444447', 1, [4, 4])
          label(c, level, W + 10, pos(level))
        }
      } else {
        line(c, 0, pos(0), W, pos(0), grid)
        for (let i = first; i <= last; i++) {
          const d = data[i] - ind.signal[i]
          c.fillStyle = (d > 0 ? up : down) + '83'
          c.fillRect(x(i) - bw / 2, pos(0), bw, pos(d) - pos(0))
        }
        series(ind.signal, '#868689', 1.5, pos)
      }
      series(data, color, 1.5, pos)
      label(c, this.panelLabels(last)[j], 12, base + 15, color)
    })
    // A live tick only affects annotations when it actually moves the axes.
    if (this.ink || this.drawings.length || this.room) {
      const next = [w, h, W, bottom, low, high, opts.log, timeAt(0), dx, frame, sym, sparse]
      if (!this.projection || next.some((v, i) => v !== this.projection[i])) {
        this.projection = next
        this.paintDrawings()
        this.room?.redraw()
      }
    }
    if (!this.fills && (this.opts.trades || this.room?.trades?.length))
      this.fills = markers(this, this.events.trades())
    this.fills?.paint()
    this.hover()
    if (this.events.paint) this.events.paint()
    if (!this.firstPaint) {
      this.firstPaint = true
      performance.mark('first-chart')
    }
  }
  panelLabels(i) {
    return (this.panelValues[i] ??= this.panels.map((k) => {
      const v = this.ind[k][i]
      return studies[k][0] + '   ' + (k === 'rsi' ? number(v) : price(this.sym, v))
    }))
  }
  hover() {
    if (!this.bars.length || !this.o || !this.x || this.queued) return
    const { o, w, h, W, H, bars, sym, ind, points } = this
    // At rest the crosshair layer is empty. Avoid clearing the whole GPU surface on ticks.
    if (this.overlayDirty) o.clearRect(0, 0, w, h)
    this.overlayDirty = !!this.cursor || points.length > 0
    let i = this.last
    if (this.cursor) {
      const [px, py] = this.cursor
      if (px < W && py < H && px >= 0 && py >= 0) {
        i = clamp(Math.floor(this.start + px / this.dx), this.first, this.last)
        if (i !== this.last && this.panelHeight) {
          const values = this.panelLabels(i)
          this.panels.forEach((k, j) => {
            const base = this.bottom + j * this.panelHeight
            o.fillStyle = '#0c0c0d'
            o.fillRect(9, base + 4, 4 + o.measureText(this.panelLabels(this.last)[j]).width, 22)
            label(o, values[j], 12, base + 15, studies[k][1])
          })
        }
        const cx = round(this.x(i))
        line(o, cx, 0, cx, H, '#78828e', 1, [4, 4])
        line(o, 0, round(py), W, round(py), '#78828e', 1, [4, 4])
        if (py < this.bottom)
          block(o, price(sym, this.value(py)), W, clamp(py, 12, H - 12), '#45505f', '#fff', w - W)
        block(o, date(bars[i][0], true), clamp(cx - 55, 0, W - 110), H + 14, '#39424e', '#fff', 110)
      }
    }
    if (points.length) {
      const preview = this.preview && this.tool !== 'brush'
      this.draw(o, { kind: this.tool, points: preview ? [...points, this.preview] : points })
    }
    if (this.room && (this.cursor || this.wasPointing)) {
      this.room.move()
      this.wasPointing = !!this.cursor
    }
    const reading = !!this.cursor
    const key = reading ? i : -i - 1
    if (this.legendKey === key) return
    this.legendKey = key
    this.legend.classList.toggle('reading', reading)
    if (this.legendStudies !== this.activeStudies) {
      this.legendStudies = this.activeStudies
      this.keys = ['fast', 'slow', 'sma', 'vwap', 'bands', 'volume'].filter((k) =>
        this.activeStudies.includes(k),
      )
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
      ind.vwap && bars[0][0] % 86400 && Math.floor(b[0] / 86400) === Math.floor(bars[0][0] / 86400)
    const labels = (this.readouts[i] ??= [
      price(sym, b[1]),
      price(sym, b[2]),
      price(sym, b[3]),
      price(sym, b[4]),
      percent(100 * (b[4] / b[1] - 1)),
      ...this.keys.map((k) => {
        if (k === 'volume') return '$' + compact(b[5])
        const value = price(sym, ind[k][i])
        return k === 'vwap' && partial ? value + ' · partial' : value
      }),
    ])
    for (let j = reading ? 0 : 5; j < labels.length; j++)
      if (this.values[j].data !== labels[j]) this.values[j].data = labels[j]
  }
  // Allocate only on the first drawing. Pending strokes and their server
  // acknowledgements share a uid, so confirming a stroke costs no canvas work.
  updateDrawings() {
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
    const c = this.ink,
      old = this.painted
    const append =
      old &&
      old.projection === projection &&
      old.lines.length <= drawings.length &&
      old.lines.every((l, i) => l === drawings[i] || (l.uid && l.uid === drawings[i].uid))
    const first = append ? old.lines.length : 0
    if (first === drawings.length) return
    if (!append && old) c.clearRect(0, 0, w, h)
    c.save()
    c.beginPath()
    c.rect(0, 0, W, bottom)
    c.clip()
    for (let i = first; i < drawings.length; i++) this.draw(c, drawings[i])
    c.restore()
    this.painted = { projection, lines: drawings }
  }
  draw(c, { kind, points, text }) {
    if (!points.length) return
    const color = '#dbdbdd'
    if (kind === 'brush') {
      c.strokeStyle = color
      c.lineWidth = 2
      c.lineJoin = 'round'
      c.beginPath()
      for (const [t, p] of points) c.lineTo(this.tx(t), this.y(p))
      c.stroke()
      return
    }
    const x = this.tx(points[0][0]),
      y = this.y(points[0][1])
    const [time, value] = points.at(-1),
      a = this.tx(time),
      b = this.y(value)
    if (kind === 'horizontal') line(c, 0, y, this.W, y, color, 1.5)
    if (kind === 'trend') line(c, x, y, a, b, color, 1.8)
    if (kind === 'text') label(c, text || '', x, y, 'white')
    if (kind === 'rect' || kind === 'ruler') {
      c.fillStyle = color + '1a'
      c.strokeStyle = color
      c.lineWidth = 1
      c.fillRect(x, y, a - x, b - y)
      c.strokeRect(x, y, a - x, b - y)
      if (kind === 'ruler')
        block(
          c,
          percent((points.at(-1)[1] / points[0][1] - 1) * 100) +
            ' · ' +
            Math.round(Math.abs(a - x) / this.dx) +
            ' bars',
          Math.min(a, this.W - 129),
          b - 15,
          color,
        )
    }
    if (kind === 'fib')
      for (const level of [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]) {
        const py = y + (b - y) * level
        line(c, x, py, a, py, level === 0.618 ? mint : color)
        label(c, level, Math.min(x, a) + 4, py - 8, color)
      }
  }
  setTool(k) {
    this.stopMotion()
    this.tool = k
    this.points = []
    this.preview = null
    this.events.tool(k)
    this.hover()
  }
  add(obj) {
    if (this.room) {
      this.room.edit('add', obj)
      this.setTool('cross')
      return
    }
    this.drawings = [...this.drawings, obj]
    this.updateDrawings()
    save('lines' + this.sym, this.drawings)
    this.setTool('cross')
  }
  remove(all = false) {
    if (this.room) return this.room.edit(all ? 'clear' : 'undo')
    this.drawings = all ? [] : this.drawings.slice(0, -1)
    save('lines' + this.sym, this.drawings)
    this.updateDrawings()
  }
  stopMotion() {
    clearTimeout(this.hold)
    this.glide = null
  }
  zoom(factor, anchor, target = anchor) {
    if (!this.bars.length || !this.W) return
    this.stopMotion()
    const old = Math.min(this.count ?? this.visible, this.bars.length)
    this.count = clamp(old * factor, 12, this.bars.length)
    if (anchor !== undefined) {
      const shift = target / spacingFor(this.W, this.count) - anchor / spacingFor(this.W, old)
      this.offset = clamp(this.offset + old - this.count + shift, 0, this.bars.length - this.count)
    } else this.offset = Math.min(this.offset, this.bars.length - this.count)
    this.events.custom()
    this.render()
  }
  controls() {
    const el = this.el
    const beginDrag = (p, time, touch) => ({
      p,
      time,
      touch,
      lastX: p[0],
      velocity: 0,
      offset: this.offset,
      scale: this.scale,
      pan: this.panY,
    })
    const pos = (e) => {
      if (e.target === el || e.target.id === 'overlay') return [e.offsetX, e.offsetY]
      const r = el.getBoundingClientRect()
      return [e.clientX - r.left, e.clientY - r.top]
    }
    const point = ([x, y]) => {
      if (!this.snap) return [this.timeAt(x), this.value(y)]
      const b = this.bars[clamp(Math.floor(this.start + x / this.dx), this.first, this.last)]
      return [b[0], b.slice(1, 5).sort((a, b) => Math.abs(this.y(a) - y) - Math.abs(this.y(b) - y))[0]]
    }
    el.onwheel = (e) => {
      e.preventDefault()
      if (!this.dx || !this.bars.length) return
      this.stopMotion()
      const [x] = pos(e)
      if (x > this.W) {
        this.scale = clamp(this.scale * Math.exp(-e.deltaY * 0.002), 0.3, 6)
        this.render()
      } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.offset -= e.deltaX / this.dx
        this.render()
      } else this.zoom(Math.exp(clamp(e.deltaY * 0.0016, -0.45, 0.45)), x)
    }
    el.ondblclick = () => {
      this.reset()
      this.events.custom()
    }
    el.onpointerdown = (e) => {
      if (!this.bars.length || !this.x) return
      if (e.target === this.latest || this.touches.size >= 2) return
      this.stopMotion()
      el.setPointerCapture(e.pointerId)
      const p = pos(e)
      this.touches.set(e.pointerId, p)
      if (this.touches.size > 1) {
        this.drag = null
        this.cursor = null
        this.hover()
        return
      }
      const touch = e.pointerType === 'touch' && this.tool === 'cross'
      this.cursor = touch ? null : p
      this.drag = beginDrag(p, e.timeStamp, touch)
      if (touch) {
        this.hold = setTimeout(() => {
          if (!this.drag) return
          this.drag.inspect = true
          this.cursor = p
          this.hover()
        }, 175)
        return
      }
      if (this.tool !== 'cross') {
        const pt = point(p)
        if (this.tool === 'text') {
          this.drag = null
          const room = this.room
          this.events.text((text) => {
            if (this.room === room) this.add({ points: [pt], kind: 'text', text })
          })
          return
        }
        if (this.tool === 'horizontal') {
          this.add({ points: [pt], kind: 'horizontal' })
          this.drag = null
          return
        }
        if (this.points.length) {
          this.add({ points: [this.points[0], pt], kind: this.tool })
          this.drag = null
          return
        }
        this.points = [pt]
      }
      this.hover()
    }
    el.onpointermove = (e) => {
      if (!this.bars.length || !this.x) return
      const p = pos(e)
      if (this.touches.has(e.pointerId)) {
        const prev = this.touches.get(e.pointerId)
        this.touches.set(e.pointerId, p)
        if (this.touches.size === 2) {
          const [a, b] = this.touches.values()
          const other = a === p ? b : a
          const old = Math.hypot(prev[0] - other[0], prev[1] - other[1])
          const next = Math.hypot(p[0] - other[0], p[1] - other[1])
          if (old > 5 && next > 5) this.zoom(old / next, (prev[0] + other[0]) / 2, (p[0] + other[0]) / 2)
          return
        }
      }
      const drag = this.drag
      if (drag?.touch && !drag.inspect) {
        if (!drag.moving && Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) < 4) return
        clearTimeout(this.hold)
        drag.moving = true
        const dt = e.timeStamp - drag.time
        if (dt > 0) {
          const speed = (p[0] - drag.lastX) / dt
          drag.velocity += (speed - drag.velocity) * Math.min(1, dt / 30)
          drag.time = e.timeStamp
          drag.lastX = p[0]
        }
      } else if (e.pointerType !== 'touch' || drag || this.points.length) this.cursor = p
      if (this.points.length) {
        this.preview = point(p)
        if (this.tool === 'brush' && this.drag) this.points.push(this.preview)
      } else if (drag && !drag.inspect) {
        const {
          p: [x, y],
          scale,
          offset,
          pan,
        } = this.drag
        if (x >= this.W) this.scale = clamp(scale * Math.exp((y - p[1]) * 0.006), 0.3, 6)
        else {
          const next = clamp(offset + (p[0] - x) / this.dx, 0, this.bars.length - this.visible)
          if (next === this.offset && drag.touch && this.scale === 1) return
          this.offset = next
          if (this.scale !== 1) this.panY = pan + (p[1] - y) / this.bottom
        }
        this.render()
        return
      }
      if (!this.hoverFrame)
        this.hoverFrame = requestAnimationFrame(() => {
          this.hoverFrame = 0
          this.hover()
        })
    }
    el.onpointerup = (e) => {
      clearTimeout(this.hold)
      if (!this.touches.delete(e.pointerId)) return
      const drag = this.drag
      if (
        drag?.moving &&
        drag.p[0] < this.W &&
        e.timeStamp - drag.time < 64 &&
        Math.abs(drag.velocity) > 0.18 &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        this.glide = {
          start: performance.now(),
          offset: this.offset,
          velocity: clamp(drag.velocity, -1.6, 1.6),
        }
        this.render()
      }
      if (this.points.length && this.drag) {
        const [x, y] = pos(e),
          [a, b] = this.drag.p
        if (Math.hypot(x - a, y - b) > 3 || this.tool === 'brush')
          this.add({ points: [...this.points, point([x, y])], kind: this.tool })
      }
      this.drag = null
      if (this.touches.size === 1 && this.tool === 'cross') {
        const [p] = this.touches.values()
        this.drag = beginDrag(p, e.timeStamp, true)
      }
      if (e.pointerType === 'touch') {
        this.cursor = null
        this.hover()
      }
    }
    el.onpointercancel = () => {
      this.touches.clear()
      this.cursor = null
      this.drag = null
      this.setTool('cross')
    }
    el.onpointerleave = () => {
      this.cursor = null
      this.hover()
    }
  }
}
