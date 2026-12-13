import type { RequestRoom, Peer, Cursor } from './protocol.ts'

interface PeerLink {
  pc: RTCPeerConnection
  at: number
  offer?: string
  channel?: RTCDataChannel
  sent?: boolean
  accepted?: boolean
  refresh?: number
}
type Sample = { from: string; cursor: Cursor | null }
type Packet = Sample & { seq: number }
const protocol = 'wyklo.motion.1'
// One direct data channel per guest. Motion is expendable. The server owns edits and roles.
export function links(
  host: string,
  me: string,
  request: RequestRoom,
  receive: (id: string, cursor: Cursor | null) => Cursor | null | undefined,
  wake: () => void,
) {
  const peers = new Map<string, PeerLink>()
  const owner = host === me
  const open = (p?: PeerLink): p is PeerLink & { channel: RTCDataChannel } =>
    p?.channel?.readyState === 'open'
  const pending = new Map<string, Packet>()
  let timer: number | undefined,
    sequence = 0
  function broadcast(data: string, except?: string) {
    for (const [id, p] of peers)
      if (id !== except && open(p) && p.channel.bufferedAmount < 16384) {
        try {
          p.channel.send(data)
        } catch {
          /* A closing channel must never interrupt a local edit. */
        }
      }
  }
  // Relay a burst in one message per guest, retaining only the latest sample per author.
  // A drawing can already fill a packet: send it immediately, as with small rooms.
  function flush() {
    timer = undefined
    if (!pending.size) return
    if (
      pending.size === 1 ||
      [...peers.values()].some((p) => open(p) && p.channel.protocol !== protocol)
    ) {
      for (const sample of pending.values()) broadcast(JSON.stringify(sample), sample.from)
    } else {
      const batch = Array.from(pending.values(), ({ from, seq, cursor }) => [
        from,
        seq,
        cursor!.symbol,
        cursor!.p,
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
  async function connect(id: string, offer?: string) {
    drop(id)
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] })
    const p: PeerLink = { pc, offer, at: Date.now() }
    peers.set(id, p)
    const attach = (channel: RTCDataChannel) => {
      p.channel = channel
      channel.onopen = channel.onclose = wake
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
      let credit = 120,
        last = performance.now(),
        nextRefresh = 0
      function refresh() {
        p.refresh = undefined
        nextRefresh = performance.now() + 180
        wake()
        if (owner) send({ refresh: true }, id)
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
          if (m.refresh) {
            if (p.refresh === undefined) {
              if (now >= nextRefresh) refresh()
              else p.refresh = setTimeout(refresh, nextRefresh - now)
            }
            return
          }
          if (Array.isArray(m)) {
            if (!owner && m.length <= 12)
              for (const [from, seq, symbol, point] of m)
                accept({ from, seq, cursor: { symbol, p: point } })
          } else accept(m)
        } catch {
          /* Drop malformed transient data. */
        }
      }
    }
    pc.ondatachannel = (e) => {
      if (owner && !p.channel) attach(e.channel)
      else e.channel.close()
    }
    if (owner) await pc.setRemoteDescription({ type: 'offer', sdp: offer + '\r\n' })
    else attach(pc.createDataChannel('live', { protocol, ordered: false, maxRetransmits: 0 }))
    await pc.setLocalDescription()
    if (pc.iceGatheringState !== 'complete')
      await new Promise<void>((resolve) => {
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') resolve()
        }
        setTimeout(resolve, 1300)
      })
    if (peers.get(id) !== p) return
    await request(owner ? 'answer' : 'offer', { peer: id, offer, sdp: pc.localDescription!.sdp })
    p.sent = true
  }
  function sync(people: Peer[]) {
    if (!window.RTCPeerConnection) return
    for (const id of peers.keys()) if (!people.some((a) => a.id === id)) drop(id)
    if (owner) {
      for (const { id, offer } of people) {
        if (offer && peers.get(id)?.offer !== offer) connect(id, offer).catch(() => drop(id))
      }
    } else if (people.some((a) => a.id === host)) {
      const p = peers.get(host),
        answer = people.find((a) => a.id === me)?.answer
      if (!p || (!open(p) && Date.now() - p.at > 20000)) connect(host).catch(() => drop(host))
      else if (p.sent && answer && !p.accepted) {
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
    answered: () => !!peers.get(host)?.accepted,
    has: (id: string) => open(peers.get(owner ? id : host)),
    close() {
      clearTimeout(timer)
      for (const id of peers.keys()) drop(id)
    },
  }
}
