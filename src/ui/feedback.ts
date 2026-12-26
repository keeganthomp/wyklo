import { feedback } from '../shared/limits.ts'
import { post } from '../shared/api.ts'
import { $ } from './dom.ts'
import { close, dialog, modal, notify } from './dialogs.ts'

// Closing the dialog by accident never loses what someone wrote.
let draft = ''

async function send(message: string) {
  try {
    const { ok, status } = await post('/api/feedback', { message })
    if (ok) return
    return status === 429
      ? 'That’s all we can take right now. Try again later.'
      : 'Could not send. Try again in a moment.'
  } catch {
    return 'Could not connect. Check your connection.'
  }
}

export function openFeedback() {
  modal(
    'Feedback',
    `<form id="feedbackForm">
      <textarea id="feedbackText" rows="5" maxlength="${feedback.characters}" placeholder="What would make Wyklo better?" aria-label="Your feedback" aria-describedby="feedbackHint"></textarea>
      <p id="feedbackHint">Add your email if you’d like a reply.</p>
      <p id="feedbackError" role="alert" hidden></p>
      <button class="primary">Send</button>
    </form>`,
  )
  const form = $('feedbackForm')
  const field = $('feedbackText')
  const error = $('feedbackError')
  const button = form.querySelector('button')!
  const paint = () => (button.disabled = field.readOnly || !field.value.trim())
  field.value = draft
  field.oninput = () => {
    draft = field.value
    paint()
  }
  // Keep the phone keyboard up until the message is away.
  button.onpointerdown = (event) => event.preventDefault()
  field.onkeydown = (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) form.requestSubmit()
  }
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (button.disabled || field.readOnly) return
    const message = field.value.trim()
    if (!message) return
    field.readOnly = true
    button.ariaBusy = 'true'
    button.textContent = 'Sending…'
    paint()
    const problem = await send(message)
    if (!problem) draft = ''
    if (!form.isConnected || dialog.inert) return
    if (!problem) {
      close()
      return notify('Thanks. Your feedback is in.')
    }
    field.readOnly = false
    button.ariaBusy = null
    button.textContent = 'Try again'
    error.hidden = false
    error.textContent = problem
    paint()
  }
  paint()
  field.focus({ preventScroll: true })
}
