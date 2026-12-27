import { birdeye } from './birdeye.ts'
import { helius } from './helius.ts'
import { historyCache } from './history.ts'
import { dailyOpens } from './opens.ts'
import { priceHub } from './prices.ts'
import { recentPrices } from './recent.ts'
import type { MarketData } from './routes.ts'
import type { SharedCharts } from './shared.ts'
import { shareCounts } from './shares.ts'

// The one place that picks where chart data comes from. To switch, implement
// LiveSource or HistorySource (see source.ts) and name it here.
export function marketData(
  { HELIUS_API_KEY, BIRDEYE_API_KEY }: NodeJS.ProcessEnv,
  shared?: SharedCharts,
): MarketData {
  if (!HELIUS_API_KEY || !BIRDEYE_API_KEY) throw Error('Market data keys are missing')
  const recent = recentPrices()
  const live = helius(HELIUS_API_KEY)
  const shares = shareCounts(live.scales)
  const history = historyCache(birdeye(BIRDEYE_API_KEY), recent, shares, shared)
  return { prices: priceHub(live, dailyOpens(history), recent, shares), history }
}
