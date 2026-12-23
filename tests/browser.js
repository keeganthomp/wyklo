// Loaded only by scripts/bench-browser.mjs, before the compiled app module.
import { fixtureBars } from './fixtures.js'
import { frames } from '../src/market/timeline.ts'
import { chartCache, savedPath } from '../src/market/market.ts'
import { checkDock } from './dock.js'
import { checkTicket, ticketResponse } from './ticket.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const frame = () => new Promise(requestAnimationFrame)
const delay = 180
const params = new URLSearchParams(location.search)
let reads = 0
const firstResponse = Promise.withResolvers()
window.fetch = async (input, options) => {
  const url = new URL(input, location.href)
  if (params.has('ticket')) {
    const response = ticketResponse(url)
    if (response) return response
  }
  const [, symbol, key] = url.pathname.match(/^\/api\/candles\/(\w+)\/(\w+)$/) ?? []
  if (!key) return new Response(null, { status: 404 })
  reads++
  const bars = fixtureBars(symbol, key)
  await sleep(delay)
  options?.signal?.throwIfAborted()
  firstResponse.resolve(performance.now())
  const step = frames[key]
  const end = Math.floor(Date.now() / 1000 / step) * step
  return Response.json({
    updated: Date.now(),
    bars: bars.map(([, ...rest], i) => [end - step * (bars.length - 1 - i), ...rest]),
  })
}
// Prices stay silent, except that the ticket needs a current one.
window.EventSource = class {
  constructor() {
    if (!params.has('ticket')) return
    const send = () => this.onmessage?.({ data: '{"SOL":62.5}' })
    setTimeout(send)
    this.timer = setInterval(send, 4000)
  }
  addEventListener() {}
  close() {
    clearInterval(this.timer)
  }
}
const button = (key) =>
  [...document.querySelectorAll('#intervals button')].find((el) => el.textContent === key)
