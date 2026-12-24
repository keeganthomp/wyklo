import { roomSize } from '../shared/limits.ts'
import type { Trade, Peer, SharedTrade, Sync } from './protocol.ts'

// Sharing belongs to this room session only. Never send a ledger or wallet object.
export function roomTrades(me: string, wake: () => void, display: (trades: Trade[]) => void) {
  const sharing = { paper: false, live: false }
  const muted = new Set<string>()
  let shared: SharedTrade[] = []
  let rev = 0
  let dirty = false
  let visible = ''
  let cache = new Map<string, Peer>()
  function publish(next: SharedTrade[]) {
    shared = next
    rev = Math.max(rev + 1, Date.now())
    dirty = true
    wake()
  }
  function update() {
    const shown = [...cache.values()].filter((p) => !muted.has(p.id))
    const key = shown.map((p) => p.id + ':' + p.tradeRev).join()
    if (visible === key) return
    visible = key
    display(
      shown.flatMap((p) =>
        (JSON.parse(p.trades!) as SharedTrade[]).map(([minute, symbol, buy, paper]) => ({
          name: p.name,
          at: minute * 60000,
          symbol,
          buy,
          paper,
        })),
      ),
    )
  }
  return {
    sharing,
    muted,
    toggle(key: string) {
      if (key === 'paper' || key === 'live') {
        sharing[key] = !sharing[key]
        if (!sharing[key] && shared.some((t) => t[3] === (key === 'paper')))
          publish(shared.filter((t) => t[3] !== (key === 'paper')))
      } else {
        if (muted.has(key)) muted.delete(key)
        else muted.add(key)
        update()
      }
    },
    share({ symbol, buy, at, paper }: Trade) {
      if (sharing[paper ? 'paper' : 'live'])
        publish(
          [...shared, [Math.floor(at / 60000), symbol, buy, paper] satisfies SharedTrade].slice(
            -roomSize.trades,
          ),
        )
    },
    prepare(payload: Sync) {
      if (dirty) Object.assign(payload, { trades: shared, tradeRev: rev })
      if (cache.size)
        payload.tradeVersions = Object.fromEntries([...cache].map(([id, p]) => [id, p.tradeRev!]))
    },
    received(people: Peer[], payload?: Sync) {
      if (payload?.tradeRev === rev) dirty = false
      const next = new Map<string, Peer>()
      for (const p of people) {
        if (p.id === me || !p.tradeRev) continue
        const old = cache.get(p.id)
        if (p.trades) next.set(p.id, p)
        else if (old && old.tradeRev === p.tradeRev) next.set(p.id, old)
      }
      if (!cache.size && !next.size) return
      cache = next
      update()
    },
  }
}
