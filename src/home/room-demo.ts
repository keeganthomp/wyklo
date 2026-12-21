import type { Candle } from '../market/timeline.ts'

// One deferred module for both hero effects. No room client or trading code.
export { mountains } from './mountains.ts'
declare const __ROOM_DEMO_CSS__: string

type Point = { time: number; close: number; left: number; top: number }

// Select a closed candle once. Reproject that exact price while the chart
// changes underneath it, including when a fresh high or low rescales the plot.
export function sharedPoint(
  bars: Candle[],
  x: (i: number) => number,
  y: (price: number) => number,
  width: number,
  height: number,
  previous?: Point,
) {
  if (previous) {
    const i = bars.findIndex(([time]) => time === previous.time)
    const top = y(previous.close)
    if (i >= 0 && i < bars.length - 1 && bars[i][4] === previous.close && top >= 0 && top <= height)
      return { ...previous, left: x(i), top }
  }
  let best = Infinity
  let point
  // Leave the right-hand axis and the example card clear of the pin.
  const aim = Math.min(width * 0.37, Math.max(15, width - 336))
  const edge = Math.max(20, width - 342)
  for (let i = 0; i < bars.length - 1; i++) {
    const left = x(i)
    if (left > edge) break
    if (left < 6) continue
    const [time, , , , close] = bars[i]
    const top = y(close)
    const score = (Math.abs(left - aim) / width) * 2 + Math.abs(top / height - 0.37)
    if (score < best && close > 0 && top >= 0 && top <= height) {
      best = score
      point = { left, top, close, time }
    }
  }
  return point
}

export function roomDemo(root: HTMLElement, motion: MediaQueryList, format: (value: number) => string) {
  const style = document.createElement('style')
  style.textContent = __ROOM_DEMO_CSS__
  document.head.append(style)
  root.innerHTML = `
    <div class="level" aria-hidden="true">
      <div class="pin"></div>
      <div class="friend">Maya</div>
    </div>
    <div class="example">
      <div class="message">
        <div class="sender"><strong>Maya</strong> <span><span>Room </span>demo</span></div>
        <div class="note"><span>Watching </span><b></b></div>
        <button type="button" class="draft">Draft</button>
      </div>
      <div class="ticket">
        <div class="private">
          <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/></svg>
          Private Paper draft
        </div>
        <strong>Buy SOL</strong><span>$0</span>
        <span>Limit price</span><b></b>
        <button type="button" aria-label="Back to shared price" class="back">
          <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>
        </button>
      </div>
    </div>`
  const prices = root.querySelectorAll('b')
  const draft = root.querySelector<HTMLButtonElement>('.draft')!
  const back = root.querySelector<HTMLButtonElement>('.back')!
  function show(open: boolean) {
    root.classList.remove('playing')
    root.classList.toggle('opened', open)
  }
  function toggle(open: boolean) {
    show(open)
    const target = open ? back : draft
    target.focus({ preventScroll: true })
  }
  draft.onclick = () => toggle(true)
  back.onclick = () => toggle(false)
  root.onkeydown = (e) => {
    if (e.key === 'Escape' && root.classList.contains('opened')) {
      e.stopPropagation()
      toggle(false)
    }
  }
  // Hold either step when a keyboard user takes control.
  draft.onfocus = () => show(false)
  back.onfocus = () => show(true)
  root.onanimationend = (e) => {
    if (e.animationName === 'room-message') root.classList.remove('playing')
  }
  const observer = new IntersectionObserver(([entry]) => {
    root.classList.toggle('paused', !entry.isIntersecting)
  })
  observer.observe(root)
  function visibility() {
    root.classList.toggle('inactive', document.hidden)
  }
  document.addEventListener('visibilitychange', visibility)
  visibility()
  let anchor: Point | undefined
  return {
    start() {
      anchor = undefined
      root.classList.remove('opened')
      root.classList.toggle('playing', motion.matches && !navigator.connection?.saveData)
    },
    project(
      bars: Candle[],
      x: (i: number) => number,
      y: (p: number) => number,
      width: number,
      height: number,
    ) {
      const point = sharedPoint(bars, x, y, width, height, anchor)
      if (anchor && (point?.time !== anchor.time || point.close !== anchor.close)) show(false)
      root.hidden = !point
      if (point) {
        root.style.setProperty('--x', point.left + 'px')
        root.style.setProperty('--y', Math.round(point.top) + 'px')
        if (point.close !== anchor?.close) for (const el of prices) el.textContent = format(point.close)
      }
      anchor = point
    },
  }
}
