import { birdeye } from './birdeye.ts'
import { helius } from './helius.ts'
import { historyCache } from './history.ts'
import { dailyOpens } from './opens.ts'
import { priceHub } from './prices.ts'
import { recentPrices } from './recent.ts'
import type { MarketData } from './routes.ts'

// The one place that picks where chart data comes from. To switch, implement
// LiveSource or HistorySource (see source.ts) and name it here.
export function marketData({ HELIUS_API_KEY, BIRDEYE_API_KEY }: NodeJS.ProcessEnv): MarketData {
  if (!HELIUS_API_KEY || !BIRDEYE_API_KEY) throw Error('Market data keys are missing')
  const recent = recentPrices()
  const history = historyCache(birdeye(BIRDEYE_API_KEY), recent)
  return { prices: priceHub(helius(HELIUS_API_KEY), dailyOpens(history), recent), history }
}
