import type { RequestRoom, Peer, Cursor } from './protocol.ts'

interface PeerLink {
  pc: RTCPeerConnection
  at: number
  offer?: string
  channel?: RTCDataChannel
  sent?: boolean
  accepted?: boolean
}
type Motion = { refresh: true } | { from: string; cursor: Cursor | null }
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
  function send(message: Motion, except?: string) {
    let data
    for (const [id, p] of peers)
      if (id !== except && open(p) && p.channel.bufferedAmount < 16384)
        p.channel.send((data ??= JSON.stringify(message)))
  }
  function drop(id: string) {
    const p = peers.get(id)
    peers.delete(id)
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
      channel.onmessage = ({ data }) => {
        if (peers.get(id) !== p || typeof data !== 'string' || data.length > 5000) return
        try {
          const m = JSON.parse(data)
          if (m.refresh) {
            wake()
            if (owner) send({ refresh: true }, id)
            return
          }
          const from = owner ? id : m.from
          const cursor = receive(from, m.cursor)
          if (owner && cursor !== undefined) send({ from, cursor }, id)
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
    else attach(pc.createDataChannel('live', { ordered: false, maxRetransmits: 0 }))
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
      for (const id of peers.keys()) drop(id)
    },
  }
}
