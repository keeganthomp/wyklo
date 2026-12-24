import { roomRelay } from '../src/shared/limits.ts'
import type { Relay } from '../src/rooms/protocol.ts'
import { deadlines, payOff, waitFor } from './allowances.ts'
import type { Input } from './room-rules.ts'

// Cloudflare's relay carries cursors between browsers, so nobody in a room learns anyone
// else's address. Rooms work without it, only slower, so every failure here means "not now".
interface RelayKey {
  account: string
  id: string
  secret: string
  // Reads how much the relay has carried, and nothing else.
  usage: string
}

const issuer = 'https://rtc.live.cloudflare.com/v1/turn/keys/'
const usageQuery = `query ($account: string!, $since: Date!) {
  viewer { accounts(filter: { accountTag: $account }) {
    callsTurnUsageAdaptiveGroups(limit: 1, filter: { date_geq: $since }) { sum { egressBytes } }
  } }
}`
// One way in for most networks, and one that looks like web traffic for strict ones.
const routes = [':3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp']

function parseKey(json: string): RelayKey {
  const key = JSON.parse(json) as RelayKey
  const valid = [key.account, key.id, key.secret, key.usage].every(
    (part) => typeof part === 'string' && /^[\w.-]{16,256}$/.test(part),
  )
  if (!valid) throw Error('Invalid relay configuration.')
  return key
}

export function relay(json: string, send: typeof fetch = fetch) {
  const { account, id, secret, usage } = parseKey(json)
  const networks = deadlines(4096)
  const issued = new Map<string, number>()
  let checkedAt = -Infinity
  let checking: Promise<boolean> | undefined
  let timer: NodeJS.Timeout | undefined

  async function call(url: string, token: string, body?: object) {
    const response = await send(url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) throw Error()
    return response
  }
  // Cloudflare has no spending cap, so this is ours. A billing month is never longer than
  // the days counted here, so the total can only be too careful.
  async function measure() {
    const since = new Date(Date.now() - roomRelay.days * 86_400_000).toISOString().slice(0, 10)
    const variables = { account, since }
    const response = await call('https://api.cloudflare.com/client/v4/graphql', usage, {
      query: usageQuery,
      variables,
    })
    const { data } = await response.json()
    const groups = data.viewer.accounts[0].callsTurnUsageAdaptiveGroups
    const bytes = groups.length ? groups[0].sum.egressBytes : 0
    if (!Number.isFinite(bytes)) throw Error()
    return bytes < roomRelay.gigabytes * 1e9
  }
  function withinLimit() {
    if (!checking || Date.now() - checkedAt >= roomRelay.checkMs) {
      checkedAt = Date.now()
      checking = measure().catch(() => {
        console.error('Room relay usage check failed.')
        return false
      })
    }
    return checking
  }
  // A credential outlives the request that asked for it, so keep watching while any is live.
  async function watch() {
    for (const [name, until] of issued) if (until <= Date.now()) issued.delete(name)
    if (!issued.size) {
      clearInterval(timer)
      timer = undefined
    } else if (!(await withinLimit())) {
      for (const name of issued.keys())
        await call(`${issuer}${id}/credentials/${encodeURIComponent(name)}/revoke`, secret).then(
          () => issued.delete(name),
          () => console.error('Room relay credential was not revoked.'),
        )
    }
  }
  return async (network: string): Promise<Relay | null> => {
    const now = Date.now()
    const paid = networks.next(network, now)
    if (!network || waitFor(now, paid, roomRelay.network) > 0) return null
    networks.set(network, payOff(now, paid, roomRelay.network))
    if (!(await withinLimit())) return null
    try {
      const response = await call(`${issuer}${id}/credentials/generate-ice-servers`, secret, {
        ttl: roomRelay.lifeMs / 1000,
      })
      const { iceServers } = (await response.json()) as { iceServers: RTCIceServer[] }
      const server = iceServers.find((s) => s.username && s.credential)!
      const urls = [server.urls].flat().filter((url) => routes.some((route) => url.endsWith(route)))
      if (!urls.length) throw Error()
      issued.set(server.username!, now + roomRelay.lifeMs)
      timer ??= setInterval(() => void watch(), roomRelay.checkMs).unref()
      return {
        server: { urls, username: server.username, credential: server.credential },
        lifeMs: roomRelay.lifeMs,
      }
    } catch {
      console.error('Room relay credential failed.')
      return null
    }
  }
}

type Store = (body: Input, network: string) => Promise<unknown>
// The store refuses anyone who has left or been removed, so only a current seat gets this far.
export const relayedRooms =
  (rooms: Store, issue: ReturnType<typeof relay>): Store =>
  async (body, network) => {
    const reply = await rooms(body, network)
    if (body.op !== 'sync' || body.relay !== true) return reply
    return { ...(reply as Input), relay: await issue(network) }
  }
