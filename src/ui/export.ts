import { errorText } from '../shared/format.ts'
import { reducedMotion } from '../shared/motion.ts'
import type { Chart } from '../chart/chart.ts'
import { chartImage } from '../chart/chart-image.ts'
import { dialog, dismiss, modal, toast } from './dialogs.ts'
import { $, phoneQuery } from './dom.ts'
import { icon } from './icons.ts'

const ios =
  /iPhone|iPad|iPod/.test(navigator.platform) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const hint = ios ? 'Try Files → Downloads' : 'Check Downloads'

function download(file: File, button: HTMLButtonElement) {
  const link = document.createElement('a')
  link.download = file.name
  const url = URL.createObjectURL(file)
  link.href = url
  link.hidden = true
  button.after(link)
  try {
    link.click()
    return url
  } finally {
    link.remove()
    // Dismissing the notice must not interrupt a pending browser download.
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

function preview(file: File) {
  const data = { files: [file] }
  modal(
    'Image preview',
    `<img id="chartPreview" alt="Exported chart">
    <button class="primary" id="imageAction"></button>`,
  )
  const url = URL.createObjectURL(file)
  $('chartPreview').src = url
  dialog.addEventListener('close', () => URL.revokeObjectURL(url), { once: true })
  const action = $('imageAction')
  function retry() {
    action.innerHTML = icon('download') + 'Download again'
    action.onclick = () => {
      download(file, action)
      toast(hint)
    }
  }
  if (!navigator.share || !navigator.canShare?.(data)) return retry()
  action.innerHTML = icon('share') + 'Share image'
  action.onclick = async () => {
    try {
      await navigator.share(data)
    } catch (error) {
      if ((error instanceof Error && error.name === 'AbortError') || !action.isConnected) return
      retry()
      toast('Can’t share. Try downloading instead.')
    }
  }
}

// Measure once, then animate only a copy of the PNG with transforms and opacity.
function snap(plot: HTMLElement, image: HTMLImageElement, notice: HTMLElement) {
  const from = plot.getBoundingClientRect()
  const to = notice.querySelector('img')!.getBoundingClientRect()
  const aspect = image.naturalWidth / image.naturalHeight
  const width = 0.88 * Math.min(from.width, from.height * aspect)
  if (!width) return
  const x = from.left + from.width / 2
  const y = from.top + from.height / 2
  const dx = to.left + to.width / 2 - x
  const dy = to.top + to.height / 2 - y
  const scale = Math.min(to.width, to.height * aspect) / width
  Object.assign(image.style, { width: width + 'px', left: x + 'px', top: y + 'px' })
  notice.append(image)
  notice.classList.add('snap')
  image.animate(
    [
      { opacity: 0, transform: 'scale(1.03)' },
      { opacity: 1, transform: 'scale(1)', offset: 0.16, easing: 'cubic-bezier(.38,0,.16,1)' },
      { opacity: 1, offset: 0.77 },
      { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
    ],
    480,
  ).onfinish = () => image.remove()
}

function confirmImage(chart: Chart, file: File, image: HTMLImageElement) {
  $('capture')?.remove()
  const notice = document.createElement('div')
  notice.id = 'capture'
  notice.setAttribute('popover', 'auto')
  notice.setAttribute('role', 'status')
  notice.innerHTML = `<button><span><small>${hint}</small></span><b>Open</b></button>`
  const button = notice.querySelector('button')!
  button.firstElementChild!.prepend(file.name)
  if (image.naturalWidth) button.prepend(image.cloneNode())
  const room = $('roomPanel')
  if (room && !room.inert && matchMedia(phoneQuery).matches) {
    notice.style.bottom =
      Math.min(innerHeight - 78, innerHeight - room.getBoundingClientRect().top + 12) + 'px'
  }
  document.body.append(notice)
  notice.showPopover?.()
  if (image.naturalWidth && !reducedMotion()) {
    snap(chart.el, image, notice)
  }
  let timer = setTimeout(expire, 7000)
  function expire() {
    if (!notice.isConnected) return
    if (document.hidden || notice.matches(':focus-within, :hover')) {
      timer = setTimeout(expire, 5000)
      return
    }
    notice.inert = true
    setTimeout(() => notice.remove(), 180)
  }
  function remove() {
    clearTimeout(timer)
    notice.remove()
  }
  notice.ontoggle = (event) => {
    if (event.newState === 'closed') remove()
  }
  button.onclick = () => {
    remove()
    preview(file)
  }
}

export async function saveChart(chart: Chart, button: HTMLButtonElement, drawings = false) {
  if (button.disabled) return
  button.disabled = true
  try {
    const file = await chartImage(chart, $('home').textContent, drawings)
    const image = new Image()
    image.alt = ''
    image.src = download(file, button)
    await Promise.all([image.decode().catch(() => {}), dialog.contains(button) && dismiss(dialog)])
    if (!dialog.open) confirmImage(chart, file, image)
  } catch (e) {
    toast(errorText(e, 'Image unavailable.'))
  } finally {
    button.disabled = false
  }
}
