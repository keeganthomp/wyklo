import { serverTime } from './shared/clock.ts'
import { showChange, showPrice } from './shared/motion.ts'
import type { Tool } from './chart/drawings.ts'
import { assetName, assets, isTicker, nameParts, type Ticker } from './market/assets.ts'
import { firstChart, sentChart } from './market/feed.ts'
import { Market, fresh, windowStart } from './market/market.ts'
import type { RoomContext } from './rooms/rooms.ts'
import { Chart } from './chart/chart.ts'
import { fullTime } from './chart/time-axis.ts'
import { chartOptions, chartStyles, defaults } from './chart/options.ts'
import type { Look, Snapshot } from './chart/snapshot.ts'
import { icon } from './ui/icons.ts'
import {
  daySeconds,
  frames,
  periods,
  frameKeys,
  isFrame,
  type Frame,
  type Period,
} from './market/timeline.ts'
import { studies } from './chart/indicators.ts'
import { price, compact } from './shared/format.ts'
import { chartAddress, linkedChart, roomHash } from './shared/hosts.ts'
import { keys } from './shared/keys.ts'
import { read, save } from './shared/storage.ts'
import {
  $,
  on,
  html,
  rows,
  setText,
  active,
  dropdown,
  toggle,
  pageSetting,
  paperOnly,
  touchQuery,
} from './ui/dom.ts'
import {
  dialog,
  tradePanel,
  watchPanel,
  choice,
  confirmAction,
  item,
  modal,
  dismiss,
  close,
  notify,
  toast,
} from './ui/dialogs.ts'
import { openFeedback } from './ui/feedback.ts'
import { followKeyboard } from './ui/keyboard.ts'
import { bindLevels } from './ui/levels.ts'
import { bindTicket } from './ui/ticket.ts'
import { anticipate, bindWatchlist } from './ui/watchlist.ts'

// Block browser selection menus without canceling clicks, pinch, pan or drawing.
const touchChart = matchMedia(touchQuery)
function keepChartGesture(event: Event) {
  if (!touchChart.matches) return
  const target = event.target
  if (target instanceof Element && target.closest('input, textarea, [contenteditable]')) return
  event.preventDefault()
}
for (const surface of document.querySelectorAll('body > header, body > main, #mobile')) {
  surface.addEventListener('selectstart', keepChartGesture)
  surface.addEventListener('contextmenu', keepChartGesture)
}

