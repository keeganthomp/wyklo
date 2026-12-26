import type { Chart } from '../chart/chart.ts'
import { applyBounds, viewBounds } from '../chart/location.ts'
import { $, setText } from '../ui/dom.ts'
import { dialog, tradePanel } from '../ui/dialogs.ts'
import type { Viewport } from './protocol.ts'

export const blocked = () => tradePanel.open || (dialog.open && !dialog.inert)

function matches(a: Viewport | undefined, b: Viewport) {
  return (
    a?.symbol === b.symbol &&
    a.frame === b.frame &&
    a.bounds[0] === b.bounds[0] &&
    a.bounds[1] === b.bounds[1]
  )
}

// The room's market stays shared. Only the visible time range is opt-in.
export function roomView(
  chart: Chart,
  owner: boolean,
  publish: (view: Viewport) => void,
  signal: AbortSignal,
) {
  const button = $('followHost')
  let latest: Viewport | undefined
  let timer: number | undefined
  let following = false
  let pending = false

  function align() {
    if (!pending || !latest || blocked() || chart.sym !== latest.symbol || chart.frame !== latest.frame)
      return
    // A press stops the chart where it is, so keep at it until the chart has arrived.
    pending = !applyBounds(chart, latest.bounds) || !!chart.motion
  }
  function toggle(enabled: boolean) {
    if (owner || enabled === following) return
    following = pending = enabled
    button.setAttribute('aria-pressed', String(enabled))
    setText(button, enabled ? 'Following' : 'Follow host')
    if (enabled) {
      if (chart.pinned) chart.unpin()
      align()
    } else chart.stopMotion()
  }
  button.onclick = () => toggle(!following)
  function update() {
    timer = undefined
    const bounds = viewBounds(chart)
    if (!bounds) return
    const view = { symbol: chart.sym, frame: chart.frame, bounds }
    if (matches(latest, view)) return
    latest = view
    publish(view)
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  return {
    current: () => (owner ? latest : undefined),
    status(online: boolean) {
      button.hidden = owner || !online
    },
    detach: () => toggle(false),
    receive(view: Viewport) {
      if (owner || matches(latest, view)) return false
      latest = view
      pending = following
      align()
      return true
    },
    viewport() {
      if (!owner) return align()
      // Sample the final painted frame of each burst, including the last pan.
      timer ??= setTimeout(update, 48)
    },
  }
}
