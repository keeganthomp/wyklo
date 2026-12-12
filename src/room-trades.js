// Sharing belongs to this room session only. Never send a ledger or wallet object.
export function roomTrades(me, wake, display) {
  const sharing = { paper: false, live: false }
  const muted = new Set()
  let shared = [],
    rev = 0,
    dirty = false,
    visible = '',
    cache = new Map()
  function publish(next) {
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
        JSON.parse(p.trades).map(([minute, symbol, buy, paper]) => ({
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
    toggle(key) {
      if (Object.hasOwn(sharing, key)) {
        sharing[key] = !sharing[key]
        if (!sharing[key] && shared.some((t) => t[3] === (key === 'paper')))
          publish(shared.filter((t) => t[3] !== (key === 'paper')))
      } else {
        if (muted.has(key)) muted.delete(key)
        else muted.add(key)
        update()
      }
    },
    share({ symbol, buy, at, paper }) {
      if (sharing[paper ? 'paper' : 'live'])
        publish([...shared, [Math.floor(at / 60000), symbol, buy, paper]].slice(-16))
    },
    prepare(payload) {
      if (dirty) Object.assign(payload, { trades: shared, tradeRev: rev })
      if (cache.size)
        payload.tradeVersions = Object.fromEntries([...cache].map(([id, p]) => [id, p.tradeRev]))
    },
    received(people, payload) {
      if (payload?.tradeRev === rev) dirty = false
      const next = new Map()
      for (const p of people) {
        if (p.id === me || !p.tradeRev) continue
        const old = cache.get(p.id)
        if (p.trades) next.set(p.id, p)
        else if (old?.tradeRev === p.tradeRev) next.set(p.id, old)
      }
      if (!cache.size && !next.size) return
      cache = next
      update()
    },
  }
}
