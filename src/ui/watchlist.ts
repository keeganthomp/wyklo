import { reducedMotion, showChange, showPrice } from '../shared/motion.ts'
import { serverTime } from '../shared/clock.ts'
import { assetName, assets, isTicker, listed, type Ticker } from '../market/assets.ts'
import { fresh, stats, windowStart, type Market } from '../market/market.ts'
import { frames, timeline, type Candle, type Frame } from '../market/timeline.ts'
import { ago, dayChange, price, tone } from '../shared/format.ts'
import { read, save, storageKey } from '../shared/storage.ts'
import { icon } from './icons.ts'
import { watchPanel, showPanel, modal, item, close } from './dialogs.ts'
import type { Chart } from '../chart/chart.ts'
import { chartOptions } from '../chart/options.ts'
import { activityOf, describeActivity, reviewsKey, type Activity } from '../chart/reviews.ts'
import { hasLines } from '../chart/visits.ts'
import { $, on, html, rows, setText, toggle } from './dom.ts'

function spark(s: Ticker) {
  return `<svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="g${s}" x2="0" y2="1">
      <stop stop-color="currentColor" stop-opacity=".23"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/>
    </linearGradient></defs>
    <path fill="url(#g${s})"/>
    <path stroke="currentColor" fill="none" stroke-width="1.3" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
  </svg>`
}

function drawSpark(graph: HTMLElement, bars: Candle[], updated: number) {
  const last = bars.at(-1)!
  const version = `${updated}:${last[0]}:${last[4]}`
  if (graph.dataset.v === version) return
  const v = bars.slice(windowStart(bars)).map((b) => b[4])
  if (v.length === 1) v.unshift(last[1])
  const lo = Math.min(...v)
  const spread = Math.max(...v) - lo || 1
  const d = rows(v, (p, i) => {
    const x = ((100 * i) / (v.length - 1)).toFixed(1)
    const y = (28 - (24 * (p - lo)) / spread).toFixed(1)
    return `${i ? 'L' : 'M'}${x} ${y}`
  })
  const [area, line] = graph.querySelectorAll('path')
  area.setAttribute('d', d + ' V34H0Z')
  line.setAttribute('d', d)
  graph.dataset.v = version
}

export function matchingMarkets(input: string) {
  const raw = input.trim()
  if (!raw) return listed
  const term = raw.toUpperCase().replace(/^\$|\/USD$/g, '')
  if (!term) return []
  const tickers: Ticker[] = []
  const names: Ticker[] = []
  const partial: Ticker[] = []
  for (const s of listed) {
    const { name, mint } = assets[s]
    // Addresses are case-sensitive. A substring is almost always a false positive.
    if (raw === mint || s === term) return [s]
    const title = name.toUpperCase()
    if (s.startsWith(term)) tickers.push(s)
    else if (title.startsWith(term)) names.push(s)
    else if (s.includes(term) || title.includes(term)) partial.push(s)
  }
  return tickers.concat(names, partial)
}

// A new visitor starts with the leading coins and stocks.
const firstWatch = [false, true].flatMap((stock) =>
  listed.filter((s) => !!assets[s].stock === stock).slice(0, 3),
)
type MarketFrame = (symbol: Ticker) => Frame

export function anticipate(
  button: HTMLElement,
  market: Market,
  target: { symbol: Ticker; frameFor: MarketFrame } | { frame: Frame },
) {
  const warm = (immediate = false) =>
    'symbol' in target
      ? market.warm(target.symbol, target.frameFor(target.symbol), immediate)
      : market.warm(market.symbol, target.frame, immediate)
  button.onpointerenter = (e) => {
    if (e.pointerType !== 'touch') void warm()
  }
  button.onfocus = () => warm()
  button.onpointerdown = (e) => {
    if (e.isPrimary && e.button === 0) void warm(true)
  }
  button.onpointerleave = button.onblur = button.onpointercancel = () => market.cancelWarm()
}