const body = document.body
const brand = $('home').textContent
const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
$('search').querySelector('kbd')!.textContent = modifier + ' K'
function drawingTools(open: boolean) {
  if (open && chart.room && !chart.room.allowed) return toast('Ask the host for drawing access')
  chart.unpin()
  $('tools').inert = !open
  chart.rail = open ? 50 : 0
  chart.render()
  $('draw').setAttribute('aria-expanded', String(open))
  active($('draw'), open)
  if (!open) chart.setTool('cross')
}
on('draw', () => drawingTools($('tools').inert))
const settings = chartOptions(read('options', {}))
let symbol = read<Ticker>('symbol', firstChart.symbol, isTicker)
let frame = read<Frame>('frame', firstChart.frame, isFrame)
let range: Period | '' = ''
const entry = new URL(location.href)
const startFrame = entry.searchParams.get('frame')
if (isFrame(startFrame) && !entry.hash.startsWith(roomHash)) {
  symbol = firstChart.symbol
  frame = startFrame
  entry.searchParams.delete('frame')
  history.replaceState(history.state, '', entry)
}
let dirty = false
let selectionStart: number | undefined
let revealShared: (() => boolean) | undefined
let automatic: boolean | undefined
// This person's own look, kept aside while a shared chart is open.
let ownLook: Look | undefined
const chart: Chart = new Chart(settings, {
  trades() {
    const shared = chart.room?.trades || []
    return settings.trades ? ticket.history().concat(shared) : shared
  },
  paint: () => {
    ticket.paint()
    scrollBack()
    if (chart.pinned || chart.selection) levels.position()
    const { auto } = chart
    if (auto !== automatic) {
      automatic = auto
      active($('auto'), auto)
    }
    if (selectionStart === undefined) return
    performance.clearMeasures('market-paint')
    performance.measure('market-paint', { start: selectionStart, end: performance.now() })
    selectionStart = undefined
  },
  tool: selectTool,
  level: () => levels.show(),
  select: () => levels.show(),
  moved: (key, from, to) => void ticket.moveAlert(key, from, to),
  unavailable: (f) => toast('That time isn’t available on ' + f + '. Showing the nearest history.'),
  history(canUndo, canRedo) {
    $('t-undo').disabled = !canUndo
    $('t-redo').disabled = !canRedo
    if (ownLook) remember()
  },
  reach: (time) => market.reach(time),
  custom: () => {
    revealShared = undefined
    if (range) {
      range = ''
      paintControls()
    }
  },
  text: (done) => {
    modal(
      'Add text',
      '<label class="field"><input id="annotation" maxlength="80" placeholder="Chart note"></label><button id="add" class="primary">Add to chart</button>',
    )
    const note = $('annotation')
    const add = $('add') as HTMLButtonElement
    add.disabled = true
    note.oninput = () => (add.disabled = !note.value.trim())
    note.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) add.click()
    }
    note.focus({ preventScroll: true })
    on('add', () => {
      done(note.value.trim())
      close()
    })
  },
})
const market: Market = new Market(schedule, (s, p) => ticket.checkTick(s, p))
const ticket = bindTicket(chart, market)
const watchlist = bindWatchlist(market, select, chart)
const levels = bindLevels(chart, ticket)
// Read ahead while a full screen of candles is still off to the left, so a drag rarely
// has to wait. Only someone already at the edge sees that more is coming.
function scrollBack() {
  if (chart.awaitingProjection || !chart.size || chart.bars !== market.bars) return
  if (chart.start < chart.visible) market.older()
  const state = chart.start <= 0 ? market.olderState : undefined
  const status = $('older')
  if (status.hidden === !!state) status.hidden = !state
  status.classList.toggle('waiting', state === 'loading')
  if (state)
    setText(status, state === 'loading' ? 'Loading older candles…' : 'Older candles unavailable')
}
let summaryKey = ''
function schedule() {
  const bars = market.bars
  if (range && bars.length) {
    chart.count =
      range === 'All' ? bars.length : bars.length - windowStart(bars, periods[range][1] * frames[frame])
  }
  chart.setData(
    symbol,
    frame,
    bars,
    market.warmup,
    market.quotes[symbol]?.price,
    market.confirmed,
    market.whole,
  )
  if (revealShared && bars.length) {
    if (
      chart.room ||
      chart.pinned ||
      chart.selection ||
      chart.offset ||
      chart.tool !== 'cross' ||
      tradePanel.open ||
      revealShared()
    )
      revealShared = undefined
    else if (!market.pending.has(market.key)) {
      revealShared = undefined
      toast('That time is outside the available history.')
    }
  }
  if (dirty) return
  dirty = true
  requestAnimationFrame(() => {
    dirty = false
    const q = market.quotes[symbol]
    const key = q && [symbol, q.price, q.open, q.volume, q.high, q.low].join()
    if (!q) {
      const last = market.bars.at(-1)?.[4]
      setText($('price'), last === undefined ? '' : price(symbol, last))
    } else if (summaryKey !== key) {
      summaryKey = key ?? ''
      const last = price(symbol, q.price)
      showPrice($('price'), last)
      showChange($('change'), q)
      // The day's figures arrive with its candles, a moment after the first price.
      const known = Number.isFinite(q.volume)
      setText($('high'), known ? price(symbol, q.high) : '')
      setText($('low'), known ? price(symbol, q.low) : '')
      setText($('volume'), known ? '$' + compact(q.volume) : '')
      const title = `${last} ${symbol} · ${brand}`
      if (document.title !== title) document.title = title
    }
    clock()
  })
}
function isFresh(t?: number) {
  return t !== undefined && Date.now() - t < 90000
}
function clock() {
  if (document.hidden) return
  scrollBack()
  setText($('time'), new Date(serverTime()).toISOString().slice(11, 16) + ' UTC')
  const q = market.quotes[symbol]
  const ok = isFresh(market.current?.updated) && fresh(q) !== undefined
  const feed = $('feed')
  const state = ok
    ? 'live'
    : market.bars.length
      ? 'snapshot'
      : market.pending.has(market.key) || market.restoring.has(market.key)
        ? 'connecting'
        : 'offline'
  const backdrop = !market.bars.length && chart.backdrop
  if (feed.dataset.state !== state || backdrop || $('chartState').classList.contains('switching')) {
    feed.dataset.state = state
    $('chartState').hidden = !!market.bars.length
    $('chartState').classList.toggle('loading', state === 'connecting' && !backdrop)
    $('chartState').classList.toggle('switching', !!backdrop)
    $('reloadChart').hidden = state !== 'offline'
    setText(
      $('chartMessage'),
      backdrop
        ? state === 'connecting'
          ? 'Showing ' + backdrop + ' · Switching to ' + frame
          : frame + ' unavailable · Showing ' + backdrop
        : state === 'connecting'
          ? 'Loading chart…'
          : state === 'offline'
            ? 'Chart unavailable'
            : '',
    )
    const label = {
      live: 'Live',
      snapshot: 'Cached prices',
      connecting: 'Connecting',
      offline: 'Offline',
    }[state]
    feed.title = label + ' · Market data'
    feed.setAttribute('aria-label', 'Market data · ' + label)
  }

  if (watchPanel.open) watchlist.updateRows()
  if (dialog.open) watchlist.updateMatches()
  ticket.poll()
}
function select(
  s: Ticker,
  f = frame,
  count?: number,
  period: Period | '' = '',
  following = false,
  time?: number,
) {
  if (!following && !period && s === chart.sym && f === chart.frame) {
    // Repeating the current choice may retry an offline read. Leave the
    // original viewport intact while its history is on the way.
    if (!chart.bars.length && !market.pending.has(market.key)) refreshMarket()
    return void dismiss(watchPanel)
  }
  if (chart.room && !following) {
    if (!chart.room.owner) {
      dismiss(watchPanel)
      return toast('The host chooses the room chart')
    }
    chart.room.view(s, f)
  }
  if (!following || chart.room) revealShared = undefined
  range = period
  selectionStart = performance.now()
  const switched = s !== symbol
  if (!chart.room && (switched || following)) leaveShared()

  symbol = s
  frame = f
  dropdown('pair', s)
  $('pair').setAttribute('aria-label', s + ' · Select market')
  $('pair').title = assetName(s)
  setText($('priceNote'), nameParts(s)[1] ?? '')
  if (switched) {
    ticket.switchMarket(s)
    summaryKey = ''
    $('price').textContent = ''
    document.title = s + ' · ' + brand
    for (const id of ['change', 'high', 'low', 'volume']) setText($(id), '')
  }
  if (switched && !following && !chart.room && !period) chart.changeMarket(s)
  else if (!switched && !following && !period && chart.frame && chart.frame !== f) chart.changeInterval()
  else chart.reset(count)
  chart.setTool('cross')
  market.select(s, f, time ?? chart.restoringTime)
  chart.room?.lines()
  paintControls()
  dismiss(watchPanel)
}
let preferenceTimer: ReturnType<typeof setTimeout>
function paintControls() {
  for (const [id, value] of [
    ['intervals', frame],
    ['ranges', range],
  ])
    for (const b of $(id).children) active(b, b.textContent === value)
  dropdown('interval', frame)
  $('interval').setAttribute('aria-label', 'Interval · ' + intervalNames[frame])
  dropdown('type', chartStyles[settings.type])
  watchlist.updateStar()
  active($('log'), settings.log)
  remember()
}
function remember() {
  clearTimeout(preferenceTimer)
  preferenceTimer = setTimeout(() => {
    save('options', { ...settings, ...ownLook })
    if (chart.room) return
    if (ownLook) return void keepShared()
    save('symbol', symbol)
    save('frame', frame)
  }, 200)
}
// A shared chart lives in its address, so a reload keeps whatever this person added to it.
async function keepShared() {
  const { shareChart } = await loadLinks()
  if (ownLook && !chart.room && chart.bars.length && !chart.awaitingProjection && !revealShared)
    history.replaceState(history.state, '', shareChart(chart).link)
}
function openShared({ look, lines, view }: Snapshot) {
  ownLook = { type: settings.type, log: settings.log, enabled: settings.enabled }
  Object.assign(settings, look)
  chart.share(lines)
  if (view)
    revealShared = () => {
      const [oldest] = market.bars[0]
      // Older candles may still be on their way. Show what there is once they aren't.
      if (oldest > view.from && (oldest >= view.to || market.pending.has(market.key))) return false
      chart.open(view)
      return true
    }
  $('sharedChart').hidden = false
  paintControls()
  schedule()
}
function leaveShared() {
  if (!ownLook) return
  Object.assign(settings, ownLook)
  ownLook = revealShared = undefined
  chart.share()
  $('sharedChart').hidden = true
  if (chartAddress(location.pathname)) history.replaceState(history.state, '', '/app')
}
on('ownChart', () => {
  leaveShared()
  $('chartTab').click()
  schedule()
})
function buttons<K extends Frame | Period>(
  id: string,
  entries: K[],
  fn: (v: K) => void,
  interval: (v: K) => Frame,
) {
  const controls = $(id).querySelectorAll('button')
  entries.forEach((v, i) => {
    const b = controls[i]
    b.title = id === 'ranges' ? (v === 'All' ? 'All available history' : 'Show ' + v) : v + ' candles'
    b.onclick = () => fn(v)
    anticipate(b, market, { frame: interval(v) })
  })
}
const intervalNames = {
  '1m': '1 minute',
  '5m': '5 minutes',
  '15m': '15 minutes',
  '1h': '1 hour',
  '4h': '4 hours',
  '1D': '1 day',
  '1W': '1 week',
}
let alternate: Frame = frame === '5m' ? '1h' : '5m'
function changeInterval(v: Frame) {
  if (v !== frame && !chart.room) alternate = frame
  select(symbol, v)
}
buttons('intervals', frameKeys, changeInterval, (v) => v)
on('interval', () => {
  // Touch has no hover. Use the time spent choosing to warm one likely return.
  if (!chart.room) void market.warm(symbol, alternate, true)
  choice(
    'Interval',
    frameKeys.map((k) => [k, intervalNames[k], '', k === frame]),
    (k) => {
      changeInterval(k)
      close()
    },
  )
  for (const button of dialog.querySelectorAll<HTMLButtonElement>('button[data-id]'))
    if (isFrame(button.dataset.id)) anticipate(button, market, { frame: button.dataset.id })
})
buttons(
  'ranges',
  keys(periods),
  (v) => select(symbol, periods[v][0], periods[v][1], v),
  (v) => periods[v][0],
)
on('return', () => chart.goLatest())
on('chartTab', () => {
  revealShared = undefined
  range = ''
  chart.home()
  paintControls()
})
on('type', () =>
  choice(
    'Chart style',
    keys(chartStyles).map((k) => [k, chartStyles[k], '', settings.type === k]),
    (k) => {
      chart.unpin()
      settings.type = k
      paintControls()
      chart.render()
      close()
    },
  ),
)
function indicators() {
  const intraday = frames[frame] < daySeconds
  choice(
    'Indicators',
    keys(studies).map((k) => [
      k,
      studies[k][0],
      k === 'vwap' && !intraday ? 'Available on intraday charts' : studies[k][2],
      settings.enabled.includes(k),
      k === 'vwap' && !intraday,
    ]),
    (k) => {
      settings.enabled = toggle(settings.enabled, k)
      paintControls()
      schedule()
    },
    true,
  )
}
on('indicators', indicators)
function focus() {
  body.classList.toggle('focus')
  html('expand', icon(body.classList.contains('focus') ? 'reduce' : 'expand'))
}
on('expand', focus)
on('auto', () => {
  chart.autoScale()
  clock()
})
on('log', () => {
  settings.log = !settings.log
  paintControls()
  chart.render()
})
function clearDrawings() {
  if (chart.hidden) return toast('Show drawings before clearing them')
  if (!chart.drawings.length) return toast('No drawings on this chart')
  const selectedSymbol = chart.sym
  const room = chart.room
  const title = room
    ? 'Clear everyone’s ' + selectedSymbol + ' drawings?'
    : 'Clear ' + selectedSymbol + ' drawings?'
  confirmAction(title, 'Keep drawings', 'Clear all', (confirmed) => {
    if (confirmed && chart.sym === selectedSymbol && chart.room === room) chart.remove(true)
    close()
  })
}
const modes = $('tools').querySelectorAll<HTMLButtonElement>('button[value]')
selectTool(chart.tool)
for (const button of modes)
  button.onclick = () => {
    if (chart.hidden && button.value !== 'cross') toggleDrawings()
    chart.setTool(button.value as Tool)
  }
