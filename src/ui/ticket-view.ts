import { ease, reducedMotion } from '../shared/motion.ts'
import { groupDecimal } from './decimal.ts'
import type { paperDraft } from '../trading/draft.ts'
import { money, price, quantity, size } from '../shared/format.ts'
import { dollarLabel } from './holdings.ts'
import { $, active, html, setText } from './dom.ts'

export type Draft = ReturnType<typeof paperDraft>
// Said before a wallet is there, and while the Live ticket loads.
export const promise = 'Your money stays in your wallet'
// What real money puts on the button, and under the amount when it has something to say.
export interface Face {
  label: string
  hint?: string
  issue?: boolean
  // Worth knowing, though nothing went wrong.
  notice?: boolean
  // This market can't be traded here, so an order has no details.
  closed?: boolean
  disabled?: boolean
  busy?: boolean
  done?: boolean
}

// Animate a visual copy only. The input, caret and quote always have the final
// value, even if the next key arrives before this roll finishes.
export function rollAmount(from: string, to: string) {
  const layer = $('amountRoll')
  if (
    !layer.animate ||
    from === to ||
    !/^[\d,.]{1,16}$/.test(from) ||
    !/^[\d,.]{1,16}$/.test(to) ||
    reducedMotion()
  )
    return
  const reverse = to.length < from.length || (to.length === from.length && to < from)
  layer.classList.toggle('reverse', reverse)
  const frames = [
    { transform: 'translateY(' + (reverse ? '-100%' : '100%') + ')' },
    { transform: 'none' },
  ]
  const before = from.replaceAll(',', '')
  const after = to.replaceAll(',', '')
  let index = 0
  const digits = Array.from(to, (digit) => {
    const cell = document.createElement('i')
    cell.textContent = digit
    if (digit !== ',') {
      const old = before[index++]
      if (digit !== old && /\d/.test(digit)) cell.dataset.from = old || ''
    }
    return cell
  })
  if (before.startsWith(after) && before !== after) {
    const tail = document.createElement('i')
    tail.dataset.from = before[after.length]
    digits.push(tail)
  }
  layer.replaceChildren(...digits)
  let last: Animation | undefined
  for (const cell of digits)
    if (cell.dataset.from !== undefined) last = cell.animate(frames, { duration: 145, easing: ease })
  if (!last) layer.replaceChildren()
  else
    last.onfinish = () => {
      if (digits[0].isConnected) layer.replaceChildren()
    }
}

function summary(draft: Draft, saved: boolean) {
  const { buy, isLimit, symbol, quoted, mark, error } = draft
  $('estimateRow').hidden = isLimit
  $('minimumRow').hidden = isLimit
  $('difference').hidden = !quoted
  setText($('fillLabel'), quoted ? 'Est. fill' : saved ? 'Saved price' : 'Market price')
  setText($('receiveLabel'), isLimit && buy ? 'Remaining' : buy ? 'Est. value' : 'Est. proceeds')
  if (!quoted) $('swapFeeRow').hidden = $('networkRow').hidden = true
  if (quoted) return // The quote owns the fill, minimum and proceeds rows.
  if (!isLimit) setText($('fillPrice'), price(symbol, mark))
  setText($('minimum'), '—')
  const value = buy ? draft.dollars : draft.amount * draft.execution
  const remaining = isLimit && buy ? Math.max(0, draft.balance - draft.amount) : value
  setText($('get'), money(error ? undefined : remaining))
}

export function ticketView(preset: (pct: number) => void) {
  const presets = [...$('presets').querySelectorAll('button')].map((button) => {
    const pct = button.textContent === 'Max' ? 100 : parseInt(button.textContent)
    button.onclick = () => preset(pct)
    return { button, fraction: pct / 100 }
  })
  const balance = $('balance')
  balance.onclick = () => preset(100)
  const amount = $('amount')
  const label = $('amountLabel')
  const hint = $('unitEstimate')
  let shownSource = ''

  return (draft: Draft, saved: boolean, face?: Face) => {
    const { symbol, buy, fraction, available, error } = draft
    const disabled = !available || !Number.isFinite(draft.balance)
    const value = fraction ? groupDecimal(draft.text) : amount.value
    if (amount.value !== value) amount.value = value
    const text = value || '0'
    if (label.dataset.value !== text) {
      if ($('amountRoll').firstChild) $('amountRoll').textContent = ''
      label.dataset.value = text
      label.style.setProperty('--characters', String(text.length + 1))
    }
    const waiting = draft.empty
    const suffix = draft.isLimit ? (draft.resting ? ' at limit' : ' at market') : ''
    // A wallet that isn't there yet has no size to talk about.
    const quiet = waiting || (error && face?.hint)
    setText(hint, quiet ? '' : error || '≈ ' + quantity(symbol, draft.quantity) + suffix)
    const info = $('amountHint')
    const funds = buy ? money(available) : quantity(symbol, available)
    const crossing = draft.isLimit && !draft.resting
    setText(
      info,
      face?.hint ??
        (waiting
          ? funds + ' available'
          : error || '≈ ' + size(symbol, draft.quantity) + (crossing ? ' at market' : '')),
    )
    // Without a balance or a market to trade there are no details to open.
    $('amountInfo').disabled = !!face && (disabled || !!face.closed)
    info.classList.toggle('issue', face?.hint ? !!face.issue : !!error && !waiting && !!available)
    info.classList.toggle('notice', !!face?.notice)
    const source = buy ? dollarLabel('Available', !!face) : 'Available'
    if (source !== shownSource) html('availableLabel', (shownSource = source))
    setText(balance, funds)
    balance.disabled = disabled
    for (const option of presets) {
      active(option.button, option.fraction === fraction)
      option.button.disabled = disabled
    }
    const submit = $('submit')
    submit.disabled = face ? !!face.disabled : !!error
    const caption = $('submitLabel')
    const next = face?.label ?? (buy ? 'Buy ' : 'Sell ') + symbol + (draft.isLimit ? ' · Limit' : '')
    // Each step of an order fades into the next.
    const step = face?.busy || face?.done || submit.ariaBusy === 'true'
    if (step && caption.textContent !== next && !reducedMotion())
      caption.animate([{ opacity: 0 }, {}], { duration: 260, easing: ease })
    setText(caption, next)
    submit.ariaBusy = String(!!face?.busy)
    submit.classList.toggle('done', !!face?.done)
    summary(draft, saved)
  }
}
