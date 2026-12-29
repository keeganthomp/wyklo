import { type Ticker, assets } from '../market/assets.ts'
import { fresh, type Market } from '../market/market.ts'
import { crossed, maxRemoteSales, type AlertRule } from '../shared/alert.ts'
import { closedAlerts } from '../shared/limits.ts'
import { storageKey } from '../shared/storage.ts'
import { val, money, number, price, shortDate } from '../shared/format.ts'
import { bindDecimal, decimalText, groupDecimal } from './decimal.ts'
import { $, active as press, hasKeyboard, on, pageSetting, rows, setText } from './dom.ts'
import { icon } from './icons.ts'
import { dialog, modal, close, notify, toast } from './dialogs.ts'
import { monitor } from './alert-sync.ts'
import { pushSupport } from './alert-push.ts'
import { AlertStore, type Hit } from './alert-book.ts'

interface Sale {
  amount: string
  expires: number
  value: number
}
const store = new AlertStore()
const background = monitor(store, renderDelivery, () => {
  if (visible()) showHistory(true)
  else panel.openHistory()
})
const ready = store.init().then(() => background.schedule(true))
// One sale quote at a time, in turn.
const quoteEveryMs = 20000
const checked = new Map<string, { at: number; value: number }>()
const clock = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})
let historyView = false
let next = 0
let index = 0
let pending: (() => void) | undefined
const visible = () =>
  dialog.open &&
  !dialog.inert &&
  !!$('alertList') &&
  (dialog.dataset.view === 'price' || dialog.dataset.view === 'proceeds')
const format = (a: AlertRule, value: number) => (a.amount ? money(value) : price(a.s, value))

// Format the exact base units, including amounts larger than Number.MAX_SAFE_INTEGER.
function size(s: Ticker, amount: string) {
  const n = assets[s].decimals
  const text = amount.padStart(n + 1, '0')
  return (text.slice(0, -n) + '.' + text.slice(-n)).replace(/\.?0+$/, '') + ' ' + s
}
const title = (a: AlertRule) => (a.amount ? size(a.s, a.amount) + ' sale' : a.s)
const label = (a: AlertRule) => title(a) + (a.above ? ' rises to ' : ' falls to ') + format(a, a.target)
const past = (a: AlertRule) => title(a) + (a.above ? ' rose to ' : ' fell to ') + format(a, a.target)

function distance(target: number, value: number) {
  const percent = Math.abs(target / value - 1) * 100
  return number(percent, percent < 0.1 ? 2 : 1) + '%'
}

function observe(s: Ticker, value: number, amount?: string, sampled?: Set<string>) {
  if (document.hidden || !Number.isFinite(value) || value <= 0) return
  const now = Date.now()
  let ids: Set<string> | undefined
  for (const a of store.book.active) {
    if (a.s !== s || a.amount !== amount || (sampled && !sampled.has(a.id))) continue
    checked.set(a.id, { at: now, value })
    if (a.waiting !== crossed(a, value)) (ids ??= new Set()).add(a.id)
  }
  if (!ids) return
  void store.observe(ids, value, now).then((hits) => {
    if (!hits.length) return
    const reached = new Set(hits.map((h) => past(h.rule)))
    notify(reached.size > 1 ? reached.size + ' alerts triggered' : past(hits[0].rule), 6000)
  })
}

// Rotate by quantity, keeping the shared quote budget. Multiple thresholds for
// the same sale share a request and a late reply cannot fire a replacement.
async function reprice(market: Market, sale: AlertRule, ids: Set<string>) {
  try {
    const { saleValue } = await import('../trading/orders.ts')
    if (document.hidden || !sale.amount) return
    const value = await saleValue(market, { s: sale.s, amount: sale.amount, dollars: sale.target })
    if (value !== undefined) observe(sale.s, value, sale.amount, ids)
  } catch {
    // A price tick cannot substitute for a missing sale quote.
  }
}

function poll(market: Market) {
  if (document.hidden) return
  if (visible()) pending?.()
  if (!store.book.active.length || Date.now() < next) return
  const sales = new Map<string, AlertRule>()
  for (const a of store.book.active) if (a.amount) sales.set(a.s + ':' + a.amount, a)
  if (!sales.size) return
  next = Date.now() + quoteEveryMs
  const sale = [...sales.values()][index++ % sales.size]
  const ids = new Set(
    store.book.active.filter((a) => a.s === sale.s && a.amount === sale.amount).map((a) => a.id),
  )
  void reprice(market, sale, ids)
}