function selectTool(key: Tool) {
  for (const button of modes) active(button, button.value === key)
}
active($('t-magnet'), chart.snap)
on('t-magnet', () => {
  chart.snap = !chart.snap
  active($('t-magnet'), chart.snap)
  save('snap', chart.snap)
  chart.hover()
  toast(chart.snap ? 'Snap to prices on' : 'Snap to prices off')
})
function toggleDrawings() {
  chart.hidden = !chart.hidden
  if (chart.hidden) chart.setTool('cross')
  html('t-eye', icon(chart.hidden ? 'hide' : 'eye'))
  chart.updateDrawings()
  chart.room?.redraw()
}
function editDrawing(redo: boolean) {
  chart.unpin()
  if (chart.hidden) return toast('Show drawings before editing them')
  if (redo) chart.redo()
  else chart.remove()
}
on('t-eye', toggleDrawings)
on('t-undo', () => editDrawing(false))
on('t-redo', () => editDrawing(true))
on('t-trash', clearDrawings)
function refreshMarket() {
  market.load(symbol, frame, true)
  if (frame !== '15m') market.load(symbol, '15m', true)
  market.reconnect()
  clock()
}
on('reloadChart', refreshMarket)
const facts = (list: readonly (readonly [string, string])[], tag = 'span') =>
  rows(list, ([label, value]) => `<div class="between">${label}<${tag}>${value}</${tag}></div>`)
