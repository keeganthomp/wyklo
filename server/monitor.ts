import { createECDH } from 'node:crypto'
import { Firestore } from '@google-cloud/firestore'
import { setVapidDetails } from 'web-push'
import { alertStore } from './alerts/store.ts'
import { alertMonitor, monitorServer } from './alerts/monitor.ts'

function start() {
  const {
    ALERT_MONITOR,
    K_SERVICE,
    LIVE_TRADING,
    FIRESTORE_EMULATOR_HOST,
    HELIUS_API_KEY,
    VAPID_SUBJECT,
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY,
    PORT,
  } = process.env
  if (
    ALERT_MONITOR !== 'true' ||
    !K_SERVICE ||
    LIVE_TRADING !== 'false' ||
    FIRESTORE_EMULATOR_HOST ||
    !HELIUS_API_KEY ||
    !VAPID_SUBJECT ||
    !VAPID_PUBLIC_KEY ||
    !VAPID_PRIVATE_KEY
  )
    throw Error()
  setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
  const pair = createECDH('prime256v1')
  pair.setPrivateKey(Buffer.from(VAPID_PRIVATE_KEY, 'base64url'))
  if (pair.getPublicKey().toString('base64url') !== VAPID_PUBLIC_KEY) throw Error()

  const db = new Firestore()
  const server = monitorServer(alertMonitor(alertStore(db), HELIUS_API_KEY))
  server.listen(Number(PORT || 8080), '0.0.0.0')
  process.once('SIGTERM', () => {
    server.close(
      () => void db.terminate().catch(() => console.error('Monitor storage shutdown failed.')),
    )
  })
}

try {
  start()
} catch {
  console.error('Private alert monitor startup failed. Check configuration and runtime identity.')
  process.exit(1)
}
