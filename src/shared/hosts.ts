// Production serves pages and the API from separate hosts. Everywhere else shares one origin.
// Search and link previews always name the production site. Change both when hosting your own copy.
export const siteOrigin = 'https://wyklo.com'
export const apiOrigin = 'https://api.wyklo.com'

export const apiUrl = (path: string) =>
  (globalThis.location?.origin === siteOrigin ? apiOrigin : '') + path
