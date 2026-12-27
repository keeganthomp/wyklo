const ring = 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0'
const shapes = {
  clock: ring + 'M12 6.5V12l3.5 2',
  people:
    'M15 20v-1.5a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5V20 M12 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M16 4.5a3.4 3.4 0 0 1 0 6.4 M17.5 14a5 5 0 0 1 4.5 5v1',
  send: 'M12 20V4M5 11l7-7 7 7',
  search: 'M17 17l4 4 M19 10.8a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  down: 'm6 9 6 6 6-6',
  star: 'M12 2.6l2.96 6.06 6.69.95-4.83 4.72 1.14 6.65L12 17.83l-5.96 3.15 1.14-6.65-4.83-4.72 6.69-.95z',
  share:
    'M12 15V3m-4 4 4-4 4 4M7 10H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-2',
  download: 'M12 3v12m-4-4 4 4 4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  link: 'm9 15 6-6m-5.5-1.5 2.7-2.7a5 5 0 1 1 7 7l-2.7 2.7m-2 2-2.7 2.7a5 5 0 1 1-7-7l2.7-2.7',
  expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5',
  reduce: 'M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5',
  x: 'M5 5l14 14M5 19 19 5',
  info: ring + 'M12 11v5.5M12 7.5h.01',
  eye: 'M2 12Q12-3 22 12 12 27 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hide: 'M3 3l18 18M4 8l-2 4q6 9 14 6m-6-12q7-2 12 6l-2 3',
  check: 'm4 12 5 5L20 6',
  copy: 'M11 8h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM5 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2',
}
// The path money takes, on the homepage and in the instant trading panel.
export const vaultShapes = {
  wallet: 'M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 7a2 2 0 0 1 2-2h10v2M16 13.5h.01',
  lock: 'M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6zM12 14.5v2',
  candles: 'M7 4v3m0 8v4M4.500 7h5v8h-5zM17 5v4m0 7v3M14.500 9h5v7h-5z',
}
export function svg(name: string, path: string) {
  return `<svg class="i ${name}" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`
}

export const icon = (name: keyof typeof shapes) => svg(name, shapes[name])

export function renderIcons(html: string) {
  // Icons used only in the initial HTML are removed from the browser bundle.
  const fixed = {
    swap: 'm8 9 4-4 4 4M8 15l4 4 4-4',
    chat: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-5 3v-3a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM8 11h.01M12 11h.01M16 11h.01',
    cross: 'M12 2v6m0 8v6M2 12h6m8 0h6m-10 0h.01',
    trend: 'M6 17 18 6M7 18.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M21 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    horizontal: 'M2 12h8m4 0h8m-8 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    fib: 'M3 5h18M3 10h14M3 15h18M3 20h10',
    rect: 'M7 5h10M7 19h10M4 8v8m16-8v8M2 3h4v4H2zM18 3h4v4h-4zM2 17h4v4H2zM18 17h4v4h-4z',
    brush: 'M4 14C0 22 12 14 14 8S10 2 8 9s-3 15 4 9 7-9 7-6-5 9 3 5',
    text: 'M5 8V4h14v4m-7-4v16m-3 0h6',
    ruler: 'M2 16 16 2l6 6L8 22zM6 12l3 3m1-7 2 2m2-6 3 3',
    magnet: 'M4 4v10a8 8 0 0 0 16 0V4h-5v10a3 3 0 0 1-6 0V4zM4 9h5m6 0h5',
    trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7',
    redo: 'M15 5 21 11l-6 6m6-6H10q-7 0-7 8',
    undo: 'M9 5 3 11l6 6m-6-6h11q7 0 7 8',
    backspace:
      'M9 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-1.5-.7L2 12l5.5-6.3A2 2 0 0 1 9 5z M12 9l6 6m0-6-6 6',
    buy: ring + 'M8 12h8M12 8v8',
    sell: ring + 'M8 12h8',
    pie: 'M10 3A9.25 9.25 0 1 0 21 14H10z M14 2.5a9.25 9.25 0 0 1 7.5 7.5H14z',
    bell: 'M18 9a6 6 0 0 0-12 0c0 6-2.5 6.2-2.5 8h17C20.5 15 18 15 18 9M10 20a2.3 2.3 0 0 0 4 0',
    settings:
      'M10 2h4l.6 2.4 2.2 1.2 2.4-.6 2 3.5-1.8 1.9v3.1l1.8 2-2 3.5-2.4-.6-2.2 1.2L14 22h-4l-.7-2.4-2.2-1.2-2.3.6-2-3.5 1.8-2v-3.1L2.8 8.5l2-3.5 2.3.6 2.2-1.2z M15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0',
    plus: 'M12 4v16M4 12h16',
    keyboard: 'M2 5h20v14H2zM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M9 15h6',
  }
  const paths: Record<string, string> = { ...fixed, ...vaultShapes, ...shapes }
  return html.replace(/<i data-i="([^"]+)"><\/i>/g, (_, name: string) => {
    if (!Object.hasOwn(paths, name)) throw Error('Unknown icon ' + name)
    return svg(name, paths[name])
  })
}
