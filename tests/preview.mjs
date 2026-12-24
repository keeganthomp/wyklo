import { createAppServer } from '../server/http.ts'
import { marketData } from '../server/market/index.ts'
import worker from '../dist/server/index.js'
import { database } from './db.mjs'
import { demoMarket } from './demo-market.mjs'

const { env } = process
const real = env.HELIUS_API_KEY && env.BIRDEYE_API_KEY
const market = real ? marketData(env) : demoMarket()
const host = env.HOST || '127.0.0.1'
const port = Number(env.PORT || process.argv[process.argv.indexOf('--port') + 1]) || 4173
createAppServer(
  worker,
  { DB: database(), JUPITER_API_KEY: env.JUPITER_API_KEY, HELIUS_API_KEY: env.HELIUS_API_KEY },
  {
    liveTrading: env.LIVE_TRADING === 'true',
    market,
    connect: env.INSTANT_GATE ? [env.INSTANT_GATE, 'https://api.devnet.solana.com'] : [],
  },
).listen(port, host, () =>
  console.log(`Preview ready at http://${host}:${port} with ${real ? 'live' : 'synthetic'} prices`),
)
