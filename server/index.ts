import type { Server } from 'node:http'
import { firestoreRooms } from './rooms/store.ts'
import { paperRooms } from './rooms/access.ts'
import { relay, relayedRooms } from './rooms/relay.ts'
import app from './app.ts'
import { createAppServer } from './http.ts'
import { postgres } from './storage/postgres.ts'
import { feeWallet } from './trading/kora.ts'
import { firestoreClaims } from './trading/firestore-claims.ts'
import { sanctions } from './trading/sanctions.ts'
import { sqlClaims } from './trading/claims.ts'
import { alertApi } from './alerts/api.ts'
import { feedbackApi, feedbackStore } from './feedback.ts'
import { marketData } from './market/index.ts'
import { sharedCharts, type SharedCharts } from './market/shared.ts'
import { firstChart } from '../src/market/feed.ts'
import type { Firestore } from '@google-cloud/firestore'

// Open price streams would hold the server up. Browsers reconnect to its replacement.
const endStreams = (server: Server) => setTimeout(() => server.closeAllConnections(), 5000).unref()

function openMarket(shared?: SharedCharts) {
  const market = marketData(process.env, shared)
  // Have the first chart ready, so the homepage can always bring it along.
  market.history.read(firstChart.symbol, firstChart.frame).catch(() => {})
  return market
}

async function start() {
  const { INSTANCE_CONNECTION_NAME, DB_USER, JUPITER_API_KEY, HELIUS_API_KEY, LIVE_TRADING, PORT } =
    process.env
  const liveTrading = LIVE_TRADING === 'true'
  const sponsor = feeWallet(process.env)
  if (sponsor && !liveTrading) throw Error()
  if (process.env.ROOM_STORE === 'firestore') {
    const emulator = process.env.FIRESTORE_EMULATOR_HOST
    if (
      !['true', 'false', undefined].includes(LIVE_TRADING) ||
      // A key without trading is a mistake, and trading needs a key and visitors it can tell apart.
      liveTrading !== !!JUPITER_API_KEY?.trim() ||
      (liveTrading && !process.env.EDGE_KEY) ||
      INSTANCE_CONNECTION_NAME ||
      DB_USER ||
      process.env.VAPID_PRIVATE_KEY ||
      process.env.ALERT_MONITOR ||
      (emulator && (process.env.K_SERVICE || !/^127\.0\.0\.1:\d+$/.test(emulator)))
    )
      throw Error()
    // Share a lazy server-only connection. No visitor's request opens
    // storage before it passes validation and admission.
    let connection: Promise<Firestore> | undefined
    function database() {
      return (connection ??= import('@google-cloud/firestore')
        .then(({ Firestore: Client }) => new Client(emulator ? { projectId: 'demo-wyklo' } : {}))
        .catch((error) => {
          connection = undefined
          throw error
        }))
    }
    async function disconnect() {
      const pending = connection
      connection = undefined
      await (await pending)?.terminate()
    }
    const market = openMarket(sharedCharts(database))
    const { RELAY_KEY } = process.env
    const issue = RELAY_KEY ? relay(RELAY_KEY) : undefined
    const { rooms, close } = paperRooms(process.env.ROOM_SIGNING_KEY ?? '', async () => {
      const store = firestoreRooms(await database())
      return { store: issue ? relayedRooms(store, issue) : store, close: disconnect }
    })
    const edgeKey = process.env.EDGE_KEY
    if (edgeKey !== undefined && !/^[\w-]{43}$/.test(edgeKey)) throw Error()
    const key = process.env.ALERTS_PUBLIC_KEY
    const alerts = key
      ? alertApi(key, async () => {
          const { alertStore } = await import('./alerts/store.ts')
          return alertStore(await database())
        })
      : undefined
    const feedback = feedbackApi(async (id, message) => feedbackStore(await database())(id, message))
    // Orders are rare, so open the store with the first one, like everything else here.
    const trading = liveTrading
      ? {
          claims: firestoreClaims(database),
          barred: sanctions(),
          report: console.info,
          sponsor,
          JUPITER_API_KEY,
          HELIUS_API_KEY,
        }
      : undefined
    const server = createAppServer(
      app,
      { rooms, trading },
      { alerts, feedback, market, edgeKey, network: emulator && 'local' },
    )
    server.listen(Number(PORT || 8080), emulator ? '127.0.0.1' : '0.0.0.0')
    process.once('SIGTERM', () => {
      endStreams(server)
      server.close(
        () =>
          void close()
            .finally(disconnect)
            .catch(() => console.error('Paper storage shutdown failed.')),
      )
    })
    return
  }
  if (process.env.ROOM_STORE) throw Error()
  if (!INSTANCE_CONNECTION_NAME || !DB_USER) throw Error()
  if (liveTrading && !JUPITER_API_KEY?.trim()) throw Error()

  const [{ AuthTypes, Connector, IpAddressTypes }, { Pool }] = await Promise.all([
    import('@google-cloud/cloud-sql-connector'),
    import('pg'),
  ])
  const connector = new Connector()
  const pool = new Pool({
    ...(await connector.getOptions({
      instanceConnectionName: INSTANCE_CONNECTION_NAME,
      authType: AuthTypes.IAM,
      ipType: IpAddressTypes.PRIVATE,
    })),
    database: 'wyklo',
    user: DB_USER,
    max: 4,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    options:
      '-c search_path=pg_catalog,wyklo -c statement_timeout=5000 -c lock_timeout=2500 -c idle_in_transaction_session_timeout=10000',
  })
  pool.on('error', () => console.error('Idle database connection lost'))
  const trading = liveTrading
    ? {
        claims: sqlClaims(postgres(pool)),
        barred: sanctions(),
        report: console.info,
        sponsor,
        JUPITER_API_KEY,
        HELIUS_API_KEY,
      }
    : undefined
  const server = createAppServer(app, { trading }, { market: openMarket() })
  server.listen(Number(PORT || 8080), '0.0.0.0')
  process.once('SIGTERM', () => {
    endStreams(server)
    server.close(() => {
      void pool.end().finally(() => connector.close())
    })
  })
}

// Provider errors can include credentials or database addresses.
start().catch(() => {
  console.error('Startup failed. Check configuration, service identity and storage access.')
  process.exit(1)
})
