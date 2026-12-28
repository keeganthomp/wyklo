import { createHmac, timingSafeEqual } from 'node:crypto'
import { dayMs } from '../src/market/timeline.ts'
import { isAddress } from '../src/trading/contracts.ts'
import type { Sponsor } from '../worker/env.ts'
import { rpc, upstream } from '../worker/solana.ts'

// Kora holds the wallet that pays network fees, and signs for it. See infra/kora.

// Stop well before it is empty, so an order that was offered as covered still is.
const reserveLamports = 10_000_000
// Enough for a day of the most first buys one server covers, or thousands of ordinary orders.
const lowLamports = 50_000_000
const checkMs = 15_000
const signMs = 8000
const wakeMs = 1500
// Google's tokens last an hour.
const tokenMs = 45 * 60_000

// Kora runs privately on Cloud Run, which only lets in accounts it knows. Google vouches for this one.
function identity(audience: string) {
  let token: string | undefined
  let due = 0
  return async () => {
    if (!process.env.K_SERVICE) return undefined
    if (Date.now() >= due) {
      const url =
        'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience='
      const headers = { 'Metadata-Flavor': 'Google' }
      const signal = AbortSignal.timeout(2000)
      const response = await fetch(url + encodeURIComponent(audience), { headers, signal })
      if (!response.ok) throw Error('No identity')
      token = await response.text()
      due = Date.now() + tokenMs
    }
    return 'Bearer ' + token
  }
}

// The fee wallet, if this server is told to cover fees. A setting that is missing or wrong stops the server.
export function feeWallet(env: NodeJS.ProcessEnv): Sponsor | undefined {
  const { COVER_NETWORK_FEES, KORA_URL, KORA_WALLET, KORA_API_KEY, KORA_HMAC_SECRET, HELIUS_API_KEY } =
    env
  if (COVER_NETWORK_FEES === undefined || COVER_NETWORK_FEES === 'false') return undefined
  if (
    COVER_NETWORK_FEES !== 'true' ||
    !KORA_URL ||
    !URL.canParse(KORA_URL) ||
    !isAddress(KORA_WALLET) ||
    !KORA_API_KEY ||
    !KORA_HMAC_SECRET
  )
    throw Error()
  const mac = (text: string) => createHmac('sha256', KORA_HMAC_SECRET).update(text).digest('hex')
  const identify = identity(new URL(KORA_URL).origin)

  async function call<T>(method: string, params: object | undefined, timeout: number): Promise<T> {
    const body = { jsonrpc: '2.0', id: 1, method, params }
    const timestamp = String(Math.floor(Date.now() / 1000))
    const authorization = await identify()
    const { result, error } = await upstream<{ result?: T; error?: unknown }>(
      KORA_URL!,
      body,
      {
        ...(authorization && { authorization }),
        'x-api-key': KORA_API_KEY!,
        'x-timestamp': timestamp,
        'x-hmac-signature': mac(timestamp + JSON.stringify(body)),
      },
      timeout,
    )
    if (error || !result) throw Error('Kora refused')
    return result
  }

  let reminded = -Infinity
  // scripts/alerts.sh emails the owner when it sees this line. Only orders empty the wallet, and each one looks
  // here first.
  function remind(lamports: number) {
    if (lamports >= lowLamports || Date.now() < reminded + dayMs) return
    reminded = Date.now()
    console.info('The fee wallet is low.')
  }

  // Asking also wakes Kora when nobody has used it for a while. Orders aren't covered until it answers.
  async function check() {
    const [signer, balance] = await Promise.all([
      call<{ signer_address: string }>('getPayerSigner', undefined, wakeMs),
      rpc<{ value: number }>({ HELIUS_API_KEY }, 'getBalance', [KORA_WALLET]),
    ])
    remind(balance.value)
    return signer.signer_address === KORA_WALLET && balance.value >= reserveLamports
  }
  let checked: Promise<boolean> | undefined
  let due = 0
  return {
    wallet: KORA_WALLET,
    ready() {
      if (!checked || Date.now() >= due) {
        due = Date.now() + checkMs
        checked = check().catch(() => {
          due = 0
          return false
        })
      }
      return checked
    },
    async sign(transaction, user) {
      const params = { transaction, signer_key: KORA_WALLET, user_id: user }
      const { signed_transaction } = await call<{ signed_transaction: string }>(
        'signTransaction',
        params,
        signMs,
      )
      return signed_transaction
    },
    seal: mac,
    sealed(text, seal) {
      const expected = Buffer.from(mac(text))
      const given = Buffer.from(seal)
      return given.length === expected.length && timingSafeEqual(given, expected)
    },
  }
}
