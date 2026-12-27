import { randomBytes } from 'node:crypto'
import { createAppServer } from '../server/http.ts'
import { sanctions } from '../server/sanctions.ts'
import { marketData } from '../server/market/index.ts'
import worker from '../dist/server/index.js'
import { database } from './db.mjs'
import { sqlClaims } from '../worker/claims.ts'
import { demoMarket } from './demo-market.mjs'

const { env } = process
// The Worker bundle checks for a secure page before it uses cryptography.
globalThis.isSecureContext = true
const real = env.HELIUS_API_KEY && env.BIRDEYE_API_KEY
const market = real ? marketData(env) : demoMarket()
const host = env.HOST || '127.0.0.1'
const port = Number(env.PORT || process.argv[process.argv.indexOf('--port') + 1]) || 4173

// Rooms and feedback need the Firestore emulator.
async function demoStorage() {
  const [{ paperRooms }, { firestoreRooms }, { feedbackApi, feedbackStore }, { connect }] =
    await Promise.all([
      import('../server/room-access.ts'),
      import('../server/firestore.ts'),
      import('../server/feedback.ts'),
      import('./firestore.mjs'),
    ])
  const db = await connect()
  const { rooms } = paperRooms(randomBytes(32).toString('base64url'), async () => ({
    store: firestoreRooms(db),
    close: () => db.terminate(),
  }))
  return { rooms, feedback: feedbackApi(feedbackStore(db)) }
}
const storage = env.FIRESTORE_EMULATOR_HOST ? await demoStorage() : undefined
const trading =
  env.LIVE_TRADING === 'true'
    ? {
        claims: sqlClaims(database()),
        barred: sanctions(),
        JUPITER_API_KEY: env.JUPITER_API_KEY,
        HELIUS_API_KEY: env.HELIUS_API_KEY,
      }
    : undefined

createAppServer(
  worker,
  { rooms: storage?.rooms, trading },
  {
    market,
    feedback: storage?.feedback,
    network: 'local',
    // Stocks trade live only where their issuers allow it. Try another place with COUNTRY=US.
    country: env.COUNTRY || 'CH',
    connect: env.INSTANT_GATE ? [env.INSTANT_GATE, 'https://api.devnet.solana.com'] : [],
  },
).listen(port, host, () =>
  console.log(`Preview ready at http://${host}:${port} with ${real ? 'live' : 'synthetic'} prices`),
)
