import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import {
  FieldValue,
  Timestamp,
  type Firestore,
  type DocumentReference,
  type DocumentSnapshot,
} from '@google-cloud/firestore'
import { type AlertEvent, type AlertRule, type AlertSync } from '../src/shared/alert.ts'
import { isSubscription, type Subscription, type SyncRequest } from './alert-api.ts'

const day = 86400000
const pilotSize = 12
const checkInterval = 45000
const lease = 7 * day

interface Changes {
  get(ref: DocumentReference): Promise<DocumentSnapshot>
  set(ref: DocumentReference, data: object): void
}
interface Device extends Omit<AlertSync, 'expiresAt'> {
  rules: AlertRule[]
  subscription: Subscription
  expiresAt: Timestamp
  changeAt: number
  nextCheck?: number
  // One immutable notification per scan, with individually acknowledged events.
  pending: { message: Push; ids: string[]; attempt: number }[]
}
interface Removed {
  revoked: true
  expiresAt: Timestamp
}
interface Pool {
  members: Record<string, { endpoint: string; until: number }>
  registerAt: number
}
export interface AlertCandidate {
  device: string
  version: Timestamp
  rules: AlertRule[]
}
export interface Observation {
  value: number
  observedAt: number
  validUntil: number
}
type Push = { id: string; at: number } & ({ count: number } | { s: AlertRule['s']; sale: boolean })
export interface Delivery {
  device: string
  message: Push
  subscription: Subscription
  attempt: number
}

function reply(state: Device): AlertSync {
  const { revision, ready, events, checkedAt, expiresAt } = state
  return { revision, ready, events, checkedAt, expiresAt: expiresAt.toMillis() }
}
function take(now: number, next: number, spacing: number, burst: number) {
  const available = Math.max(now, next)
  const delay = available - now - (burst - 1) * spacing
  if (delay > 0)
    throw new Response(null, {
      status: 429,
      headers: { 'retry-after': String(Math.ceil(delay / 1000)) },
    })
  return available + spacing
}
function sameSubscription(a: Subscription, b: Subscription) {
  return a.endpoint === b.endpoint && a.keys.auth === b.keys.auth && a.keys.p256dh === b.keys.p256dh
}
function sameRule(a: AlertRule, b: AlertRule) {
  return (
    a.id === b.id && a.s === b.s && a.above === b.above && a.target === b.target && a.amount === b.amount
  )
}
function active(state: Device) {
  return state.rules.filter((rule) => !state.events.some((event) => event.id === rule.id))
}
function schedule(state: Device, next: number) {
  if (state.pending.length || active(state).length) state.nextCheck = next
  else delete state.nextCheck
}
function current(value: Device | Removed | undefined): value is Device {
  return !!value && !('revoked' in value)
}

