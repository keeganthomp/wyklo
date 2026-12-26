// Production serves pages and the API from separate hosts. Everywhere else shares one origin.
// Search and link previews always name the production site. Change both when hosting your own copy.
export const siteOrigin = 'https://wyklo.com'
export const apiOrigin = 'https://api.wyklo.com'
export const repository = 'https://github.com/keeganthomp/wyklo'

export const apiUrl = (path: string) =>
  (globalThis.location?.origin === siteOrigin ? apiOrigin : '') + path

// Every address that opens the app itself.
export const isAppPath = (path: string) => path === '/app' || /^\/(room|chart)\//.test(path)

// A link keeps its target after the hash, so the server never sees it.
export const chartHash = '#chart='
export const roomHash = '#room='
export const hashTarget = (prefix: string) =>
  location.hash.startsWith(prefix) ? location.hash.slice(prefix.length) : undefined

// A chart's address holds its market and interval, then whatever its sender had on it. See
// chart/snapshot.ts. A pinned candle comes after the hash.
export function chartAddress(path: string) {
  const [, page, symbol, frame, snapshot] = path.match(/^(\/chart\/(\w+)\/(\w+))(?:\/([\w~-]+))?$/) ?? []
  return page ? { page, token: symbol + ':' + frame, snapshot } : undefined
}
export const linkedChart = () => hashTarget(chartHash) ?? chartAddress(location.pathname)?.token

// The build writes this page, and the server sends it for any address it doesn't know.
export const missingPage = '404.html'
