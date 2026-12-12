import { drawingModes } from './protocol.js'
import { orderKeypad } from './keypad.js'
import { assets, dollarCents } from './assets.js'
import { Market, windowStart, fresh } from './market.js'
import { Chart } from './chart.js'
import { icon, initIcons } from './icons.js'
import {
  symbols,
  frames,
  periods,
  studies,
  price,
  percent,
  money,
  paperSize,
  tradeValue,
  compact,
  read,
  save,
  val,
  newAccount,
  available,
  place,
  settle,
} from './core.js'
import { $, on, html, setText, active, rows, dropdown } from './dom.js'
import { dialog, tradePanel, watchPanel, choice, item, modal, dismiss, close, toast } from './dialogs.js'
const tone = (v) => (v >= 0 ? 'positive' : 'negative')
const change = (q) => 100 * (q.price / q.open - 1)
const toggle = (items, key) => (items.includes(key) ? items.filter((k) => k !== key) : [...items, key])
const body = document.body
const brand = $('home').textContent
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('search').querySelector('kbd').textContent = 'Ctrl K'
function watchlist() {
  for (const s of watch) {
    market.load(s, '15m')
    if (frame !== '15m' && !navigator.connection?.saveData) market.warm(s, frame)
  }
  if (!$('rows').childElementCount) rebuildRows()
  updateRows()
  watchPanel.showModal()
}
const selectField = orderKeypad(tradePanel, $('keypad'), $('amount'), $('limit'))
function order(isBuy) {
  selectSide(isBuy)
  tradePanel.showModal()
  if (!pricing)
    loadPrices()
      .then(resumeQuote)
      .catch(() => toast('Estimates unavailable. Try again.'))
  else if (!paper) resumeQuote()
  tradePanel.scrollTop = 0
  focusAmount()
}
for (const id of ['buyNow', 'mobileBuy']) on(id, () => order(true))
for (const id of ['sellNow', 'mobileSell']) on(id, () => order(false))
on('markets', watchlist)
on('mobileWatch', watchlist)
function drawingTools(open) {
  if (open && chart.room && !chart.room.allowed) return toast('Ask the host for drawing access')
  $('tools').inert = !open
  $('draw').setAttribute('aria-expanded', String(open))
  active($('draw'), open)
  if (!open) chart.setTool('cross')
}
on('draw', () => drawingTools($('tools').inert))
const defaults = { trades: false, enabled: ['slow', 'volume'], type: 'candles', log: false, grid: true }
const settings = { ...defaults, ...read('options', {}) }
let symbol = read('symbol', 'SOL'),
  frame = read('frame', '15m'),
  range = '',
  watch = read('watch', symbols.slice(0, 5))
let account = read('account', newAccount()),
  buy = true,
  limit = false,
  dirty = false,
  paper = true