// Keep one bounded document per browser. Rules, observations, durable send
// attempts and revision checks always move together, even across replicas.
export function alertStore(db: Firestore, clock: () => number = () => Date.now()) {
  const devices = db.collection('alertDevices')
  const pool = db.collection('alertLimits').doc('installations')

  // Concurrent scans and acknowledgments must not acquire conflicting read
  // locks while waiting for a write. Commit only against the exact versions
  // in the snapshot and retry an explicit precondition failure.
  async function atomic<T>(run: (tx: Changes) => Promise<T>) {
    for (let retry = 0; ; retry++) {
      const batch = db.batch()
      const snapshots = new Map<string, DocumentSnapshot>()
      let changed = false
      const result = await db.runTransaction(
        (reader) =>
          run({
            async get(ref) {
              const doc = await reader.get(ref)
              snapshots.set(ref.path, doc)
              return doc
            },
            set(ref, data) {
              changed = true
              const doc = snapshots.get(ref.path)!
              if (!doc.exists) batch.create(ref, data)
              else {
                const cleared: Record<string, FieldValue> = {}
                for (const key of Object.keys(doc.data()!))
                  if (!Object.hasOwn(data, key)) cleared[key] = FieldValue.delete()
                batch.update(ref, { ...cleared, ...data }, { lastUpdateTime: doc.updateTime! })
              }
            },
          }),
        { readOnly: true },
      )
      if (!changed) return result
      try {
        await batch.commit()
        return result
      } catch (error) {
        const code = (error as { code?: number }).code
        if (retry >= 6 || (code !== 5 && code !== 6 && code !== 9 && code !== 10)) throw error
        await wait(Math.random() * (8 << retry))
      }
    }
  }

  // This small registry is touched only at enrollment, refresh and removal.
  // No client-provided network headers or raw subscription endpoints go here.
  async function membership(tx: Changes, device: string, now: number, enroll: boolean, state?: Device) {
    const registry = (await tx.get(pool)).data() as Pool | undefined
    const { members = {}, registerAt = 0 } = registry ?? {}
    for (const [id, item] of Object.entries(members))
      if (id === device || item.until <= now) delete members[id]
    if (state) {
      const endpoint = createHash('sha256').update(state.subscription.endpoint).digest('hex')
      // A new installation cannot take over a prior browser registration.
      // Require a fresh subscription if the original credential was lost.
      if (Object.values(members).some((item) => item.endpoint === endpoint))
        throw new Response(null, { status: 410 })
      if (Object.keys(members).length >= pilotSize)
        throw new Response(null, { status: 429, headers: { 'retry-after': '300' } })
      members[device] = { endpoint, until: state.expiresAt.toMillis() }
    }
    tx.set(pool, {
      members,
      registerAt: enroll ? take(now, registerAt, 15000, 16) : registerAt,
      expiresAt: Timestamp.fromMillis(now + lease),
    })
  }

  // Keep only a tombstone, so a late registration cannot undo a revocation.
  async function revoke(tx: Changes, device: string, known: boolean) {
    const now = clock()
    await membership(tx, device, now, !known)
    tx.set(devices.doc(device), { revoked: true, expiresAt: Timestamp.fromMillis(now + lease) })
  }

  async function remove(device: string) {
    await atomic(async (tx) => {
      const state = (await tx.get(devices.doc(device))).data() as Device | Removed | undefined
      if (!state || current(state)) await revoke(tx, device, !!state)
    })
  }

  async function sync(device: string, request: SyncRequest): Promise<AlertSync> {
    const { revision, rules, subscription } = request
    const ref = devices.doc(device)
    return atomic(async (tx) => {
      const state = (await tx.get(ref)).data() as Device | Removed | undefined
      const now = clock()
      if (state && (!current(state) || state.expiresAt.toMillis() <= now))
        throw new Response(null, { status: 410 })
      if (state && revision < state.revision) return reply(state)
      const rotated = state && !sameSubscription(subscription, state.subscription)
      const refresh = !state || rotated || state.expiresAt.toMillis() <= now + lease - day
      const prior = new Map(state?.rules.map((r) => [r.id, r]))
      for (const rule of rules) {
        const old = prior.get(rule.id)
        if (old && !sameRule(old, rule)) throw new Response(null, { status: 409 })
      }
      if (state && revision === state.revision) {
        if (
          rotated ||
          prior.size !== rules.length ||
          rules.some((r) => prior.get(r.id)?.waiting !== r.waiting)
        )
          throw new Response(null, { status: 409 })
        if (!refresh) return reply(state)
      }
      const ids = new Set(rules.map((r) => r.id))
      const expiresAt = refresh
        ? Timestamp.fromMillis(Math.min(now + lease, subscription.expirationTime ?? Infinity))
        : state.expiresAt
      if (expiresAt.toMillis() <= now) throw new Response(null, { status: 410 })
      // A browser can opt in before it has a target. It needs no slot or
      // subscription document until it sends its first rule.
      if (!state && !rules.length)
        return { revision, ready: [], events: [], checkedAt: 0, expiresAt: expiresAt.toMillis() }
      const next: Device = {
        rules,
        subscription,
        revision,
        expiresAt,
        changeAt: take(now, state?.changeAt ?? 0, 1000, 8),
        checkedAt: rules.some((r) => !prior.has(r.id)) ? 0 : (state?.checkedAt ?? 0),
        events: state?.events.filter((e) => ids.has(e.id)) ?? [],
        ready: state?.ready.filter((id) => ids.has(id)) ?? [],
        pending: (state?.pending ?? [])
          .map((entry) => ({ ...entry, ids: entry.ids.filter((id) => ids.has(id)) }))
          .filter((entry) => entry.ids.length),
      }
      schedule(next, state?.nextCheck ?? now)
      // Free capacity once the browser acknowledges its last event or
      // removes its last rule. Keep its revision to reject late writes.
      if (rules.length && (refresh || !state?.rules.length))
        await membership(tx, device, now, !state || !!rotated, next)
      else if (!rules.length && state?.rules.length) await membership(tx, device, now, false)
      tx.set(ref, next)
      // The first price after reopening may already have fired locally. Return
      // prior observations once on acknowledgement so History can keep the
      // original time and value, even when this update removes the last rule.
      return { ...reply(next), events: state?.events ?? [] }
    })
  }

  async function due(limit: number): Promise<AlertCandidate[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) return []
    const found = await devices
      .where('nextCheck', '<=', clock())
      .orderBy('nextCheck')
      .limit(Math.min(limit, pilotSize))
      .get()
    const result: AlertCandidate[] = []
    for (const doc of found.docs) {
      const state = doc.data() as Device
      if (state.expiresAt.toMillis() <= clock() || !isSubscription(state.subscription)) {
        // TTL may lag. A simultaneous renewal must survive cleanup.
        await atomic(async (tx) => {
          const fresh = await tx.get(doc.ref)
          if (fresh.updateTime?.isEqual(doc.updateTime)) await revoke(tx, doc.id, true)
        })
        continue
      }
      result.push({ device: doc.id, rules: active(state), version: doc.updateTime })
    }
    return result
  }

  async function record(
    candidate: AlertCandidate,
    observations: ReadonlyMap<string, Observation>,
  ): Promise<Delivery[]> {
    const { device, version } = candidate
    const ref = devices.doc(device)
    return atomic(async (tx) => {
      const doc = await tx.get(ref)
      const state = doc.data() as Device | Removed | undefined
      const now = clock()
      if (
        !current(state) ||
        !doc.updateTime?.isEqual(version) ||
        state.expiresAt.toMillis() <= now ||
        !isSubscription(state.subscription) ||
        state.nextCheck === undefined ||
        state.nextCheck > now
      )
        return []
      const rules = active(state)
      let healthy = rules.length > 0
      const hits: AlertEvent[] = []
      for (const rule of rules) {
        const mark = observations.get(rule.id)
        if (
          !mark ||
          !Number.isFinite(mark.value) ||
          mark.value <= 0 ||
          !Number.isSafeInteger(mark.observedAt) ||
          mark.observedAt > now ||
          mark.observedAt <= now - 15000 ||
          !Number.isSafeInteger(mark.validUntil) ||
          mark.validUntil <= now
        ) {
          healthy = false
          continue
        }
        const crossed = rule.above ? mark.value >= rule.target : mark.value <= rule.target
        if (rule.waiting && !state.ready.includes(rule.id)) {
          if (!crossed) state.ready.push(rule.id)
        } else if (crossed) {
          hits.push({ id: rule.id, value: mark.value, at: mark.observedAt })
        }
      }
      if (healthy) state.checkedAt = now
      if (hits.length) {
        state.events.push(...hits)
        const { id, at } = hits[0]
        const rule = rules.find((r) => r.id === id)!
        const message: Push =
          hits.length === 1
            ? { id, at, s: rule.s, sale: !!rule.amount }
            : { id: randomUUID(), at: Math.min(...hits.map((h) => h.at)), count: hits.length }
        state.pending.unshift({ message, ids: hits.map((h) => h.id), attempt: 0 })
      }
      // Every new crossing is covered on its first scan. The two previous
      // scans can still have outstanding retries, each with its own topic.
      state.pending = state.pending.filter(
        (entry) => entry.attempt < 3 && now - entry.message.at < 300000,
      )
      const deliveries = state.pending.map((entry) => ({
        device,
        subscription: state.subscription,
        message: entry.message,
        attempt: ++entry.attempt,
      }))
      schedule(state, now + checkInterval)
      tx.set(ref, state)
      return deliveries
    })
  }

  async function delivered(delivery: Delivery, result: 'sent' | 'gone' | 'retry' | 'failed') {
    const { device, message, subscription, attempt } = delivery
    if (result === 'retry' && attempt < 3) return
    const ref = devices.doc(device)
    await atomic(async (tx) => {
      const state = (await tx.get(ref)).data() as Device | Removed | undefined
      if (!current(state) || !sameSubscription(state.subscription, subscription)) return
      const index = state.pending.findIndex(
        (entry) =>
          entry.attempt === attempt &&
          entry.message.id === message.id &&
          entry.message.at === message.at,
      )
      if (index < 0) return
      if (result === 'gone') return revoke(tx, device, true)
      state.pending.splice(index, 1)
      schedule(state, state.nextCheck ?? clock() + checkInterval)
      tx.set(ref, state)
    })
  }

  return { sync, remove, due, record, delivered }
}
