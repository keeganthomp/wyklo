import { assets, nameParts, symbols } from '../../src/market/assets.ts'

const unitedStates = ['US', 'AS', 'GU', 'MP', 'PR', 'UM', 'VI']
const europe =
  'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' ')
// Places the US sanctions as a whole, as far as a country code can tell.
const sanctioned = ['CU', 'IR', 'KP']
// Where each issuer says its stock tokens aren't available, checked on 27 December 2026.
const closed: Record<string, string[]> = {
  // https://support.kraken.com/articles/xstocks-faq
  xStocks: [...unitedStates, ...sanctioned, 'GB', 'CA', 'AU'],
  // https://learn.backpack.exchange/articles/what-is-backpack-securities
  'Backpack Securities': [...unitedStates, ...sanctioned, ...europe, 'GB', 'AE', 'JP'],
}

// The markets that real money can't trade from a country. A stock stays closed when nobody can say
// where someone is, or where its issuer allows it.
export const closedIn = (country = '') =>
  symbols.filter((symbol) => {
    if (!assets[symbol].stock) return false
    const places = closed[nameParts(symbol)[1]]
    return !places || !/^(?!XX)[A-Z]{2}$/.test(country) || places.includes(country)
  })
