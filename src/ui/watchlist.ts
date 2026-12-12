import { assets, isTicker, symbols, type Ticker } from '../market/assets.ts'
import { windowStart, type Market, type Quote } from '../market/market.ts'
import type { Candle } from '../market/timeline.ts'
import { price, percent } from '../shared/format.ts'
import { read, save } from '../shared/storage.ts'
import { icon } from './icons.ts'
import { watchPanel, modal, item, close } from './dialogs.ts'
import { $, on, html, active, rows, setText, toggle } from './dom.ts'

const tone = (v: number) => (Number.isFinite(v) ? (v >= 0 ? 'positive' : 'negative') : '')
const change = (q: Quote) => 100 * (q.price / q.open - 1)
export function showChange(el: Element, q: Quote, pct = change(q)) {
  setText(el, percent(pct))
  const color = tone(pct)
  if (el.className !== color) el.className = color
}

function spark(s: Ticker, q: Quote, bars: Candle[]) {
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

export function bindWatchlist(market: Market, select: (s: Ticker) => void) {
  let watch = read('watch', symbols.slice(0, 5)).filter(isTicker)
  function updateStar() {
    const star = $('star'),
      watched = watch.includes(market.symbol)
    star.classList.toggle('on', watched)
    star.setAttribute('aria-pressed', String(watched))
    star.title = watched ? 'Remove from watchlist' : 'Add to watchlist'
  }
  function watchlist() {
    for (const s of watch) {
      market.load(s, '15m')
      if (market.frame !== '15m' && !navigator.connection?.saveData) market.warm(s, market.frame)
    }
    if (!$('rows').childElementCount) rebuildRows()
    updateRows()
    watchPanel.showModal()
  }
  on('markets', watchlist)
  on('mobileWatch', watchlist)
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
      $('watch' + s).onpointerenter = () => market.warm(s, market.frame)
      on('watch' + s, () => select(s))
    })
  }
  function updateRows() {
    for (const s of watch) {
      const row = $('watch' + s),
        q = market.quotes[s]
      row.classList.toggle('selected', s === market.symbol)
      if (!q) continue
      const [, graph, last, pct] = row.children as HTMLCollectionOf<HTMLSpanElement>
      const delta = change(q)
      const history = market.cache.get(s + '15m')
      const version = String(history?.updated) + tone(delta)
      if (history && graph.dataset.v !== version) {
        graph.innerHTML = spark(s, q, history.bars)
        graph.dataset.v = version
      }
      setText(last, price(s, q.price))
      showChange(pct, q, delta)
      const size = last.textContent.length > 10 ? '11px' : ''
      if (last.style.fontSize !== size) last.style.fontSize = size
    }
  }
  function toggleWatch(s: Ticker) {
    watch = toggle(watch, s)
    save('watch', watch)
    html('rows', '')
    if (watchPanel.open) {
      if (watch.includes(s)) market.load(s, '15m')
      rebuildRows()
      updateRows()
    }
    updateStar()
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
          const q = market.quotes[s]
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
      const s = e.target instanceof Element && e.target.closest('button')?.dataset.symbol
      if (!isTicker(s)) return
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
  on('star', () => toggleWatch(market.symbol))

  return { markets, updateStar, updateRows, visible: () => (watchPanel.open ? watch : []) }
}
