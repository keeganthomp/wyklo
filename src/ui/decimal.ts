// Group the integer as text. Never round an edit or interpret a malformed
// pasted separator as permission to spend a larger amount.
const decimal = /^(?:\d*|\d{1,3}(?:,\d{3})+)(?:\.\d*)?$/
const plain = (text: string) => text.replaceAll(',', '')

export function groupDecimal(text: string) {
  if (text.length > 56 || !decimal.test(text)) return text
  const [integer, fraction] = plain(text).split('.')
  const whole = integer.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+$)/g, ',')
  return fraction === undefined ? whole : (whole || '0') + '.' + fraction
}

export function ungroupDecimal(value: string) {
  return decimal.test(value) ? plain(value) : value
}

export function decimalText({ value }: HTMLInputElement) {
  return ungroupDecimal(value).replace(/^(\d+)\.$/, '$1')
}

export function bindDecimal(input: HTMLInputElement, changed: () => void) {
  let regroup = false
  input.addEventListener('beforeinput', (event) => {
    // Only separators already in a valid field can move during an edit.
    regroup =
      decimal.test(input.value) &&
      (event.inputType.startsWith('delete') ||
        (event.inputType === 'insertText' && /^[\d.]+$/.test(event.data ?? '')))
    if (!regroup || input.selectionStart !== input.selectionEnd) return
    const pos = input.selectionStart!
    if (event.inputType === 'deleteContentBackward' && input.value[pos - 1] === ',')
      input.setSelectionRange(pos - 1, pos - 1)
    if (event.inputType === 'deleteContentForward' && input.value[pos] === ',')
      input.setSelectionRange(pos + 1, pos + 1)
  })
  input.oninput = () => {
    const { value, selectionStart } = input
    const raw = regroup ? plain(value) : value.trim().replace(/^\$\s*(?=\d)/, '')
    regroup = false
    const formatted = groupDecimal(raw)
    if (formatted !== value) {
      input.value = formatted
      // Preserve the number of editable characters to the right of the caret.
      if (selectionStart != null && selectionStart < value.length) {
        let right = plain(value.slice(selectionStart)).length
        let pos = formatted.length
        while (pos && right) if (formatted[--pos] !== ',') right--
        input.setSelectionRange(pos, pos)
      }
    }
    changed()
  }
}
