import { frameKeys, periods } from '../src/market/timeline.ts'
import { drawingModes } from '../src/chart/drawings.ts'
import { creditLink } from '../src/shared/credit.ts'
import { renderIcons } from '../src/ui/icons.ts'

// Static controls need no client-side markup generation or SVG path table.
export function renderShell(html: string) {
  const buttons = (keys: string[]) => keys.map((k) => `<button>${k}</button>`).join('')
  const tools = {
    ...drawingModes,
    magnet: 'Snap to candle prices · Hold Alt or Option for free placement',
    eye: 'Show or hide drawings',
    undo: 'Undo drawing',
    redo: 'Redo drawing',
    trash: 'Clear drawings',
  }
  const toolbar = Object.entries(tools)
    .map(([key, title]) => {
      const divider = ['trend', 'magnet', 'undo'].includes(key) ? '<div class="divider"></div>' : ''
      const mode = Object.hasOwn(drawingModes, key) ? `value="${key}"` : ''
      const disabled = key === 'undo' || key === 'redo' ? 'disabled' : ''
      return `${divider}<button id="t-${key}" ${disabled} ${mode} title="${title}" aria-label="${title}"><i data-i="${key}"></i></button>`
    })
    .join('')
  const keypad =
    [...'123456789.0'].map((key) => `<button>${key}</button>`).join('') +
    '<button aria-label="Delete digit"><i data-i="backspace"></i></button>'
  return renderIcons(
    html
      .replace(/\n\s*/g, ' ')
      .replace('<!-- intervals -->', buttons(frameKeys))
      .replace('<!-- ranges -->', buttons(Object.keys(periods)))
      .replace('<!-- drawing tools -->', toolbar)
      .replaceAll('<!-- data credit -->', creditLink)
      .replace('<!-- keypad -->', keypad),
  )
}

// The trading vault only appears on the homepage of a build that has it.
export const renderHome = (html: string, instant: boolean) =>
  renderIcons(html).replace(/<!--instant-->(.*?)<!--\/instant-->/s, (_, section) =>
    instant ? section : '',
  )