initIcons()
let selectionStart
function fillsChanged() {
  if (settings.trades) chart.refreshTrades()
}
function filled(trade, room = chart.room) {
  fillsChanged()
  if (room === chart.room) room?.shareTrade(trade)
}
const chart = new Chart(settings, {
  trades() {
    const shared = chart.room?.trades || []
    if (!settings.trades) return shared
    const own = paper
      ? account.history.map((o) => ({ ...o, paper: true, dollars: tradeValue(o) }))
      : live?.history() || []
    return own.concat(shared)
  },
  paint: () => {
    if (preview) pricing.project(chart)
    if (selectionStart === undefined) return
    performance.clearMeasures('market-paint')
    performance.measure('market-paint', { start: selectionStart, end: performance.now() })
    selectionStart = undefined
  },
  tool: selectTool,
  custom: () => {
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
    $('annotation').focus()
    on('add', () => {
      const text = $('annotation').value.trim()
      if (text) done(text)
      close()
    })
    $('annotation').onkeydown = (e) => {
      if (e.key === 'Enter') $('add').click()
    }
  },
})
const market = new Market(schedule, checkTick)
const quote = (s) => market.quotes[s]
let summaryKey = ''
function schedule() {
  const bars = market.bars
  if (range && bars.length) {
    chart.count =
      range === 'All' ? bars.length : bars.length - windowStart(bars, periods[range][1] * frames[frame])
  }
  chart.setData(symbol, frame, bars)
  if (frame === '1m' && settings.enabled.includes('vwap')) market.extendSession()
  if (dirty) return
  dirty = true
  requestAnimationFrame(() => {
    dirty = false
    const q = quote(symbol)
    const key = q && [symbol, q.price, q.open, q.volume, q.high, q.low].join()
    if (q && summaryKey !== key) {
      summaryKey = key
      const last = price(symbol, q.price)
      setText($('price'), last)
      showChange($('change'), change(q))
      setText($('high'), price(symbol, q.high))
      setText($('low'), price(symbol, q.low))
      setText($('volume'), '$' + compact(q.volume))
      const title = `${last} ${symbol} · ${brand}`
      if (document.title !== title) document.title = title
    }
    if (watchPanel.open) updateRows()
    if (tradePanel.open && !(paper && preview)) ticket()
    clock()
  })
}
function showChange(el, pct) {
  setText(el, percent(pct))
  const color = tone(pct)
  if (el.className !== color) el.className = color
}
function isFresh(t) {
  return Date.now() - t < 90000
}
function clock() {
  if (document.hidden) return
  setText($('time'), new Date().toISOString().slice(11, 16) + ' UTC')
  const q = quote(symbol),
    ok = isFresh(market.current?.updated) && isFresh(q?.tickTime || q?.updated)
  $('feed').classList.toggle('online', ok)
  setText($('status'), ok ? 'Live' : market.bars.length ? 'Snapshot' : 'Connecting')

  alerts?.poll(market)
  active($('auto'), chart.scale === 1 && !chart.panY)
}
function select(s, f = frame, count, period = '', following = false) {
  if (chart.room && !following) {
    if (!chart.room.owner) {
      dismiss(watchPanel)
      return toast('The host chooses the room chart')
    }
    chart.room.view(s, f)
  }
  range = period
  selectionStart = performance.now()
  const switched = s !== symbol

  symbol = s
  frame = f
  dropdown('pair', s)
  $('pair').setAttribute('aria-label', s + ' · Select market')
  $('pair').title = assets[s].name
  if (switched) {
    summaryKey = ''
    clearQuote()
    fraction = 0
    $('amount').value = ''
    $('limit').value = ''
    $('price').textContent = '—'
    for (const id of ['change', 'high', 'low', 'volume']) setText($(id), '')
    if (limit) $('limit').value = quote(s)?.price.toFixed(assets[s].digits) || ''
  }
  chart.reset(count)
  chart.setTool('cross')
  market.select(s, f)
  chart.room?.lines()
  paintControls()
  dismiss(watchPanel)
}
let preferenceTimer
function paintControls() {
  for (const [id, value] of [
    ['intervals', frame],
    ['ranges', range],
  ])
    for (const b of $(id).children) active(b, b.textContent === value)
  dropdown('interval', frame)
  $('interval').setAttribute('aria-label', 'Interval · ' + intervalNames[frame])
  dropdown('type', chartStyles[settings.type])
  const star = $('star'),
    watched = watch.includes(symbol)
  star.classList.toggle('on', watched)
  star.setAttribute('aria-pressed', watched)
  star.title = watched ? 'Remove from watchlist' : 'Add to watchlist'
  active($('log'), settings.log)
  clearTimeout(preferenceTimer)
  preferenceTimer = setTimeout(() => {
    save('options', settings)
    if (!chart.room) {
      save('symbol', symbol)
      save('frame', frame)
    }
  }, 200)
}
function buttons(id, entries, fn) {
  for (const v of Object.keys(entries)) {
    const b = document.createElement('button')
    b.textContent = v
    b.title = id === 'ranges' ? (v === 'All' ? 'All available history' : 'Show ' + v) : v + ' candles'
    b.onclick = () => fn(v)
    const anticipate = () => market.warm(symbol, id === 'ranges' ? periods[v][0] : v)
    b.onpointerenter = b.onfocus = anticipate
    $(id).append(b)
  }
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
const chartStyles = { candles: 'Candles', line: 'Line', area: 'Area' }
const changeInterval = (v) => select(symbol, v)
buttons('intervals', frames, changeInterval)
on('interval', () => {
  if (!navigator.connection?.saveData) for (const f in frames) market.warm(symbol, f)
  choice(
    'Interval',
    Object.keys(frames).map((k) => [k, intervalNames[k], '', k === frame]),
    (k) => {
      changeInterval(k)
      close()
    },
  )
})
buttons('ranges', periods, (v) => select(symbol, ...periods[v], v))
html('star', icon('star'))
function spark(s, q, bars) {
  const v = bars.slice(windowStart(bars)).map((b) => b[4]),
    color = change(q) >= 0 ? 'var(--up)' : 'var(--down)'
  v[v.length - 1] = q.price
  const lo = Math.min(...v),
    spread = Math.max(...v) - lo || 1
  const d = rows(v, (p, i) => {
    const x = ((100 * i) / Math.max(1, v.length - 1)).toFixed(1)
    const y = (28 - (24 * (p - lo)) / spread).toFixed(1)
    return `${i ? 'L' : 'M'}${x} ${y}`
  })
  return `<svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="g${s}" x2="0" y2="1">
      <stop stop-color="${color}" stop-opacity=".23"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${d} V34H0Z" fill="url(#g${s})"/>
    <path d="${d}" stroke="${color}" fill="none" stroke-width="1.3" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
  </svg>`
}
function rebuildRows() {
  html(
    'rows',
    rows(
      watch,
      (s) => `<button id="watch${s}" title="${assets[s].name}" class="watchrow">
    <span>${s}</span><span></span><span>—</span><span>—</span></button>`,
    ) || '<button class="minor" id="empty">Add a market</button>',
  )
  if (!watch.length) on('empty', () => markets(true))
  watch.forEach((s) => {
    $('watch' + s).onpointerenter = () => market.warm(s, frame)
    on('watch' + s, () => select(s))
  })
}
function updateRows() {
  for (const s of watch) {
    const row = $('watch' + s),
      q = quote(s)
    row.classList.toggle('selected', s === symbol)
    if (!q) continue
    const [, graph, last, pct] = row.children
    const delta = change(q)
    const history = market.cache.get(s + '15m')
    const version = String(history?.updated) + tone(delta)
    if (history && graph.dataset.v !== version) {
      graph.innerHTML = spark(s, q, history.bars)
      graph.dataset.v = version
    }
    setText(last, price(s, q.price))
    showChange(pct, delta)
    last.style.fontSize = last.textContent.length > 10 ? '11px' : ''
  }
}
function toggleWatch(s) {
  watch = toggle(watch, s)
  save('watch', watch)
  html('rows', '')
  if (watchPanel.open) {
    if (watch.includes(s)) market.load(s, '15m')
    rebuildRows()
    updateRows()
  }
  paintControls()
}
function markets(edit = false) {
  modal(
    edit ? 'Edit watchlist' : 'Markets',
    `<label class="field">${icon('search')}<input id="filter"  aria-label="Search markets" placeholder="Search by name or symbol" autocomplete="off"></label><div id="matches" class="list"></div>`,
  )
  const filter = $('filter'),
    matches = $('matches')
  let index = -1
  function show() {
    index = -1
    const query = filter.value.trim().toLowerCase()
    const allowed = symbols.filter((s) =>
      `${s} ${assets[s].name} ${assets[s].mint}`.toLowerCase().includes(query),
    )
    html(
      'matches',
      rows(allowed, (s) => {
        const q = quote(s)
        const right = edit
          ? `<span class="${watch.includes(s) ? 'on' : ''}">${icon('star')}</span>`
          : q
            ? `<span style="text-align:right">${price(s, q.price)}<small class="${tone(change(q))}">${percent(change(q))}</small></span>`
            : ''
        return item(s, assets[s].name, `data-symbol="${s}"`, right)
      }) || '<p>No matching markets</p>',
    )
  }
  matches.onclick = (e) => {
    const s = e.target.closest('button')?.dataset.symbol
    if (!s) return
    if (edit) {
      toggleWatch(s)
      show()
    } else {
      close()
      select(s)
    }
  }
  show()
  filter.oninput = show
  filter.onkeydown = (e) => {
    const results = matches.querySelectorAll('button')
    if (!results.length) return
    if (e.key === 'Enter') results[Math.max(index, 0)]?.click()
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      index =
        e.key === 'ArrowDown'
          ? (index + 1) % results.length
          : index <= 0
            ? results.length - 1
            : index - 1
      results.forEach((el, i) => active(el, i === index))
      results[index].scrollIntoView({ block: 'nearest' })
    }
  }
  if (!edit && !$('amount').readOnly) filter.focus()
}
for (const id of ['search', 'pair']) on(id, () => markets())
on('manage', () => markets(true))
on('star', () => toggleWatch(symbol))
on('home', () => select('SOL', '15m'))
for (const id of ['chartTab', 'return'])
  on(id, () => {
    range = ''
    chart.reset()
    paintControls()
  })