function ruleStatus(a: AlertRule) {
  if (a.waiting) return 'Waiting for a move ' + (a.above ? 'below' : 'above') + ' ' + format(a, a.target)
  const last = checked.get(a.id)
  if (!last) return a.amount ? 'Waiting for a sale quote' : 'Waiting for a fresh price'
  if (Date.now() - last.at > (a.amount ? quoteEveryMs * maxRemoteSales + 10000 : 15000))
    return 'Last checked ' + clock.format(last.at)
  return distance(a.target, last.value) + ' away'
}
function activeRow(a: AlertRule, i: number) {
  return `<div class="alertRow"><span><strong>${label(a)}</strong>
    <small id="when${i}">${ruleStatus(a)}</small></span>
    <button class="icon" id="remove${i}" title="Remove" aria-label="Remove alert: ${label(a)}">${icon('x')}</button></div>`
}
function historyRow(h: Hit, i: number) {
  const a = h.rule
  return `<div class="alertRow"><span><strong>${past(a)}</strong>
    <small>${a.amount ? 'Est. proceeds' : 'Price'} ${format(a, h.value)} · ${shortDate(h.at)}, ${clock.format(h.at)}</small></span>
    ${h.rearmed ? '<small>Rearmed</small>' : `<button class="minor" id="rearm${i}" aria-label="Rearm ${label(a)}">Rearm</button>`}</div>`
}
function refreshTimes() {
  if (!visible() || historyView) return
  store.book.active.forEach((rule, i) => {
    const line = $('when' + i)
    if (line) setText(line, ruleStatus(rule))
  })
}
const closedCopy = {
  off: 'Off. Alerts only fire while this tab is on screen. Turning this on sends your alerts to our server.',
  on: `Checked about once a minute, so quick moves can be missed. Stops if you don’t open Wyklo for ${closedAlerts.days} days.`,
  saving: 'Saving. Keep this tab open for a moment.',
  late: 'Checks are running late. Alerts still fire while this tab is on screen.',
  removing: 'Turning off. Keep this tab open for a moment.',
}
function renderDelivery() {
  if (!visible()) return
  const { push, revision, synced, checkedAt } = store.book
  const { requesting, message } = background.status()
  const control = $('alertToggle') as HTMLButtonElement
  const reason = pushSupport()
  const offered = push !== 'off' || (!!pageSetting('alerts-key') && !reason)
  control.hidden = !offered
  control.disabled = requesting
  control.ariaBusy = String(requesting)
  control.ariaChecked = String(push === 'on')
  let state: keyof typeof closedCopy = push
  if (push === 'on' && synced !== revision) state = 'saving'
  else if (push === 'on' && Date.now() - checkedAt > 180000) state = 'late'
  const local = 'Keep this tab on screen. Quick moves can be missed.'
  setText($('alertNote'), offered ? closedCopy[state] : pageSetting('alerts-key') ? reason : local)
  setText($('alertPushError'), message)
  $('alertPushError').hidden = !message
}
// A hit can come and go while nobody is looking, so the bell keeps a mark until History is opened.
function renderBell() {
  const bell = $('alerts')
  bell.classList.toggle('unread', !!store.unseen)
  bell.ariaLabel = 'Price alerts' + (store.unseen ? ', ' + store.unseen + ' new' : '')
}
function renderList() {
  renderBell()
  if (!visible()) return
  const { active, history } = store.book
  // Offer History only once there is some. A hit from the server can still be on its way.
  const showing = historyView && !!history.length
  $('alertTabs').hidden = !history.length
  press($('alertActive'), !showing)
  press($('alertHistory'), showing)
  const list = $('alertList')
  list.hidden = !active.length && !history.length
  const previous = document.activeElement
  const pos = list.scrollTop
  list.innerHTML = showing
    ? rows(history, historyRow)
    : rows(active, activeRow) || '<p>No active alerts.</p>'
  list.scrollTop = pos
  if (showing) {
    if (store.unseen && !document.hidden) void store.see()
    history.forEach((h, i) => {
      if (h.rearmed) return
      on('rearm' + i, async () => {
        const issue = await store.add({ ...h.rule, id: crypto.randomUUID(), waiting: true }, h.rule.id)
        if (issue) return toast(issue)
        if (visible()) showHistory(false)
        notify('Rearmed for the next crossing')
      })
    })
  } else
    active.forEach((a, i) =>
      on('remove' + i, async () => {
        if (!(await store.remove(a.id))) toast(store.error || 'This alert already changed.')
      }),
    )
  if (previous && !previous.isConnected && previous.id) $(previous.id)?.focus({ preventScroll: true })
  setText($('alertError'), store.error)
  $('alertError').hidden = !store.error
  renderDelivery()
}
function showHistory(show: boolean) {
  historyView = show
  $('alertList').scrollTop = 0
  renderList()
}
store.changed = () => {
  background.changed()
  panel.changed()
  for (const id of checked.keys()) if (!store.book.active.some((a) => a.id === id)) checked.delete(id)
  renderList()
}
window.addEventListener('storage', (event) => {
  if (event.key === storageKey('alertBook') || event.key === null) store.reload()
})
window.addEventListener('pageshow', () => store.reload())
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void store.reload()
})
let timer: ReturnType<typeof setInterval> | undefined
dialog.addEventListener('close', () => {
  if (!visible()) {
    pending = undefined
    clearInterval(timer)
  }
})

