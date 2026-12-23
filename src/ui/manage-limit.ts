import { checkPricePrecision } from '../market/assets.ts'
import { money, price, quantity, val } from '../shared/format.ts'
import { replaceLimit, type PaperAccount, type PaperOrder } from '../trading/paper.ts'
import { bindDecimal, decimalText, groupDecimal } from './decimal.ts'
import { $, on, setText } from './dom.ts'
import { close, confirmAction, dialog, modal } from './dialogs.ts'

// A drag and a tap both end at this explicit confirmation. The order object
// is the identity, never a row number that can change while the sheet is open.
export function manageLimit(
  order: PaperOrder,
  draft: string | undefined,
  account: () => PaperAccount,
  mark: () => number | undefined,
  changed: (message: string) => void,
) {
  const { symbol, buy, amount, limit } = order
  const side = buy ? 'Buy' : 'Sell'
  const current = price(symbol, limit)
  const held = buy ? money(amount) : quantity(symbol, amount)
  const original = current.slice(1)
  const valid = () => dialog.open && !dialog.inert && account().orders.includes(order)
  function open(value = draft ?? original) {
    modal(
      side + ' ' + symbol + ' limit',
      `<div class="between subtle">Current limit<strong>${current}</strong></div>
       <div class="between subtle">Reserved<strong>${held}</strong></div>
       <label class="field">New price<input id="newLimit" inputmode="decimal" autocomplete="off" aria-describedby="limitNote">USD</label>
       <p id="limitNote" role="status"></p>
       <button id="applyLimit" class="primary">Update limit</button>
       <button id="cancelLimit">Cancel order</button>`,
      'orders',
    )
    const input = $('newLimit')
    const action = $('applyLimit')
    const note = $('limitNote')
    input.value = groupDecimal(value)
    function update() {
      const target = val(decimalText(input))
      action.disabled = !target || target === limit
      setText(
        note,
        !target
          ? 'Enter a positive price.'
          : (buy
              ? 'Buy about ' + quantity(symbol, amount / target)
              : 'Sell for about ' + money(amount * target)) + ' at this limit.',
      )
    }
    bindDecimal(input, update)
    update()
    if (!draft && !matchMedia('(pointer: coarse)').matches) input.select()
    action.onclick = () => {
      if (!valid() || action.disabled) return
      try {
        const text = decimalText(input)
        const target = val(text)
        if (target) checkPricePrecision(symbol, target, text)
        replaceLimit(account(), order, target, mark())
        close()
        changed('Limit updated to ' + price(symbol, target))
      } catch (error) {
        setText(note, error instanceof Error ? error.message : 'Could not update the order.')
      }
    }
    on('cancelLimit', () => {
      if (!valid()) return
      confirmAction(
        'Cancel ' + symbol + ' limit?',
        'Keep order',
        'Cancel ' + side.toLowerCase() + ' at ' + current,
        (yes) => {
          if (!valid()) return
          if (!yes) return open(input.value)
          const orders = account().orders
          orders.splice(orders.indexOf(order), 1)
          close()
          changed('Paper order canceled')
        },
        'orders',
      )
    })
  }
  open()
}