async function painted() {
  const start = performance.now()
  while (!performance.getEntriesByName('market-paint').length) {
    if (performance.now() - start > 4000) throw Error('Chart paint timed out')
    await frame()
  }
}
async function measure(key, target = button(key)) {
  performance.clearMeasures('market-paint')
  const start = performance.now()
  target.click()
  await painted()
  const submit = performance.getEntriesByName('market-paint')[0].duration
  // Sample the next animation callback after canvas submission. This includes
  // a rendering opportunity, but is not a measurement of physical display time.
  await frame()
  if (!button(key).matches('[aria-pressed=true]') || !document.querySelector('#chartState').hidden)
    throw Error('Incorrect chart state for ' + key)
  return { submit, next: performance.now() - start }
}
function summary(samples, key) {
  const a = samples.map((s) => s[key]).sort((x, y) => x - y)
  const at = (q) => a[Math.ceil(q * a.length) - 1].toFixed(1)
  return 'median ' + at(0.5) + ' ms, p95 ' + at(0.95) + ' ms'
}
// Use a fresh benchmark origin with the default watchlist. Time the chart
// separately from the animated panel exit, which can still cover the canvas.
async function checkWatch() {
  const el = (id) => document.getElementById(id)
  const opener = el('markets').getClientRects().length ? el('markets') : el('mobileWatch')
  const panel = el('watchPanel')
  await measure('5m')
  el('plot').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  const pin = el('levelPrice').textContent
  if (el('levelActions').hidden || !pin) throw Error('Expected a pin on SOL')
  async function visit(symbol, interval) {
    const start = performance.now()
    const result = await measure(interval, el('watch' + symbol))
    const label = el('pair').getAttribute('aria-label')
    if (!label.startsWith(symbol + ' ')) throw Error('Wrong market')
    while (panel.open) {
      if (performance.now() - start > 3000) throw Error('Watchlist did not close')
      await frame()
    }
    const pinned = !el('levelActions').hidden
    if (pinned !== (symbol === 'SOL') || (pinned && pin !== el('levelPrice').textContent))
      throw Error('Wrong pin after switching markets')
    return { ...result, closed: performance.now() - start }
  }
  opener.click()
  await sleep(4 * delay)
  // This feed serves candles without live price ticks. The cached indicator
  // belongs beside the symbol, and the entire 24h trend should still render.
  for (const row of el('rows').children) {
    const line = row.querySelector('.spark path[stroke]')
    if (
      !line?.getAttribute('d')?.includes('L') ||
      !line.getClientRects().length ||
      row.textContent.includes('Saved') ||
      !row.querySelector('.clock')?.getClientRects().length
    )
      throw Error('Missing trend or cached price indicator for ' + row.id)
  }
  const before = reads
  const warmed = await visit('BTC', '5m')
  if (reads !== before) throw Error('Expected BTC history to be warm')
  await measure('1h')
  // Let the neighbours on the other side of this return trip warm too.
  opener.click()
  await sleep(2 * delay)
  await visit('SOL', '5m')
  const loaded = reads
  const samples = []
  for (let i = 0; i < 20; i++) {
    opener.click()
    await Promise.allSettled(panel.getAnimations().map((a) => a.finished))
    samples.push(i % 2 ? await visit('SOL', '5m') : await visit('BTC', '1h'))
  }
  if (reads !== loaded) throw Error('Extra history reads on cached return')
  return [
    `${innerWidth} × ${innerHeight} · warm BTC selection to next frame ${warmed.next.toFixed(1)} ms`,
    '20 switches between SOL 5m and BTC 1h · pins restored · zero additional history reads',
    'Row click to next frame after drawing: ' + summary(samples, 'next'),
    'Including watchlist exit: ' + summary(samples, 'closed'),
  ].join('\n')
}
// Consistency check after the timed samples. Older builds have no keyboard pin.
async function checkRepeatSelection() {
  const plot = document.querySelector('#plot')
  if (!plot.hasAttribute('tabindex')) return
  plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  const level = document.querySelector('#levelPrice')
  const tray = document.querySelector('#levelActions')
  const price = level.textContent
  if (!price || tray.hidden) throw Error('Could not pin a price')
  performance.clearMeasures('market-paint')
  const start = reads
  button('4h').click()
  button('4h').click()
  await frame()
  const status = document.querySelector('#chartState')
  if (status.hidden || !status.textContent.includes('15m') || !tray.hidden)
    throw Error('Missing previous interval or interactive stale price while loading')
  await painted()
  if (reads !== start + 1 || tray.hidden || level.textContent !== price)
    throw Error('Repeated interval selection lost the pin or duplicated a request')
}
async function run() {
  await document.fonts.ready
  await painted()
  if (params.has('restore')) {
    const paint = performance.getEntriesByName('market-paint')[0]
    if (
      reads !== 1 ||
      paint.startTime + paint.duration >= (await firstResponse.promise) ||
      document.querySelector('#feed').dataset.state !== 'snapshot' ||
      !document.querySelector('#chartState').hidden
    )
      throw Error('Expected saved chart before history. Prime with ?frame=15m first.')
    if (
      !document.querySelector('#feed .clock').getClientRects().length ||
      document.querySelector('#status').getClientRects().length
    )
      throw Error('Cached prices should show a clock by the ticker without a label by the star')
    return 'Saved chart to canvas: ' + paint.duration.toFixed(1) + ' ms · one history refresh'
  }
  if (params.has('dock')) return checkDock()
  if (params.has('ticket')) return checkTicket()
  if (params.has('watch')) return checkWatch()
  // Keep the cold click and interrupted switch cold on repeated benchmark runs.
  if ('caches' in window) {
    const cache = await caches.open(chartCache)
    await Promise.all(['5m', '4h'].map((key) => cache.delete(savedPath('SOL', key))))
  }
  const cold = await measure('5m')
  button('1h').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))
  await sleep(350)
  const intent = await measure('1h')
  const before = reads
  const samples = []
  for (let i = 0; i < 100; i++) samples.push(await measure(i % 2 ? '15m' : '5m'))
  if (reads !== before) throw Error('Extra history requests during cached test')
  await checkRepeatSelection()
  return [
    innerWidth + ' × ' + innerHeight + ' · DPR ' + devicePixelRatio + ' · 400 synthetic SOL bars',
    'Simulated ' +
      delay +
      ' ms response · cold ' +
      cold.next.toFixed(1) +
      ' ms · after 350 ms hover ' +
      intent.next.toFixed(1) +
      ' ms',
    '100 cached switches · selection to canvas: ' + summary(samples, 'submit'),
    'Click to next frame after submission: ' + summary(samples, 'next'),
  ].join('\n')
}
addEventListener('load', async () => {
  const result = document.createElement('output')
  result.style.cssText =
    'position:fixed;inset:auto 0 0;background:black;color:white;padding:16px;white-space:pre-wrap;line-height:1.6;z-index:20'
  result.textContent = 'Synthetic benchmark running…'
  document.body.append(result)
  try {
    result.textContent = await run()
  } catch (error) {
    result.textContent = 'Benchmark failed: ' + error.message
  }
})