on('type', () =>
  choice(
    'Chart style',
    Object.entries(chartStyles).map(([k, label]) => [k, label, '', settings.type === k]),
    (k) => {
      settings.type = k
      paintControls()
      chart.render()
      close()
    },
  ),
)
function indicators() {
  choice(
    'Indicators',
    Object.entries(studies).map(([k, [name, col, hint]]) => [
      k,
      name,
      k === 'vwap' && frames[frame] >= 86400 ? 'Available on intraday charts' : hint,
      settings.enabled.includes(k),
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
  chart.scale = 1
  chart.panY = 0
  chart.render()
  clock()
})
on('log', () => {
  settings.log = !settings.log
  paintControls()
  chart.render()
})
function clearDrawings() {
  if (!chart.drawings.length) return toast('No drawings on this chart')
  choice(
    `Clear ${symbol} drawings?`,
    [
      [1, 'Clear all'],
      [0, 'Keep drawings'],
    ],
    (k) => {
      if (+k) chart.remove(true)
      close()
    },
  )
}
function selectTool(key) {
  for (const k in drawingModes) active($('t-' + k), key === k)
}
function tool(key, title, action) {
  const divider = ['trend', 'magnet', 'undo'].includes(key) ? '<div class="divider"></div>' : ''
  $('tools').insertAdjacentHTML(
    'beforeend',
    `${divider}<button id="t-${key}" title="${title}" aria-label="${title}">${icon(key)}</button>`,
  )
  on('t-' + key, action)
}
for (const key in drawingModes) tool(key, drawingModes[key], () => chart.setTool(key))
tool('magnet', 'Snap to candles', () => {
  chart.snap = !chart.snap
  active($('t-magnet'), chart.snap)
})
tool('eye', 'Show or hide drawings', () => {
  chart.hidden = !chart.hidden
  html('t-eye', icon(chart.hidden ? 'hide' : 'eye'))
  chart.updateDrawings()
  chart.room?.redraw()
})
tool('undo', 'Undo drawing', () => chart.remove())
tool('trash', 'Clear drawings', clearDrawings)
const decimalText = (input) => input.value.replace(/\.$/, '')
let live, recovery, pricing
const loadPrices = async () => (pricing ??= await import('./size.js'))
async function loadTrading() {
  try {
    const [trading] = await Promise.all([import('./live.js'), loadPrices()])
    live = trading
    return live
  } catch {
    toast('Could not load live trading. Refresh and try again.')
  }
}
function livePortfolio() {
  live.portfolio({
    paper: paperPortfolio,
    changed: fillsChanged,
    mark: (s) => fresh(s === 'USD' ? market.cash : quote(s)),
  })
}
const solPrice = () => fresh(quote('SOL'))
function buildOrder() {
  const fixed =
    paper && fraction && !buy
      ? pricing.holdingUnits(symbol, available(account, symbol) * fraction)
      : undefined
  return pricing.marketOrder(market, symbol, buy, decimalText($('amount')), fixed)
}
let fraction = 0
let stopQuote, preview
function clearQuote(handoff = false) {
  const prepared = stopQuote?.(handoff)
  stopQuote = preview = undefined
  pricing?.hide()
  return prepared
}
function updateQuote() {
  if (
    !pricing ||
    (!paper && !live) ||
    !tradePanel.open ||
    tradePanel.inert ||
    dialog.open ||
    document.hidden
  )
    return
  stopQuote = pricing.watchQuote(
    buildOrder,
    (q) => {
      preview = q
      ticket()
      pricing.display(chart, q, buy, paper)
    },
    paper ? undefined : live.connectedAddress,
    solPrice,
  )
}
tradePanel.addEventListener('close', () => clearQuote())
function resumeQuote() {
  if (!tradePanel.open) return
  recovery = !paper && live?.outstanding()
  refreshTicket()
}
window.addEventListener('storage', (e) => {
  if (e.key?.startsWith('wyklo:execution:') && !paper && tradePanel.open) {
    resetAmount()
    resumeQuote()
  }
})
dialog.addEventListener('close', resumeQuote)
document.addEventListener('visibilitychange', resumeQuote)
// Keep the ticket comparison and any percentage amount on the quote's mark.
const referencePrice = () => preview?.order.mark ?? quote(symbol)?.price
const paperPrice = () => (limit ? val(decimalText($('limit'))) : referencePrice())
const buyingPower = () => (buy ? available(account, 'USD') : available(account, symbol) * paperPrice())
function ticket() {
  const balance = paper ? buyingPower() : 0
  if (paper) {
    setText($('balance'), money(balance))
    if (fraction) {
      const value = (balance * fraction).toFixed(2)
      if ($('amount').value !== value) $('amount').value = value
    }
  }
  setText($('orderTitle'), assets[symbol].name.split(' · ')[0])
  setText($('orderPrice'), price(symbol, referencePrice()) + ' · ' + symbol)
  const action = (buy ? 'Buy ' : 'Sell ') + symbol
  const loading = !paper && !live
  if ($('submit').disabled !== loading) $('submit').disabled = loading
  const dollars = val(decimalText($('amount')))
  const session = !paper && !limit && live?.quick()
  const fast = session && dollars > 0 && dollars <= session.remaining
  if (!paper) {
    setText(
      $('liveHint'),
      recovery
        ? 'Previous order unconfirmed. Check it before trading.'
        : limit
          ? 'Runs for 7 days. Funds move to a custodial vault.'
          : session
            ? 'Quick trade · ' + money(session.remaining) + ' left · Wallet may prompt.'
            : 'Real funds. Check price and fees before signing.',
    )
  }
  const label = paper
    ? action
    : loading
      ? 'Loading…'
      : recovery
        ? 'Check previous order'
        : limit
          ? 'Review price trigger'
          : fast
            ? action + ' · ' + money(dollars)
            : 'Review ' + symbol + (buy ? ' purchase' : ' sale')
  setText($('submit'), label)
  if (limit && paper) {
    setText($('receiveLabel'), 'Remaining')
    setText($('get'), money(Math.max(0, balance - dollars)))
  }
  const count = account.orders.length
  $('orders').hidden = !paper || !count
  if (count) setText($('orders'), count + (count === 1 ? ' open order' : ' open orders'))
  return dollars
}
function preset(pct) {
  selectField($('amount'), true)
  fraction = pct / 100
  refreshTicket()
}
function focusAmount() {
  if (!$('amount').readOnly) $('amount').focus({ preventScroll: true })
}
function selectSide(isBuy) {
  if (tradePanel.open && buy === isBuy) return focusAmount()
  buy = isBuy
  active(buyButton, buy)
  active(sellButton, !buy)
  resetAmount()
  if (tradePanel.open) focusAmount()
}
const [buyButton, sellButton] = $('side').children
buyButton.onclick = () => selectSide(true)
sellButton.onclick = () => selectSide(false)
function resetAmount() {
  fraction = 0
  selectField($('amount'))
  $('amount').value = ''
  refreshTicket()
}
function refreshTicket() {
  clearQuote()
  $('orderError').hidden = true
  const dollars = ticket()
  $('orderTotal').hidden = !paper && (limit || !!recovery)
  $('estimateRow').hidden = $('difference').hidden = limit
  if (limit || recovery) return
  setText($('receiveLabel'), buy ? 'Est. value' : 'Est. proceeds')
  pricing?.display(chart, undefined, buy, paper, !!dollars)
  if (dollars) updateQuote()
}
function orderType(value) {
  limit = value === 'limit'
  const label = limit ? (paper ? 'Limit' : 'Price trigger') : 'Market'
  $('limitLabel').firstChild.data = paper ? 'Limit price' : 'Target'
  dropdown('kind', label)
  $('kind').setAttribute('aria-label', label + ' order type')
  $('limitLabel').hidden = !limit
  selectField($(limit ? 'limit' : 'amount'), true)
  if (limit) $('limit').value = paper ? quote(symbol)?.price.toFixed(assets[symbol].digits) || '' : ''
  refreshTicket()
}
on('kind', () =>
  choice(
    'Order type',
    [
      ['market', 'Market', 'Buy or sell at the current price.', !limit],
      paper
        ? ['limit', 'Limit', 'Set the price you want.', limit]
        : [
            'limit',
            'Price trigger',
            'Buy below or sell above a target. Runs with the app closed.',
            limit,
          ],
      ...(!paper && live
        ? [
            [
              'quick',
              live.quick() ? 'Turn off quick trade' : 'Quick trade',
              'Market orders with a 10-minute spending cap.',
            ],
            ['portfolio', 'Live portfolio', 'Balances, triggers and execution stats.'],
          ]
        : []),
    ],
    (k) => {
      if (k === 'portfolio') return livePortfolio()
      if (k === 'quick') {
        if (live.quick()) live.stopQuick()
        else {
          orderType('market')
          resetAmount()
          return live.quickSetup(fillsChanged)
        }
      } else if (limit !== (k === 'limit')) {
        live?.stopQuick()
        orderType(k)
      }
      close()
    },
  ),
)
$('amount').oninput = () => {
  fraction = 0
  refreshTicket()
}
$('limit').oninput = refreshTicket
for (const b of $('presets').children) b.onclick = () => preset(parseInt(b.textContent))
on('balance', () => preset(100))
function record() {
  if (!save('account', account)) toast('Browser storage unavailable. Changes are temporary.')
  ticket()
}
on('submit', () => {
  const input = decimalText($('amount'))
  const target = limit ? val(decimalText($('limit'))) : 0
  if (limit && !(target > 0 && Number.isFinite(target)) && (paper || !recovery)) {
    $('limit').focus()
    return toast('Enter a positive limit price')
  }
  try {
    const dollars = !paper && recovery ? 0 : Number(dollarCents(input)) / 100
    if (!paper) {
      if (!live || dialog.open) return
      const fast = !recovery && !limit && dollars <= live.quick()?.remaining
      const draft = { symbol, buy, dollars, prepared: clearQuote(true), recovery, target, fast }
      if (recovery) resetAmount()
      const room = chart.room || null
      return live.review(draft, {
        build: buildOrder,
        solPrice,
        clear: () => {
          if (!paper) {
            resetAmount()
            resumeQuote()
          }
        },
        filled: (trade) => filled(trade, room),
        changed: fillsChanged,
      })
    }
    if (preview && !pricing.current(preview)) {
      refreshTicket()
      return toast('Estimate expired. Check the new price.')
    }
    const amount = paperSize(account, symbol, buy, dollars, paperPrice(), fraction)
    const previous = account.history[0]
    const message = place(
      account,
      { symbol, amount, buy, limit: target },
      preview?.fill ?? quote(symbol)?.price,
    )
    if (previous !== account.history[0]) filled({ ...account.history[0], paper: true })
    resetAmount()
    record()
    dismiss(tradePanel)
    toast(message)
  } catch (e) {
    focusAmount()
    toast(e.message)
  }
})
const [paperButton, liveButton] = $('mode').children
paperButton.onclick = () => setMode(true)
liveButton.onclick = () => setMode(false)
liveButton.onpointerenter = () => {
  if (!live) loadTrading()
}
function setMode(isPaper) {
  if (paper === isPaper) return
  paper = isPaper
  recovery = undefined
  fillsChanged()
  active(paperButton, paper)
  active(liveButton, !paper)
  live?.stopQuick()
  for (const id of ['avail', 'presets']) $(id).hidden = !paper
  $('liveHint').hidden = paper
  // Clear the draft before any live quote can start.
  $('limit').value = ''
  resetAmount()
  if (limit) orderType('market')
  if (!paper) loadTrading().then(resumeQuote)
  focusAmount()
}
const orderDate = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
function portfolio() {
  if (!paper && live) return livePortfolio()
  paperPortfolio()
}
function paperPortfolio() {
  const holdings = Object.entries(account.funds)
    .filter(([, v]) => v > 0)
    .map(([s, v]) => (s === 'USD' ? ['Cash', v] : [s, v * quote(s)?.price]))
  const total = holdings.reduce((sum, [, value]) => sum + value, 0)
  const describe = (o) => `${o.buy ? 'Buy' : 'Sell'} ${o.symbol}<small>${money(tradeValue(o))}</small>`
  const summary = (left, right, action = '') =>
    `<div class="between"><span>${left}</span><span style="text-align:right">${right}</span>${action}</div>`
  const section = (title, data, render) => (data.length ? `<h3>${title}</h3>${rows(data, render)}` : '')
  const orders = section('Open orders', account.orders, (o, i) =>
    summary(
      describe(o),
      '@ ' + price(o.symbol, o.limit),
      `<button class="minor" id="cancel${i}">Cancel</button>`,
    ),
  )
  const history = section('Order history', account.history, (o) =>
    summary(describe(o), `@ ${price(o.symbol, o.mark)}<small>${orderDate.format(o.at)}</small>`),
  )
  modal(
    'Paper portfolio',
    `
    <div class="between"><p>Estimated value</p><button class="minor" id="openLive">Live portfolio</button></div><div class="total"><h2>${money(total)}</h2></div>
    ${rows(holdings, ([s, v]) => summary(s, money(v)))}
    ${orders}${history}
    <details><summary>How paper trading works</summary>
      <p>Market orders use the estimated fill when available, otherwise the displayed price, including saved prices. Simulated funds exclude network costs. Open limits reserve funds and are checked on fresh prices while this tab is active.</p>
      <button class="minor" id="reset">Reset paper account</button>
    </details>`,
  )
  const switcher = $('openLive')
  switcher.onclick = async () => {
    if ((await loadTrading()) && switcher.isConnected && !dialog.inert) livePortfolio()
  }
  account.orders.forEach((order, i) =>
    on('cancel' + i, () => {
      account.orders = account.orders.filter((row) => row !== order)
      record()
      paperPortfolio()
    }),
  )
  on('reset', () =>
    choice(
      'Reset paper account?',
      [
        [0, 'Keep account'],
        [1, 'Clear orders and restore $10,000'],
      ],
      (v) => {
        if (+v) {
          account = newAccount()
          fillsChanged()
          record()
        }
        paperPortfolio()
      },
    ),
  )
}
for (const id of ['orders', 'portfolio', 'mobilePortfolio']) on(id, portfolio)
function checkTick(s, p) {
  const count = settle(account, s, p)
  if (count) {
    for (const trade of account.history.slice(0, count)) filled({ ...trade, paper: true })
    record()
    toast(s + ' paper limit filled')
    if (dialog.open && $('reset')) paperPortfolio()
  }
  alerts?.tick(s, p)
}
let alerts
async function loadAlerts() {
  try {
    return (alerts ??= await import('./alerts.js'))
  } catch {
    toast('Alerts unavailable. Try again.')
  }
}
if (read('alerts', []).length) loadAlerts()
on('alerts', async () => (await loadAlerts())?.open(symbol, quote(symbol)?.price))
on('proceedsAlert', async () => {
  const panel = await loadAlerts()
  if (!panel || !pricing.current(preview) || preview.order.buy) return
  panel.open(symbol, preview.value, preview.order)
  clearQuote()
})
on('feed', () => {
  const q = quote(symbol),
    t = q?.tickTime || q?.updated
  modal(
    'Market data',
    `<p>${assets[symbol].name}</p><p>Jupiter prices in USD. Chart times use UTC.</p>
    <p>${t ? 'Last quote received ' + new Date(t).toLocaleString() : 'Using saved prices.'}</p>
    <p>Latest chart candle begins ${market.bars.length ? new Date(market.bars.at(-1)[0] * 1000).toLocaleString() : '—'}.</p>
    <button id="retry" class="primary">Refresh data</button>`,
  )
  on('retry', () => {
    market.load(symbol, frame, true)
    market.poll()
    close()
  })
})
on('settings', () =>
  choice(
    'Chart settings',
    [
      [
        'trades',
        'Show my trades',
        'Paper history or live fills from this tab. Only you see these.',
        settings.trades,
      ],
      ['grid', 'Grid lines', '', settings.grid],
      ['log', 'Logarithmic price scale', '', settings.log],
      ['default', 'Reset chart defaults', 'Restores candles, EMA 21 and volume.'],
    ],
    (k) => {
      if (k === 'default') {
        Object.assign(settings, defaults)
        chart.reset()
        range = ''
      } else settings[k] = !settings[k]
      paintControls()
      if (k === 'trades' || k === 'default') chart.refreshTrades()
      else chart.render()
      schedule()
      if (k === 'default') close()
    },
    true,
  ),
)
const commands = {
  d: 'draw',
  w: 'markets',
  b: 'buyNow',
  s: 'sellNow',
  '/': 'search',
  i: 'indicators',
  f: 'expand',
  a: 'alerts',
}
const shortcuts = Object.keys(frames)
on('help', () =>
  modal(
    'Keyboard shortcuts',
    [
      ['Search markets', '⌘ K or /'],
      ['Indicators', 'I'],
      ['Price alert', 'A'],
      ['Buy or sell', 'B / S'],
      ['Watchlist', 'W'],
      ['Drawing tools', 'D'],
      ['Focus mode', 'F'],
      ['Time intervals', '1 – 7'],
      ['Zoom', '+ / −'],
      ['Reset view', '0'],
      ['Undo drawing', '⌘ Z'],
      ['Exit tool or focus', 'Esc'],
    ]
      .map(([a, b]) => '<div class="between">' + a + '<kbd>' + b + '</kbd></div>')
      .join(''),
  ),
)
document.addEventListener('keydown', (e) => {
  if (dialog.open || tradePanel.open || watchPanel.open || e.target.closest('input, #roomPanel')) return
  const k = e.key.toLowerCase()
  if (e.metaKey || e.ctrlKey) {
    if (k === 'k') {
      e.preventDefault()
      markets()
    }
    if (k === 'z') {
      e.preventDefault()
      chart.remove()
    }
    return
  }
  if (k === 'escape') {
    if (chart.tool !== 'cross') chart.setTool('cross')
    else if (!$('tools').inert) drawingTools(false)
    else if (body.classList.contains('focus')) focus()
  }
  if (k === '+' || k === '=') chart.zoom(0.82)
  if (k === '-') chart.zoom(1.2)
  if (k === '0') $('chartTab').click()
  const interval = shortcuts[k - 1]
  if (interval || Object.hasOwn(commands, k)) {
    e.preventDefault()
    if (interval) changeInterval(interval)
    else $(commands[k]).click()
  }
})
select(symbol, frame)
market.start(() => (watchPanel.open ? watch : []))
setInterval(clock, 1000)

const share = $('share')
const loadShare = () => import('./share.js')
async function openShare() {
  if (chart.room) return chart.room.toggle()
  if (share.disabled) return
  share.disabled = true
  try {
    const { open } = await loadShare()
    await open({ chart, select: (s, f) => select(s, f, undefined, '', true), tools: drawingTools })
  } catch {
    toast('Sharing unavailable. Try again.')
  } finally {
    share.disabled = false
  }
}
share.onclick = openShare
share.addEventListener('pointerenter', () => loadShare().catch(() => {}), { once: true })
function handleInvite() {
  if (chart.room) {
    history.replaceState(null, '', '#room=' + chart.room.key)
    toast('Leave this room before joining another')
  } else if (location.hash.startsWith('#room=')) openShare()
}
window.addEventListener('hashchange', handleInvite)
handleInvite()