export function bindWatchlist(
  market: Market,
  choose: (symbol: Ticker, frame: Frame) => void,
  chart: Pick<Chart, 'marketFrame' | 'forgetPosition' | 'showsLines' | 'reveal'>,
) {
  const frameFor = (s: Ticker) => chart.marketFrame(s)
  const select = (s: Ticker) => choose(s, frameFor(s))
  const warm = (s: Ticker) => market.warm(s, frameFor(s))
  let watch = read('watch', firstWatch).filter(isTicker)
  // What each row says happened, and what that was worked out from.
  const known = new Map<Ticker, { version: string; activity?: Activity; missing?: number }>()
  function updateStar(animate = false) {
    const star = $('star')
    const watched = watch.includes(market.symbol)
    star.classList.toggle('toggled', animate)
    star.setAttribute('aria-pressed', String(watched))
    star.title = watched ? 'Remove from watchlist' : 'Add to watchlist'
  }
  function watchlist() {
    // One reply draws every small chart. Refresh each of them after that.
    void market.prepare('15m').then(() => {
      if (watchPanel.open && watch.length) market.watch(watch, frameFor)
    })
    void market.prepare(market.frame)
    if (!$('rows').childElementCount) rebuildRows()
    // Drawings and what has been seen of them only change while this is closed, or in another tab.
    known.clear()
    updateRows()
    showPanel(watchPanel, 'watchlist')
  }
  function stopWatching() {
    if (!watchPanel.open && watch.length) market.watch([])
  }
  watchPanel.addEventListener('close', stopWatching)
  window.addEventListener('storage', ({ key }) => {
    const sources = watch.flatMap((s) => ['lines' + s, reviewsKey(s)]).map(storageKey)
    if (key !== null && !sources.includes(key)) return
    known.clear()
    if (watchPanel.open) updateRows()
  })
  for (const id of ['markets', 'mobileWatch']) {
    const button = $(id)
    button.onpointerdown = (e) => {
      if (e.isPrimary && e.button === 0) market.primeWatch(watch)
    }
    button.onpointercancel = stopWatching
    button.onpointerleave = (e) => {
      if (e.buttons & 1) stopWatching()
    }
    button.onclick = watchlist
  }
  function rebuildRows() {
    html(
      'rows',
      rows(
        watch,
        (s) => `<button id="watch${s}" title="${assetName(s)}" class="watchrow">
    <span>${s}<i class="news" id="news${s}" hidden></i><span role="img" aria-label="Cached price" title="Cached price" hidden>${icon('clock')}</span></span>
    <span class="spark">${spark(s)}</span><span></span><span></span>
    <small><span>${assets[s].name}</span><span></span><span></span></small></button>`,
      ) || '<button class="minor" id="empty">Add a market</button>',
    )
    if (!watch.length) on('empty', () => markets(true))
    watch.forEach((s) => {
      anticipate($('watch' + s), market, { symbol: s, frameFor })
      on('watch' + s, () => {
        const activity = known.get(s)?.activity
        if (!activity) return select(s)
        // Set off from the newest candles, at the zoom this market was left at.
        chart.forgetPosition(s)
        choose(s, activity.frame)
        chart.reveal(activity)
      })
    })
  }
  function updateRows() {
    // Rows leave as they were pressed.
    if (watchPanel.inert) return
    const { log } = chartOptions(read('options', {}))
    for (const s of watch) {
      const row = $('watch' + s)
      row.classList.toggle('selected', s === market.symbol)
      const history = market.cache.get(s + '15m')
      // A cached close is for display only. It must never create a live quote.
      const q = market.quotes[s] ?? (history?.bars.length ? stats(history.bars) : undefined)
      showActivity(row, s, log)
      if (!q) continue
      const [asset, graph, last, pct] = row.children as HTMLCollectionOf<HTMLSpanElement>
      asset.lastElementChild!.toggleAttribute('hidden', fresh(q) !== undefined)
      const delta = dayChange(q)
      const color = 'spark ' + tone(delta)
      if (graph.className !== color) graph.className = color
      if (history?.bars.length) {
        drawSpark(graph, history.bars, history.updated)
      }
      showPrice(last, price(s, q.price))
      showChange(pct, q, delta)
      const size = last.textContent.length > 10 ? '11px' : ''
      if (last.style.fontSize !== size) last.style.fontSize = size
    }
  }
  // Judged on the interval the market opens at, so its chart always shows what the row promised.
  // Worked out again only when history is read again or a drawing could have changed.
  function findActivity(s: Ticker, log: boolean) {
    const frame = frameFor(s)
    const history = market.cache.get(s + frame)
    if (s !== market.symbol && market.behind(s, frame) && hasLines(s)) market.keepUp(s, frame)
    const shown = chart.showsLines(s)
    const version = [frame, log, shown, history?.confirmed, history?.bars[0]?.[0]].join()
    let held = known.get(s)
    if (held?.version !== version) {
      const step = frames[frame]
      held =
        shown && history?.bars.length
          ? {
              version,
              ...activityOf(s, frame, { ...history, axis: timeline(history.bars, step), step, log }),
            }
          : { version }
      known.set(s, held)
    }
    // Ask again until a sloped line can be placed.
    if (held.missing !== undefined) void market.deepen(s, frame, held.missing)
    return held.activity
  }
  // The newest thing to happen at a drawing takes the place of the asset's name until it is seen.
  function showActivity(row: HTMLElement, s: Ticker, log: boolean) {
    const activity = findActivity(s, log)
    const caption = row.lastElementChild as HTMLElement
    const [title, interval, age] = caption.children
    const words = activity ? describeActivity(s, activity) : assets[s].name
    if (title.textContent !== words) {
      setText(title, words)
      caption.classList.toggle('activity', !!activity)
      $('news' + s).hidden = !activity
      if (watchPanel.open && !reducedMotion()) caption.animate([{ opacity: 0 }, {}], 120)
    }
    setText(interval, activity ? '· ' + activity.frame : '')
    // A candle says what happened once it closes, so count from there.
    const closed = activity && (activity.visit.time + frames[activity.frame]) * 1000
    setText(age, closed ? ago(serverTime() - closed) : '')
  }
  function toggleWatch(s: Ticker) {
    watch = toggle(watch, s)
    save('watch', watch)
    html('rows', '')
    if (watchPanel.open) {
      market.watch(watch)
      rebuildRows()
      updateRows()
    }
    updateStar(s === market.symbol)
  }
  function updateMatches() {
    const list = $('matches')
    if (!list || list.getAttribute('aria-multiselectable') === 'true') return
    for (const row of list.querySelectorAll<HTMLButtonElement>('button[data-symbol]')) {
      const s = row.dataset.symbol as Ticker
      const q = market.quotes[s]
      if (!q) continue
      const [last, pct] = row.lastElementChild!.children
      setText(last, (fresh(q) === undefined ? 'Saved · ' : '') + price(s, q.price))
      showChange(pct, q)
    }
  }
  function markets(edit = false) {
    void market.prepare(market.frame)
    modal(
      edit ? 'Edit watchlist' : 'Markets',
      `<div class="field">
        <label for="filter">${icon('search')}</label>
        <input id="filter" role="combobox" aria-label="Search markets" aria-controls="matches" aria-expanded="true" aria-autocomplete="list"
          placeholder="Name or symbol" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search">
        <button id="clearSearch" aria-label="Clear search" hidden>Clear</button>
      </div>
      <div id="matches" class="list" role="listbox" aria-label="Markets" aria-multiselectable="${edit}"></div>`,
    )
    const filter = $('filter')
    const matches = $('matches')
    const clear = $('clearSearch')
    let index = -1
    function show() {
      index = -1
      filter.removeAttribute('aria-activedescendant')
      clear.hidden = !filter.value
      const results = matchingMarkets(filter.value)
      html(
        'matches',
        rows(results, (s) => {
          const selected = edit ? watch.includes(s) : s === market.symbol
          const right = edit
            ? icon('star')
            : '<span style="text-align:right"><span></span><small></small></span>'
          return item(
            s,
            assets[s].name,
            `id="match${s}" role="option" tabindex="-1" data-symbol="${s}" aria-selected="${selected}"`,
            right,
          )
        }) || '<p role="status">No matching markets</p>',
      )
      if (!edit) {
        market.cancelWarm()
        for (const s of results) anticipate($('match' + s), market, { symbol: s, frameFor })
        if (results.length === 1) warm(results[0])
      }
      updateMatches()
      matches.scrollTop = 0
    }
    clear.onmousedown = (e) => e.preventDefault()
    clear.onclick = () => {
      filter.value = ''
      show()
      filter.focus({ preventScroll: true })
    }
    // Keep the keyboard and result positions still while editing several stars.
    matches.onmousedown = (e) => {
      if (edit && document.activeElement === filter) e.preventDefault()
    }
    matches.onclick = (e) => {
      const row = e.target instanceof Element ? e.target.closest('button') : null
      const s = row?.dataset.symbol
      if (!row || !isTicker(s)) return
      if (edit) {
        toggleWatch(s)
        row.setAttribute('aria-selected', String(watch.includes(s)))
      } else {
        close()
        select(s)
      }
    }
    show()
    filter.oninput = show
    filter.onblur = () => market.cancelWarm()
    function navigate(e: KeyboardEvent) {
      if (e.isComposing) return
      if (e.key === 'Escape' && filter.value) {
        e.preventDefault()
        clear.click()
        return
      }
      if (e.target !== filter || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return
      const results = matches.getElementsByTagName('button')
      if (!results.length) return
      e.preventDefault()
      if (e.key === 'Enter') return results[Math.max(index, 0)].click()
      results[index]?.classList.remove('active')
      index =
        e.key === 'ArrowDown' ? (index + 1) % results.length : (index <= 0 ? results.length : index) - 1
      const selected = results[index]
      if (!edit && isTicker(selected.dataset.symbol)) warm(selected.dataset.symbol)
      selected.classList.add('active')
      filter.setAttribute('aria-activedescendant', selected.id)
      selected.scrollIntoView({ block: 'nearest' })
    }
    filter.onkeydown = matches.onkeydown = clear.onkeydown = navigate
    if (!edit && !$('amount').readOnly) filter.focus()
  }
  for (const id of ['search', 'pair']) on(id, () => markets())
  on('manage', () => markets(true))
  on('star', () => toggleWatch(market.symbol))

  return {
    markets,
    updateStar,
    updateRows,
    updateMatches,
    visible: () => (watchPanel.open ? watch : []),
  }
}
