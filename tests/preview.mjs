import { randomBytes } from 'node:crypto'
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

// Rooms need the Firestore emulator. Each run makes its own host code.
async function demoRooms() {
  const [{ paperRooms }, { firestoreRooms }, { sha256 }, { connect }] = await Promise.all([
    import('../server/room-access.ts'),
    import('../server/firestore.ts'),
    import('../server/hash.ts'),
    import('./firestore.mjs'),
  ])
  const code = randomBytes(32).toString('base64url')
  console.log('Host code for chart rooms: ' + code)
  return paperRooms(
    randomBytes(32).toString('base64url'),
    [sha256(code).toString('base64url')],
    async () => {
      const db = await connect()
      return { store: firestoreRooms(db), close: () => db.terminate() }
    },
  )
}

createAppServer(
  worker,
  env.FIRESTORE_EMULATOR_HOST
    ? { rooms: (await demoRooms()).rooms }
    : { DB: database(), JUPITER_API_KEY: env.JUPITER_API_KEY, HELIUS_API_KEY: env.HELIUS_API_KEY },
  {
    liveTrading: env.LIVE_TRADING === 'true',
    market,
    connect: env.INSTANT_GATE ? [env.INSTANT_GATE, 'https://api.devnet.solana.com'] : [],
  },
).listen(port, host, () =>
  console.log(`Preview ready at http://${host}:${port} with ${real ? 'live' : 'synthetic'} prices`),
)
