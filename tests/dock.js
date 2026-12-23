// Open /app?frame=15m&dock on scripts/bench-browser.mjs. Add &stress for repeated reversals.
const frame = () => new Promise(requestAnimationFrame)
const el = (id) => document.getElementById(id)
const right = (id) => el(id).getBoundingClientRect().right

async function until(ready) {
  const start = performance.now()
  while (!ready()) {
    if (performance.now() - start > 3000) throw Error('Timed out waiting for ' + ready)
    await frame()
  }
}

export async function checkDock() {
  // The benchmark script loads in the head, before the viewport meta tag.
  const mobile = matchMedia('(max-width: 800px), (max-height: 540px) and (pointer: coarse)').matches
  const results = []
  const gaps = []
  const full = right('plot')
  const actions = right('sellNow')
  const group = el('actions').parentElement
  const stats = el('stats')
  const edge = right('auto')
  const compact = innerWidth < 1100
  const repeats = new URLSearchParams(location.search).has('stress') ? 20 : 1
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const measure = async (name, change, ticket = false) => {
    const samples = []
    const sample = () => {
      const plot = right('plot')
      const panel = el(ticket ? 'tradePanel' : 'roomPanel')
      // The stats clip from the right in sync with their fade as chat opens.
      const { left, width } = stats.getBoundingClientRect()
      const clipEdge = left + width * Number(getComputedStyle(stats).opacity)
      const lastStat = right('volume') || right('low')
      samples.push({
        plot,
        bar: right('auto') - edge,
        buttons: right('sellNow') - actions,
        opacity: Number(getComputedStyle(group).opacity),
        clearance: group.getBoundingClientRect().left - Math.min(clipEdge, lastStat),
        width: el('base').width,
        // Both panels leave through the right edge before removal.
        panel: panel?.clientWidth ? panel.getBoundingClientRect().left : innerWidth,
      })
    }
    let previous = await frame()
    sample()
    change()
    sample()
    const start = performance.now()
    do {
      const now = await frame()
      gaps.push(now - previous)
      previous = now
      sample()
    } while (performance.now() - start < 350)
    const first = samples[0]
    const last = samples.at(-1)
    const distance = last.plot - first.plot
    const moving = !reduced && Math.abs(distance) > 1
    const errors = samples.map((s) => {
      const delta = s.plot - full
      const progress = moving ? (s.plot - first.plot) / distance : 0
      const progressError = (prop) =>
        Math.abs(s[prop] - first[prop] - progress * (last[prop] - first[prop]))
      return Math.max(
        Math.abs(delta - s.bar),
        moving ? progressError('panel') : 0,
        moving && ticket ? progressError('opacity') * Math.abs(distance) : 0,
        ticket ? (moving ? progressError('buttons') : 0) : Math.abs(delta - s.buttons),
      )
    })
    const drift = Math.max(...errors, reduced ? 0 : Math.abs(samples[1].plot - first.plot))
    const sizes = new Set(samples.map((s) => s.width)).size
    const frames = samples.filter(
      (s) => Math.abs(s.plot - first.plot) > 1 && Math.abs(s.plot - last.plot) > 1,
    )
    const result = `${name} · ${Math.round(distance)}px · ${frames.length} moving frames · ${drift.toFixed(2)}px drift · ${sizes} canvas sizes`
    const resize = ticket ? !mobile : !compact
    const overlap = !ticket && samples.some((s) => s.clearance < 0)
    const bad =
      overlap || drift > 1.5 || sizes > 2 || resize !== !!distance || (moving && !frames.length)
    results.push((bad ? 'FAIL ' : '') + result)
  }
  const close = () => document.querySelector('#tradePanel .dismiss').click()
  const sell = () => el(mobile ? 'mobileSell' : 'sellNow').click()
  await measure('Sell', sell, true)
  await measure('Close Sell', close, true)
  if (!reduced && !mobile) {
    for (let i = 0; i < repeats; i++) {
      sell()
      await until(() => right('plot') < full - 30)
      await measure('Reverse Sell', close, true)
    }
  }
  const market = window.fetch
  const guest = { id: 'visitor', name: 'Guest', draw: 0 }
  window.fetch = async (url, options) => {
    if (url !== '/api/room') return market(url, options)
    return Response.json({
      id: guest.id,
      host: 'host',
      people: [guest],
      revision: 1,
      board: { symbol: 'SOL', frame: '15m', lines: [], messages: [] },
    })
  }
  location.hash = 'room=' + crypto.randomUUID()
  await until(() => el('enterRoom'))
  el('enterRoom').requestSubmit()
  await until(() => el('roomPanel') && !el('dialog').open)
  await new Promise((resolve) => setTimeout(resolve, 300))
  await measure('Hide chat', () => el('hideRoom').click())
  if (!reduced && !compact) {
    for (let i = 0; i < repeats; i++) {
      el('share').click()
      await until(() => right('plot') < full - 30)
      await measure('Reverse chat', () => el('hideRoom').click())
    }
  }
  await measure('Show chat', () => el('share').click())
  await measure('Buy over chat', () => el(mobile ? 'mobileBuy' : 'buyNow').click(), true)
  await measure('Return to chat', close, true)
  await measure('Leave', () => el('leaveRoom').click())
  gaps.sort((a, b) => a - b)
  const median = gaps[Math.floor(gaps.length / 2)]
  const p95 = gaps[Math.ceil(gaps.length * 0.95) - 1]
  const cadence =
    gaps.length +
    ' frame gaps · median ' +
    median.toFixed(1) +
    ' ms · p95 ' +
    p95.toFixed(1) +
    ' ms · ' +
    gaps.filter((ms) => ms > median * 2 + 1).length +
    ' over two frames'
  return [
    innerWidth + 'px · ' + (reduced ? 'reduced motion' : 'panel motion'),
    cadence,
    ...results,
  ].join('\n')
}