function open(s: Ticker, source: Market, sale?: Sale, level?: number, sheet?: 'alert', history = false) {
  const latest = () =>
    sale ? (Date.now() < sale.expires ? sale.value : undefined) : fresh(source.quotes[s])
  const current = sale?.value ?? latest()
  const digits = sale ? 2 : assets[s].digits
  const initial = current && (level ?? Math.max(current * 1.01, current + 10 ** -digits))
  const field = (value: number, attributes: string, action = '') =>
    `<div class="field" id="alertField"><span aria-hidden="true">$</span><input id="target" aria-label="${sale ? 'Proceeds' : 'Price'} in USD" value="${groupDecimal(value.toFixed(digits))}" ${attributes}>${action}</div>`
  const pinned = sheet && level ? field(level, 'readonly') : ''
  const detail = sale
    ? `Estimated proceeds for ${size(s, sale.amount)} are <strong id="alertMark">${money(current)}</strong> before network costs. This tracks the same quantity. No order is placed.`
    : `${s} is at <strong id="alertMark">${price(s, current)}</strong><span id="alertGap"></span>`
  modal(
    sale ? 'Proceeds alert' : 'Price alerts',
    (initial
      ? field(
          initial,
          'inputmode="decimal" autocomplete="off" aria-describedby="alertHint"',
          '<button id="createAlert" class="primary">Create alert</button>',
        ) + `<p id="alertHint">${detail}</p>`
      : `${pinned}<p role="status" id="waitingAlert" data-symbol="${s}" data-level="${level ?? ''}">Waiting for a fresh ${s} price.${!sheet && level ? ' Selected ' + price(s, level) + '.' : ''}</p>`) +
      `<p role="status" id="alertError" hidden></p>
    <div class="switch" id="alertTabs" role="group" aria-label="Alert list" hidden><button id="alertActive">Active</button><button id="alertHistory">History</button></div>
    <div id="alertList" hidden></div>
    <div id="alertDelivery">
      <button class="between" id="alertToggle" role="switch"><span>Alert me when Wyklo is closed</span><span class="toggle"></span></button>
      <p id="alertNote"></p><p role="status" id="alertPushError" hidden></p></div>`,
    sheet ?? 'alert',
  )
  on('alertToggle', background.toggle)
  on('alertActive', () => showHistory(false))
  on('alertHistory', () => showHistory(true))
  const reviewing = history || (!level && !sale && !!store.unseen)
  showHistory(reviewing)
  // Say which side of the market the target is on, so a mistyped price stands out.
  function showGap() {
    if (sale || !initial) return
    const mark = latest()
    const target = val(decimalText($('target')))
    setText($('alertMark'), mark ? price(s, mark) : 'waiting for a price')
    const apart = mark && target && target !== mark
    setText(
      $('alertGap'),
      apart ? `. Target is ${distance(target, mark)} ${target > mark ? 'above' : 'below'}.` : '.',
    )
  }
  showGap()
  clearInterval(timer)
  timer = setInterval(() => {
    if (!visible()) return clearInterval(timer)
    refreshTimes()
    renderDelivery()
    showGap()
  }, 1000)
  pending =
    !current && !sale
      ? () => {
          if (latest()) open(s, source, sale, level, sheet, historyView)
        }
      : undefined
  if (!current) return
  const input = $('target')
  // Ready to type over.
  if (!reviewing && hasKeyboard()) input.select()
  bindDecimal(input, () => {
    input.setCustomValidity('')
    showGap()
  })
  input.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat) $('createAlert').click()
  }
  on('createAlert', async () => {
    if (!visible()) return
    const action = $('createAlert') as HTMLButtonElement
    if (action.disabled) return
    const target = val(decimalText(input))
    let mark = latest()
    if (sale && mark === undefined && target > 0) {
      action.disabled = true
      action.ariaBusy = 'true'
      setText(action, 'Refreshing…')
      try {
        const { saleValue } = await import('../trading/orders.ts')
        mark = await saleValue(source, { s, amount: sale.amount, dollars: target })
      } catch {
        // A failed quote leaves the form intact for retry.
      } finally {
        action.disabled = false
        action.ariaBusy = null
        setText(action, 'Create alert')
      }
      if (!visible() || $('target') !== input || target !== val(decimalText(input))) return
      if (mark === undefined) return toast('Waiting for a fresh estimate. Try again shortly.')
      setText($('alertMark'), money(mark))
      const changed = target > sale.value !== target > mark
      sale.value = mark
      if (changed) return toast('Proceeds crossed your target. Check the new estimate and try again.')
    }
    if (mark === undefined && !sale) return toast('Wait for a fresh ' + s + ' price and try again.')
    if (
      !target ||
      mark === undefined ||
      (sale ? money(target) === money(mark) : price(s, target) === price(s, mark)) ||
      Number(target.toFixed(digits)) !== target
    ) {
      input.setCustomValidity(
        'Enter a different positive amount with up to ' + digits + ' decimal places.',
      )
      input.reportValidity()
      return
    }
    action.disabled = true
    const issue = await store.add({
      ...ruleAt(s, target, mark),
      ...(sale ? { amount: sale.amount } : {}),
    })
    action.disabled = false
    if (issue) return toast(issue)
    if (visible() && $('target') === input) close()
    notify(s + (sale ? ' proceeds' : ' price') + ' alert created')
  })
}
const ruleAt = (s: Ticker, target: number, mark: number): AlertRule => ({
  id: crypto.randomUUID(),
  s,
  target,
  above: target > mark,
  waiting: false,
})
// Every price alert at a line, whether or not it was set from the line's bell.
const at = (s: Ticker, target: number) =>
  store.book.active.filter((a) => a.s === s && a.target === target && !a.amount)
