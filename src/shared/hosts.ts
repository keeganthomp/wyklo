// Production serves pages and the API from separate hosts. Everywhere else shares one origin.
export const siteOrigin = 'https://wyklo.com'
export const apiOrigin = 'https://api.wyklo.com'

export const apiUrl = (path: string) =>
  (globalThis.location?.origin === siteOrigin ? apiOrigin : '') + path
