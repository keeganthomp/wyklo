import { reducedMotion } from '../shared/motion.ts'
import { $ } from './dom.ts'

let stretch: Animation | undefined

// The canvas gets its final backing size once via ResizeObserver. Animate its
// displayed width on the same clock as the panel, including shortened reversals.
export function changeDock(panel: HTMLElement, change: () => void) {
  const plot = $('plot')
  if (!plot.animate || reducedMotion()) {
    stretch?.cancel()
    change()
    return
  }
  const before = plot.getBoundingClientRect().width
  const layout = plot.clientWidth
  change()
  const width = plot.clientWidth
  // An overlay or a room ending behind a ticket must not interrupt an active resize.
  if (layout === width) return
  const slide = panel
    .getAnimations()
    .find((a) => 'transitionProperty' in a && a.transitionProperty === 'transform')
  stretch?.cancel()
  if (!slide?.effect || !width || !before || before === width) return
  const effect = slide.effect as KeyframeEffect
  const { duration, easing } = effect.getTiming()
  const curve = effect.getKeyframes()[0]?.easing
  const resize = plot.animate([{ transform: 'scaleX(' + before / width + ')' }, { transform: 'none' }], {
    duration,
    easing: curve && curve !== 'linear' ? curve : easing,
  })
  stretch = resize
  // When a compositor animation is interrupted, a replacement can start one
  // frame late. Use the panel's actual start time as soon as it is resolved.
  slide.ready.then(
    () => {
      if (stretch === resize && slide.startTime != null) resize.startTime = slide.startTime
    },
    () => {
      // The transition was canceled before the first frame.
    },
  )
}
