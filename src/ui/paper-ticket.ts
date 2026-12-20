import { groupDecimal } from './decimal.ts'
import type { paperDraft } from '../trading/draft.ts'
import { money, price, quantity } from '../shared/format.ts'
import { $, active, setText } from './dom.ts'

type Draft = ReturnType<typeof paperDraft>
function summary(draft: Draft, saved: boolean) {
  const { buy, isLimit, symbol, quoted, mark, error } = draft
  $('estimateRow').hidden = isLimit
  $('minimumRow').hidden = isLimit || buy
  $('difference').hidden = !quoted
  setText($('fillLabel'), quoted ? 'Est. fill' : saved ? 'Saved price' : 'Market price')
  setText($('receiveLabel'), isLimit && buy ? 'Remaining' : buy ? 'Est. value' : 'Est. proceeds')
  if (quoted) return // The quote owns the fill, minimum and proceeds rows.
  if (!isLimit) setText($('fillPrice'), price(symbol, mark))
  setText($('minimum'), '—')
  const value = buy ? draft.dollars : draft.amount * draft.execution
  const remaining = isLimit && buy ? Math.max(0, draft.balance - draft.amount) : value
  setText($('get'), money(error ? undefined : remaining))
}

export function paperTicket(preset: (pct: number) => void) {
  const presets = [...$('presets').querySelectorAll('button')].map((button) => {
    const pct = parseInt(button.textContent)
    button.onclick = () => preset(pct)
    return { button, fraction: pct / 100 }
  })
  const balance = $('balance')
  balance.onclick = () => preset(100)
  const amount = $('amount')
  const label = $('amountLabel')
  const hint = $('unitEstimate')

  return (draft: Draft, saved: boolean) => {
    const { symbol, buy, fraction, available, error } = draft
    const disabled = !available || !Number.isFinite(draft.balance)
    const value = fraction ? groupDecimal(draft.text) : amount.value
    if (amount.value !== value) amount.value = value
    const text = value || '0'
    if (label.dataset.value !== text) {
      label.dataset.value = text
      label.style.setProperty('--characters', String(text.length + 1))
    }
    const waiting = draft.empty
    const suffix = draft.isLimit ? (draft.resting ? ' at limit' : ' at market') : ''
    setText(hint, waiting ? 'Amount in USD' : error || '≈ ' + quantity(symbol, draft.quantity) + suffix)
    hint.classList.toggle('issue', !!error && !waiting && !!available)
    setText($('availableLabel'), buy ? 'Buying power' : 'Available')
    setText(balance, buy ? money(available) : quantity(symbol, available))
    balance.disabled = disabled
    for (const option of presets) {
      active(option.button, option.fraction === fraction)
      option.button.disabled = disabled
    }
    const submit = $('submit')
    submit.disabled = !!error
    setText(submit, (buy ? 'Buy ' : 'Sell ') + symbol + (draft.isLimit ? ' · Limit' : ''))
    summary(draft, saved)
  }
}
