import {
  isViewport,
  type RequestRoom,
  type Peer,
  type Cursor,
  type Relay,
  type Viewport,
} from './protocol.ts'
import { roomSize } from '../shared/limits.ts'
import { canBridge } from './sync.ts'

interface PeerLink {
  pc: RTCPeerConnection
  at: number
  offer?: string
  channel?: RTCDataChannel
  sent?: boolean
  accepted?: boolean
  refresh?: number
  bridgeUntil?: number
}
interface Sample {
  from: string
  cursor: Cursor | null
}
// What the host last saw. A guest who has seen less asks the server.
export interface Beacon {
  revision: number
  people: string
}
type Packet = Sample & { seq: number }
const protocol = 'wyklo.motion.2'
// Ask again this long after the relay was refused, and stop using a pass this long before it ends.
const relayRetryMs = 20_000
const relayMarginMs = 60_000
// One data channel per guest, always through the relay, so nobody sees another's address.
// Motion is expendable. The server owns edits and roles.
export function links(
  host: string,
  me: string,
  request: RequestRoom,
  receive: (id: string, cursor: Cursor | null) => Cursor | null | undefined,
  wake: () => void,
  onView?: (view: Viewport) => void,
  onTyping?: (id: string) => void,
  onBeacon?: (news: Beacon) => void,
) {
  const peers = new Map<string, PeerLink>()
  const owner = host === me
  // A channel still says it is open after its connection drops, as when a phone changes network.
  // The server carries motion until the link returns or a new one replaces it.
  const open = (p?: PeerLink): p is PeerLink & { channel: RTCDataChannel } =>
    p?.channel?.readyState === 'open' && !['disconnected', 'failed'].includes(p.pc.connectionState)
  const pending = new Map<string, Packet>()
  let timer: number | undefined
  let sequence = 0
  let latestView = ''
  let viewRepairs = 0
  let fast = true
  let announceAt = 0
  let pass: { server: RTCIceServer; until: number } | undefined
  let askAt = 0
  function broadcast(data: string, except?: string, modern = false) {
    for (const [id, p] of peers)
      if (
        id !== except &&
        open(p) &&
        (!modern || p.channel.protocol === protocol) &&
        p.channel.bufferedAmount < 16384
      ) {
        try {
          p.channel.send(data)
        } catch {
          /* A closing channel must never interrupt a local edit. */
        }
      }
  }
  // A visible host can fan server-only cursors out to direct guests. Advertise
  // only after a successful sync. Suspension, a lost channel or an old host
  // leaves each guest's original HTTP relay working independently.
  function announce(bridge: boolean) {
    broadcast(JSON.stringify({ bridge, seq: ++sequence }), undefined, true)
  }
  function visibility() {
    announceAt = 0
    if (document.hidden) announce(false)
  }
  if (owner) document.addEventListener('visibilitychange', visibility)
  function view(viewport: Viewport) {
    if (!owner || !isViewport(viewport)) return
    latestView = JSON.stringify({ view: viewport, seq: ++sequence })
    viewRepairs = 3
    broadcast(latestView, undefined, true)
  }
  // A hint, never a message. It carries only who is writing, and a lost one is harmless.
  function typing(from = me, except?: string) {
    broadcast(JSON.stringify({ typing: from }), except, true)
  }
  const beacon = (news: Beacon) => broadcast(JSON.stringify({ news }), undefined, true)
  function relay(from: string, cursor: Cursor | null) {
    if (!owner || !fast || document.hidden || open(peers.get(from))) return
    broadcast(JSON.stringify({ from, cursor, seq: ++sequence, relayed: true }), from, true)
  }
  function bridged() {
    const p = peers.get(host)
    return !owner && fast && open(p) && performance.now() < (p.bridgeUntil ?? 0)
  }
  // Relay a burst in one message per guest, retaining only the latest sample per author.
  // A drawing can already fill a packet: send it immediately, as with small rooms.
  function flush() {
    timer = undefined
    if (!pending.size) return
    if (
      pending.size === 1 ||
      [...peers.values()].some(
        (p) => open(p) && p.channel.protocol !== protocol && p.channel.protocol !== 'wyklo.motion.1',
      )
    ) {
      for (const sample of pending.values()) broadcast(JSON.stringify(sample), sample.from)
    } else {
      const batch = Array.from(pending.values(), ({ from, seq, cursor }) => [
        from,
        seq,
        cursor!.symbol,
        cursor!.p,
        cursor!.t,
      ])
      broadcast(JSON.stringify(batch))
    }
    pending.clear()
  }
  function send(message: Sample | { refresh: true }, except?: string) {
    if (!peers.size) return
    if ('refresh' in message) return broadcast(JSON.stringify(message), except)
    const sample = { ...message, seq: ++sequence }
    const { from, cursor } = sample
    if (owner && except && cursor && !cursor.line && peers.size >= 3 && !document.hidden) {
      pending.set(from, sample)
      timer ??= setTimeout(flush, 8)
    } else {
      pending.delete(from)
      broadcast(JSON.stringify(sample), except)
    }
  }
  function drop(id: string) {
    const p = peers.get(id)
    peers.delete(id)
    pending.delete(id)
    clearTimeout(p?.refresh)
    p?.pc.close()
  }
  // True once each time a pass is due, for the next poll to ask with.
  function needsRelay() {
    const now = Date.now()
    if (!window.RTCPeerConnection || pass || now < askAt) return false
    askAt = now + relayRetryMs
    return true
  }
  async function connect(id: string, server: RTCIceServer, offer?: string) {
    drop(id)
    const pc = new RTCPeerConnection({ iceServers: [server], iceTransportPolicy: 'relay' })
    const p: PeerLink = { pc, offer, at: Date.now() }
    peers.set(id, p)
    function attach(channel: RTCDataChannel) {
      p.channel = channel
      channel.onopen = () => {
        announceAt = 0
        if (latestView && channel.protocol === protocol) viewRepairs = 3
        wake()
      }
      channel.onclose = wake
      // Unordered channels may deliver an older cursor after a newer one or a clear.
      const latest = new Map<string, number>()
      function accept(m: Packet) {
        const from = owner ? id : m.from
        if (from === me) return
        if (m.seq !== undefined && (!Number.isSafeInteger(m.seq) || m.seq <= (latest.get(from) ?? 0)))
          return
        const cursor = receive(from, m.cursor)
        if (cursor === undefined) return
        if (m.seq !== undefined) latest.set(from, m.seq)
        if (owner) send({ from, cursor }, id)
      }
      let credit = 120
      let last = performance.now()
      let viewSeq = 0
      let bridgeSeq = 0
      let nextRefresh = 0
      function refresh() {
        p.refresh = undefined
        nextRefresh = performance.now() + 180
        wake()
        if (owner) send({ refresh: true }, id)
      }
      function requestRefresh(now: number) {
        if (p.refresh !== undefined) return
        if (now >= nextRefresh) refresh()
        else p.refresh = setTimeout(refresh, nextRefresh - now)
      }
      channel.onmessage = ({ data }) => {
        if (peers.get(id) !== p || typeof data !== 'string' || data.length > 5000) return
        // Bound work before parsing. A host may multiplex the other eleven participants.
        const now = performance.now()
        const rate = owner ? 120 : 800
        credit = Math.min(rate, credit + ((now - last) * rate) / 1000)
        last = now
        if (credit < 1) return
        credit--
        try {
          const m = JSON.parse(data)
          if ('bridge' in m || 'view' in m) {
            if (owner || channel.protocol !== protocol || !Number.isSafeInteger(m.seq)) return
            if (typeof m.bridge === 'boolean' && m.seq > bridgeSeq) {
              bridgeSeq = m.seq
              if (!m.bridge && bridged()) requestRefresh(now)
              p.bridgeUntil = m.bridge ? now + 1600 : 0
            }
            if (m.seq > viewSeq && isViewport(m.view)) {
              viewSeq = m.seq
              onView?.(m.view)
            }
            return
          }
          if (typeof m.typing === 'string') {
            const from = owner ? id : m.typing
            if (from !== me) onTyping?.(from)
            if (owner) typing(from, id)
            return
          }
          if (m.refresh) return requestRefresh(now)
          if (m.news) {
            if (!owner) onBeacon?.(m.news)
            return
          }
          if (m.relayed && !bridged()) return
          if (Array.isArray(m)) {
            if (!owner && m.length <= roomSize.people)
              for (const [from, seq, symbol, point, t] of m)
                accept({ from, seq, cursor: { symbol, p: point, t } })
          } else if ('cursor' in m) accept(m)
        } catch {
          /* Drop malformed transient data. */
        }
      }
    }
    pc.onconnectionstatechange = wake
    pc.ondatachannel = (e) => {
      if (owner && !p.channel) attach(e.channel)
      else e.channel.close()
    }
    if (owner) await pc.setRemoteDescription({ type: 'offer', sdp: offer + '\r\n' })
    else attach(pc.createDataChannel('live', { protocol, ordered: false, maxRetransmits: 0 }))
    // The first relay address to arrive is a working one. Waiting for more only adds delay.
    const reached = new Promise<boolean>((resolve) => {
      pc.onicecandidate = (e) => resolve(!!e.candidate?.candidate)
      setTimeout(resolve, 4000, false)
    })
    await pc.setLocalDescription()
    const relayed = await reached
    if (peers.get(id) !== p) return
    // Leave an unreachable relay for the next attempt. The server carries motion until then.
    if (!relayed) return
    await request(owner ? 'answer' : 'offer', { peer: id, offer, sdp: pc.localDescription!.sdp })
    p.sent = true
  }
  function sync(people: Peer[], elapsed = 0, granted?: Relay | null) {
    if (!window.RTCPeerConnection) return
    if (pass && Date.now() >= pass.until) {
      pass = undefined
      askAt = 0
      for (const id of peers.keys()) drop(id)
    }
    if (granted) pass = { server: granted.server, until: Date.now() + granted.lifeMs - relayMarginMs }
    for (const id of peers.keys()) if (!people.some((a) => a.id === id)) drop(id)
    const healthy = canBridge(fast, elapsed)
    if (owner && fast !== healthy) {
      if (!healthy) announce(false)
      announceAt = 0
    }
    fast = healthy
    if (owner) {
      for (const { id, offer } of people) {
        if (pass && offer && peers.get(id)?.offer !== offer)
          connect(id, pass.server, offer).catch(() => drop(id))
      }
      const now = performance.now()
      if (!document.hidden && now >= announceAt) {
        announceAt = now + 550
        if (fast && people.some((p) => p.id !== me && !open(peers.get(p.id)))) announce(true)
        // Repair a missed final viewport packet or a late join. Duplicate
        // sequence numbers do not move a guest's chart a second time.
        if (viewRepairs) {
          viewRepairs--
          broadcast(latestView, undefined, true)
        }
      }
    } else if (people.some((a) => a.id === host)) {
      const p = peers.get(host)
      const answer = people.find((a) => a.id === me)?.answer
      if (pass && (!p || (!open(p) && Date.now() - p.at > 20000)))
        connect(host, pass.server).catch(() => drop(host))
      else if (p?.sent && answer && !p.accepted) {
        p.accepted = true
        p.pc.setRemoteDescription({ type: 'answer', sdp: answer + '\r\n' }).catch(() => {
          p.accepted = false
        })
      }
    }
  }
  return {
    send,
    sync,
    needsRelay,
    view,
    typing,
    beacon,
    relay,
    bridged,
    answered: () => !!peers.get(host)?.accepted,
    has: (id: string) => open(peers.get(owner ? id : host)),
    close() {
      if (owner) document.removeEventListener('visibilitychange', visibility)
      clearTimeout(timer)
      for (const id of peers.keys()) drop(id)
    },
  }
}