// One tap on a line's bell, with no form to fill in. The bell is lit while any alert is set there,
// so a tap never adds a second one. It only ever removes the line's own.
async function toggleLine(key: string, s: Ticker, market: Market, target: number) {
  const own = store.ofLine(key)
  if (own?.target === target) {
    if (!(await store.remove(own.id))) return toast(store.error || 'This alert already changed.')
    const others = at(s, target).length
    return notify(s + ' alert removed' + (others ? '. Another is still set here' : ''))
  }
  // Set some other way, so it is for them to remove from the list.
  if (at(s, target).length) return open(s, market, undefined, target)
  const mark = fresh(market.quotes[s])
  if (mark === undefined) return toast('Wait for a fresh ' + s + ' price and try again.')
  if (price(s, target) === price(s, mark)) return toast(s + ' is at this price now.')
  const issue = await store.setLine(key, ruleAt(s, target, mark))
  if (issue) return toast(issue)
  const reach = store.book.push === 'on' ? '' : ' while Wyklo is open'
  notify(s + ' alert on' + reach)
}
// Only the line's own alert goes with it. Say so when another one stays behind.
async function moveLine(key: string, s: Ticker, market: Market, from: number, to: number) {
  if (from === to) return
  const mark = market.quotes[s]?.price
  // Without a price there is no telling which side of the market it starts on.
  const issue = mark && (await store.setLine(key, ruleAt(s, to, mark), true))
  if (issue) toast(issue)
  else if (at(s, from).length) toast(s + ' alert stays at ' + price(s, from))
}
// The first market tick can arrive before the lazy module and its database.
function start(market: Market) {
  const symbols = new Set(store.book.active.filter((a) => !a.amount).map((a) => a.s))
  for (const s of symbols) {
    const current = fresh(market.quotes[s])
    if (current !== undefined) observe(s, current)
  }
}
const panel = {
  tick: observe,
  poll,
  open,
  ready,
  start,
  at,
  toggleLine,
  moveLine,
  openHistory: () => {},
  changed: () => {},
}
export default panel
