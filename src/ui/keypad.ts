import { icon } from './icons.ts'

// Keep decimal text intact until validation, including trailing zeros.
export function editDecimal(value: string, key: string, replace = false) {
  if (key === 'Backspace') return value.slice(0, -1)
  if (replace) value = ''
  if (key === '.') return value.includes('.') ? value : (value || '0') + '.'
  return (value === '0' ? '' : value) + key
}

export function orderKeypad(
  panel: HTMLDialogElement,
  pad: HTMLElement,
  amount: HTMLInputElement,
  limit: HTMLInputElement,
) {
  const mobile = matchMedia('(max-width: 800px), (pointer: coarse)')
  const inputs = [amount, limit]
  let field = amount
  let replace = false

  function select(input: HTMLInputElement, overwrite = false) {
    field = input
    replace = overwrite
    pad.setAttribute('aria-label', input === amount ? 'Amount keypad' : 'Limit price keypad')
    for (const el of inputs)
      el.parentElement!.classList.toggle('editing', mobile.matches && el === input)
  }

  function layout() {
    panel.classList.toggle('touch', mobile.matches)
    pad.hidden = !mobile.matches
    for (const input of inputs) {
      input.readOnly = mobile.matches
      input.inputMode = mobile.matches ? 'none' : 'decimal'
    }
    select(field)
  }

  function enter(key: string) {
    field.value = editDecimal(field.value, key, replace)
    replace = false
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }

  pad.innerHTML =
    [...'123456789.0'].map((k) => '<button>' + k + '</button>').join('') +
    '<button aria-label="Delete digit">' +
    icon('backspace') +
    '</button>'
  // A fast tap can finish before the first frame of a CSS :active transition.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  function press(button: HTMLButtonElement | null) {
    if (!button || reduced.matches) return
    button.getAnimations().forEach((a) => a.cancel())
    button.animate(
      [
        {
          transform: 'scale(.91)',
          backgroundColor: 'rgb(255 255 255 / 12%)',
          offset: 0.24,
          easing: 'cubic-bezier(.18,.75,.25,1)',
        },
      ],
      230,
    )
  }
  pad.onpointerdown = (e) => press((e.target as Element).closest('button'))
  pad.onclick = (e) => {
    const button = (e.target as Element).closest('button')
    if (!button) return
    if (!e.detail) press(button)
    enter(button.textContent || 'Backspace')
  }
  panel.addEventListener('keydown', (e) => {
    if (!mobile.matches || e.ctrlKey || e.metaKey || e.altKey) return
    if (/^(?:[0-9.,]|Backspace)$/.test(e.key)) {
      e.preventDefault()
      enter(e.key === ',' ? '.' : e.key)
    }
  })
  for (const input of inputs) {
    input.addEventListener('focus', () => {
      if (input !== field) select(input, true)
    })
    input.addEventListener('click', () => {
      if (mobile.matches) select(input, true)
    })
  }
  mobile.addEventListener('change', layout)
  layout()
  return select
}
