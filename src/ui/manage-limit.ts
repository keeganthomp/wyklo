import { checkPricePrecision } from '../market/assets.ts'
import { dateTime, errorText, money, price, quantity, size, val } from '../shared/format.ts'
import type { LimitOrder } from '../trading/contracts.ts'
import { limitIssue, type PaperOrder } from '../trading/paper.ts'
import { bindDecimal, decimalText, groupDecimal } from './decimal.ts'
import { hasKeyboard, $, on, setText } from './dom.ts'
import { close, confirmAction, dialog, modal } from './dialogs.ts'

// What an order's sheet can do, on paper or live.
export interface LimitActions<T extends PaperOrder> {
  has(order: T): boolean
  move(order: T, limit: number): Promise<void> | void
  // Says what it is waiting for, if anything.
  cancel(order: T, waiting: (text: string) => void): Promise<void> | void
  done(message: string): void
}

export const reserved = ({ symbol, buy, amount }: PaperOrder) =>
  buy ? money(amount) : quantity(symbol, amount)

// A drag and a tap both end here. Moving an order takes a tap on Update. A paper order asks before it is
// canceled, and a live one leaves that to the wallet, so canceling is one tap and one approval.
export function manageLimit<T extends PaperOrder & Partial<LimitOrder>>(
  order: T,
  draft: string | undefined,
  { has, move, cancel, done }: LimitActions<T>,
  market: () => number | undefined,
) {
  const { symbol, buy, amount, limit, expires, state } = order
  const side = buy ? 'Buy' : 'Sell'
  const current = price(symbol, limit)
  const held = reserved(order)
  const valid = () => dialog.open && !dialog.inert && has(order)
  const line = (label: string, value: string) =>
    `<div class="between subtle">${label}<strong>${value}</strong></div>`
  let busy = false
  // Run one step from its button, and leave the reason in the sheet if it doesn't work out.
  async function run(
    button: HTMLButtonElement,
    step: (waiting: (text: string) => void) => Promise<void> | void,
    message: string,
  ) {
    if (busy || !valid()) return
    const note = $('limitNote')
    const label = button.textContent
    // Someone can close the sheet, or open another, while the wallet is still asking.
    const here = () => note.isConnected !== false && dialog.open && !dialog.inert
    busy = true
    try {
      const pending = step((text) => {
        button.ariaBusy = 'true'
        setText(button, text)
      })
      if (pending) await pending
      if (here()) close()
      done(message)
    } catch (error) {
      const why = errorText(error, '') || 'That didn’t go through. Try again.'
      // A sheet that has moved on already says where the order stands.
      if (here()) setText(note, why)
      else if (!dialog.open || dialog.inert) done(why)
    } finally {
      busy = false
      button.ariaBusy = 'false'
      setText(button, label)
    }
  }
  function cancelLive(button: HTMLButtonElement) {
    void run(button, (waiting) => cancel(order, waiting), held + ' is back in your wallet')
  }
  // The order is over and only its money is left, so there is nothing to change.
  function takeBack() {
    modal(
      side + ' ' + symbol + ' limit',
      `${line('Yours to take back', held)}
       <p id="limitNote" role="status">This order is canceled. Approve once more to return its money to your wallet.</p>
       <button id="cancelLimit" class="primary">Return to wallet</button>`,
      'orders',
    )
    on('cancelLimit', () => cancelLive($('cancelLimit')))
  }
  function open(value = draft ?? current.slice(1)) {
    modal(
      side + ' ' + symbol + ' limit',
      `${line('Amount', held + ' <span id="limitGets"></span>')}
       ${expires ? line('Expires', dateTime(expires)) : ''}
       <label class="field">Limit price<input id="newLimit" inputmode="decimal" autocomplete="off" aria-describedby="limitNote">USD</label>
       <p id="limitNote" role="status"></p>
       <button id="applyLimit" class="primary">Update limit</button>
       <button id="cancelLimit">Cancel order</button>`,
      'orders',
    )
    const input = $('newLimit')
    const action = $('applyLimit')
    input.value = groupDecimal(value)
    function update() {
      const target = val(decimalText(input))
      const mark = market()
      const issue =
        target && target !== limit && mark ? limitIssue({ symbol, buy, limit: target }, mark) : ''
      action.disabled = !target || target === limit || !!issue
      setText($('limitNote'), '')
      setText(
        $('limitGets'),
        target ? '≈ ' + (buy ? size(symbol, amount / target) : money(amount * target)) : '',
      )
      // The button says what to do next, so nothing moves while someone types.
      setText(action, issue || (action.disabled ? 'Update limit' : 'Update from ' + current))
    }
    bindDecimal(input, update)
    update()
    if (!draft && hasKeyboard()) input.select()
    action.onclick = () => {
      const text = decimalText(input)
      const target = val(text)
      if (action.disabled) return
      void run(
        action,
        (waiting) => {
          checkPricePrecision(symbol, target, text)
          const moving = move(order, target)
          if (moving) waiting('Updating')
          return moving
        },
        'Limit updated to ' + price(symbol, target),
      )
    }
    on('cancelLimit', () => {
      if (!valid()) return
      if (expires) return cancelLive($('cancelLimit'))
      confirmAction(
        'Cancel ' + symbol + ' limit?',
        'Keep order',
        'Cancel ' + side.toLowerCase() + ' at ' + current,
        (yes) => {
          if (!valid()) return
          if (!yes) return open(input.value)
          void cancel(order, () => {})
          close()
          done('Paper order canceled')
        },
        'orders',
      )
    })
  }
  if (state === 'returning') takeBack()
  else open()
}