on('feed', () => {
  const { name, stock } = assets[symbol]
  const q = market.quotes[symbol]
  const t = q?.tickTime || q?.updated
  const candle = market.bars.at(-1)?.[0]
  modal(
    'Market data',
    facts([
      ['Market', name],
      ['Priced in', 'USDC, counted as $1'],
      ['Live prices', 'One Solana pool, via Helius'],
      ['Candles and volume', 'Every Solana pool, via Birdeye'],
      ...(stock ? ([['Adjusted for', 'Dividends and splits']] as const) : []),
      ['Last price', t ? fullTime(t / 1000) + ' UTC' : market.bars.length ? 'Saved' : 'Waiting'],
      ...(candle ? ([['Latest candle', fullTime(candle) + ' UTC']] as const) : []),
    ]) +
      '<p>The latest price and the candles can differ a little, because they come from different trades.</p><button id="retry" class="primary">Refresh data</button>',
  )
  on('retry', () => {
    refreshMarket()
    close()
  })
})
const hasFeedback = !!pageSetting('feedback')
$('feedback').hidden = !hasFeedback
on('feedback', openFeedback)
followKeyboard()
on('settings', () => {
  choice(
    'Settings',
    [
      [
        'trades',
        'Show my trades',
        paperOnly
          ? 'Your private paper trade history.'
          : 'Paper trades, or live ones from this visit. Only you see these.',
        settings.trades,
      ],
      ['grid', 'Grid lines', '', settings.grid],
      ['log', 'Logarithmic price scale', '', settings.log],
      ['default', 'Reset chart defaults', 'Restores candles, EMA 21 and volume.'],
    ],
    (k) => {
      if (k === 'default') {
        revealShared = undefined
        Object.assign(settings, defaults)
        chart.home()
        range = ''
      } else settings[k] = !settings[k]
      paintControls()
      if (k === 'trades' || k === 'default') chart.refreshTrades()
      else chart.render()
      schedule()
      if (k === 'default') close()
    },
    true,
  )
  const links = ['terms', 'privacy', 'risks']
    .map((name) => `<a href="/${name}" target="_blank">${name}</a>`)
    .join('')
  const write = hasFeedback ? item('Send feedback', 'Ideas, bugs, anything.', 'id="sendFeedback"') : ''
  $('content').insertAdjacentHTML('beforeend', `${write}<p class="legal">${links}</p>`)
  if (write) on('sendFeedback', openFeedback)
})
const commands: Record<string, string> = {
  d: 'draw',
  w: 'markets',
  b: 'buyNow',
  s: 'sellNow',
  '/': 'search',
  i: 'indicators',
  f: 'expand',
  a: 'alerts',
}
on('help', () =>
  modal(
    'Keyboard shortcuts',
    facts(
      [
        ['Search markets', modifier + ' K or /'],
        ['Indicators', 'I'],
        ['Price alert', 'A'],
        ['Buy or sell', 'B / S'],
        ['Watchlist', 'W'],
        ['Drawing tools', 'D'],
        ['Focus mode', 'F'],
        ['Time intervals', '1 – 7'],
        ['Zoom', '+ / −'],
        ['Reset view', '0'],
        ['Pin price', 'Click or hold on touch'],
        ['Inspect candles', 'Focus chart, then ← / →'],
        ['Adjust pinned price', '↑ / ↓ (Shift ×10)'],
        ['Read candle', 'Enter'],
        ['Adjust a drawing', 'Drag an endpoint'],
        ['Alert or prepare order', 'Pin a price'],
        ['Free placement', 'Hold Alt / Option'],
        ['Undo drawing', modifier + ' Z'],
        ['Redo private drawing', modifier + ' Shift Z'],
        ['Exit tool or focus', 'Esc'],
      ],
      'kbd',
    ),
  ),
)
addEventListener('pointerdown', () => (document.documentElement.dataset.input = 'pointer'), true)
addEventListener('keydown', () => delete document.documentElement.dataset.input, true)
document.addEventListener('keydown', (e) => {
  if (
    dialog.open ||
    tradePanel.open ||
    watchPanel.open ||
    (e.target instanceof Element && e.target.closest('input, #roomPanel'))
  )
    return
  const k = e.key.toLowerCase()
  if (e.metaKey || e.ctrlKey) {
    if (k === 'k' && !e.shiftKey) {
      e.preventDefault()
      watchlist.markets()
    }
    if (k === 'z' || (e.ctrlKey && k === 'y')) {
      e.preventDefault()
      editDrawing(e.shiftKey || k === 'y')
    }
    return
  }
  if (e.altKey || e.isComposing) return
  if (k === 'escape') {
    if (chart.pinned) chart.unpin()
    else if (chart.tool !== 'cross' || chart.selection) chart.setTool('cross')
    else if (!$('tools').inert) drawingTools(false)
    else if (body.classList.contains('focus')) focus()
  }
  if (k === '+' || k === '=') chart.glideZoom(0.82)
  if (k === '-') chart.glideZoom(1.2)
  if (k === '0') $('chartTab').click()
  const interval = frameKeys[Number(k) - 1]
  if (interval || Object.hasOwn(commands, k)) {
    e.preventDefault()
    if (interval) changeInterval(interval)
    else $(commands[k]).click()
  }
})
const loadLinks = () => import('./chart/location.ts')
async function openChartLink() {
  const token = linkedChart()
  const text = chartAddress(location.pathname)?.snapshot
  const links = await loadLinks().catch(() => null)
  if (chart.room || token !== linkedChart()) return false
  if (!links) return notify('Chart link unavailable. Reload to retry.')
  const target = links.parseChart(token!)
  const shared = text && target ? links.readSnapshot(target.symbol, text) : undefined
  const address = location.pathname
  history.replaceState(history.state, '', '/app')
  if (!target || (text && !shared)) return notify('Invalid chart link.')
  if (
    tradePanel.open ||
    dialog.open ||
    watchPanel.open ||
    chart.points.length ||
    chart.selection?.moving
  )
    return notify('Finish your current action before opening a chart link.')
  const pin = 'time' in target ? target : undefined
  select(target.symbol, target.frame, undefined, '', true, pin?.time ?? shared?.view?.from)
  if (shared) {
    openShared(shared)
    history.replaceState(history.state, '', address)
  }
  // A pinned candle says exactly where to look.
  if (pin) revealShared = () => links.revealLocation(chart, pin, false)
  return true
}
const sent = sentChart()
if (sent) market.hold(firstChart.symbol, firstChart.frame, sent, sent.updated)
if (linkedChart() === undefined || !(await openChartLink())) select(symbol, frame)
market.start(watchlist.visible)
if (entry.searchParams.get('alerts') === '1' && !entry.hash.startsWith(roomHash)) {
  const url = new URL(location.href)
  url.searchParams.delete('alerts')
  history.replaceState(history.state, '', url)
  void ticket.alertAt(undefined, true)
}
const straightToLive = entry.searchParams.has('live')
const straightToLimits = entry.searchParams.has('limits')
if (straightToLive || straightToLimits) history.replaceState(history.state, '', '/app')
ticket.resumeMode(straightToLive)
if (straightToLimits) void ticket.showLiveLimits()
setInterval(clock, 1000)

