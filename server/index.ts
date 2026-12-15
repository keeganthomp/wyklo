import { AuthTypes, Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector'
import { Pool } from 'pg'
import { Firestore } from '@google-cloud/firestore'
import { firestoreRooms } from './firestore.ts'
import { lockedRooms } from './room-access.ts'
import { roomGate } from '../worker/room-gate.ts'
import worker from '../worker/index.ts'
import { createAppServer } from './http.ts'
import { postgres } from './postgres.ts'

async function start() {
  const { INSTANCE_CONNECTION_NAME, DB_USER, JUPITER_API_KEY, SOLANA_RPC_URL, LIVE_TRADING, PORT } =
    process.env
  const liveTrading = LIVE_TRADING === 'true'
  if (process.env.ROOM_STORE === 'firestore') {
    // No upgrade to Live is possible in this mode, even with a mistaken env change.
    const emulator = process.env.FIRESTORE_EMULATOR_HOST
    if (
      (LIVE_TRADING && LIVE_TRADING !== 'false') ||
      INSTANCE_CONNECTION_NAME ||
      DB_USER ||
      JUPITER_API_KEY ||
      SOLANA_RPC_URL ||
      process.env.TRUST_EDGE === 'true' ||
      (emulator && (process.env.K_SERVICE || !/^127\.0\.0\.1:\d+$/.test(emulator)))
    )
      throw Error()
    const db = new Firestore(emulator ? { projectId: 'demo-wyklo' } : {})
    const store = firestoreRooms(db)
    const rooms = lockedRooms(
      async (body, client) => store(body, await roomGate(client, body)),
      process.env.ROOM_SIGNING_KEY ?? '',
      process.env.ROOM_HOST_HASHES?.split(':') ?? [],
    )
    const server = createAppServer(worker, { rooms })
    server.listen(Number(PORT || 8080), emulator ? '127.0.0.1' : '0.0.0.0')
    process.once('SIGTERM', () => server.close(() => void db.terminate()))
    return
  }
  if (process.env.ROOM_STORE && process.env.ROOM_STORE !== 'postgres') throw Error()
  if (!INSTANCE_CONNECTION_NAME || !DB_USER) throw Error()
  if (
    liveTrading &&
    (!JUPITER_API_KEY?.trim() || !SOLANA_RPC_URL || new URL(SOLANA_RPC_URL).protocol !== 'https:')
  )
    throw Error()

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
  const env = { DB: postgres(pool), JUPITER_API_KEY, SOLANA_RPC_URL }
  const server = createAppServer(worker, env, {
    liveTrading,
    trustedEdge: process.env.TRUST_EDGE === 'true',
  })
  server.listen(Number(PORT || 8080), '0.0.0.0')
  process.once('SIGTERM', () => {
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