const share = $('share')
const newRoom = $('newRoom')
const loadShare = () => import('./ui/share.ts')
const roomContext: RoomContext = {
  chart,
  draft: ticket.sharedDraft,
  select: (s, f) => select(s, f, undefined, '', true),
  tools: drawingTools,
}
async function openShare() {
  if (chart.room) return chart.room.toggle()
  // Disabling the button would drop the keyboard's place on it.
  if (share.ariaBusy) return
  share.ariaBusy = 'true'
  try {
    const { open } = await loadShare()
    await open(roomContext)
  } catch {
    toast('Sharing unavailable. Try again.')
  } finally {
    share.ariaBusy = null
  }
}
share.onclick = openShare
const warmShare = () => loadShare().catch(() => {})
for (const button of [share, newRoom]) {
  button.addEventListener('pointerenter', warmShare, { once: true })
  button.addEventListener('focus', warmShare, { once: true })
}
newRoom.hidden = !pageSetting('locked-rooms')
async function openRoom({ currentTarget }: MouseEvent) {
  try {
    const { startRoom } = await loadShare()
    await startRoom(
      roomContext,
      currentTarget as HTMLButtonElement,
      (text, failed) => failed && notify(text),
    )
  } catch {
    toast('Rooms unavailable. Try again.')
  }
}
newRoom.onclick = openRoom
// The header has no room for this on a phone.
$('sharedRoom').hidden = newRoom.hidden
$('sharedRoom').onclick = openRoom
function handleInvite() {
  if (chart.room) {
    history.replaceState(null, '', roomHash + chart.room.key)
    notify('Leave this room before opening another link.')
  } else if (location.hash.startsWith(roomHash)) openShare()
  else if (linkedChart() !== undefined) openChartLink()
}
window.addEventListener('hashchange', handleInvite)
if (location.hash.startsWith(roomHash)) handleInvite()
else if (entry.searchParams.has('share')) {
  history.replaceState(history.state, '', '/app')
  openShare()
}

// A release replaces every script. Fetch the on-demand ones once the page settles, so alerts, sharing
// and the rest still open in a tab that outlives this release.
function keepScripts() {
  if (navigator.connection?.saveData) return
  const later = document.querySelector<HTMLMetaElement>('meta[name="wyklo-later"]')?.content
  for (const href of later?.split(' ') ?? []) {
    const link = document.createElement('link')
    link.rel = 'modulepreload'
    link.href = href
    document.head.append(link)
  }
}
const settle = () => setTimeout(keepScripts, 1000)
if (document.readyState === 'complete') settle()
else window.addEventListener('load', settle, { once: true })
