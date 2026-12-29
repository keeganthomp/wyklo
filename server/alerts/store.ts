import { randomUUID } from 'node:crypto'
import {
  FieldValue,
  Timestamp,
  type Firestore,
  type DocumentReference,
  type DocumentSnapshot,
} from '@google-cloud/firestore'
import { dayMs } from '../../src/market/timeline.ts'
import {
  crossed,
  sameTarget,
  type AlertEvent,
  type AlertRule,
  type AlertSync,
} from '../../src/shared/alert.ts'
import { closedAlerts } from '../../src/shared/limits.ts'
import type { Subscription, SyncRequest } from './api.ts'
import { atomic } from '../storage/atomic.ts'
import { sha256 } from '../shared/hash.ts'

const retryMs = 45000
const lease = closedAlerts.days * dayMs
// Reread a little of the past, in case a write landed late.
const overlapMs = 10000

interface Changes {
  get(ref: DocumentReference): Promise<DocumentSnapshot>
  set(ref: DocumentReference, data: object): void
}
interface Device extends Omit<AlertSync, 'expiresAt' | 'checkedAt'> {
  rules: AlertRule[]
  subscription: Subscription
  expiresAt: Timestamp
  changeAt: number
  // One immutable notification per scan, with individually acknowledged events.
  pending: Pending[]
}
interface Pending {
  message: Push
  ids: string[]
  attempt: number
  triedAt: number
}
interface Removed {
  revoked: true
  expiresAt: Timestamp
}
interface Pool {
  members: Record<string, { endpoint: string; until: number }>
  registerAt: number
}
export interface Observation {
  value: number
  observedAt: number
  validUntil: number
}
// What each market, or each exact sale, is worth. See `markKey`.
export type Marks = ReadonlyMap<string, Observation>
type Push = { id: string; at: number } & (
  | { count: number }
  | { s: AlertRule['s']; sale: true }
  | { s: AlertRule['s']; above: boolean; target: number }
)
export interface Delivery {
  device: string
  message: Push
  subscription: Subscription
  attempt: number
}
export const markKey = ({ s, amount = '' }: Pick<AlertRule, 's' | 'amount'>) => s + ':' + amount

function reply({ revision, ready, events, expiresAt }: Device, checkedAt: number): AlertSync {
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
export const active = ({ rules, events }: Device) =>
  rules.filter((rule) => !events.some((event) => event.id === rule.id))

// What these prices change for one browser. A missing or stale price changes nothing.
function evaluate(state: Device, marks: Marks, now: number) {
  const ready: string[] = []
  const hits: AlertEvent[] = []
  for (const rule of active(state)) {
    const mark = marks.get(markKey(rule))
    if (!mark || mark.observedAt > now || mark.observedAt <= now - 15000 || mark.validUntil <= now)
      continue
    const hit = crossed(rule, mark.value)
    if (rule.waiting && !state.ready.includes(rule.id)) {
      if (!hit) ready.push(rule.id)
    } else if (hit) hits.push({ id: rule.id, value: mark.value, at: mark.observedAt })
  }
  return { ready, hits }
}
const isDue = (now: number) => (entry: Pending) => now - entry.triedAt >= retryMs
// Most prices change nothing, so look before opening a transaction.
export function needsRecord(state: Device, marks: Marks, now = Date.now()) {
  const { ready, hits } = evaluate(state, marks, now)
  return !!(ready.length || hits.length) || state.pending.some(isDue(now))
}
function pushFor(hits: AlertEvent[], rules: AlertRule[]): Push {
  const [{ id, at }] = hits
  // Alerts that say the same thing count once.
  const reached: AlertRule[] = []
  for (const hit of hits) {
    const rule = rules.find((r) => r.id === hit.id)!
    if (!reached.some((r) => sameTarget(r, rule))) reached.push(rule)
  }
  if (reached.length > 1)
    return { id: randomUUID(), at: Math.min(...hits.map((h) => h.at)), count: reached.length }
  const [{ s, above, target, amount }] = reached
  return amount ? { id, at, s, sale: true } : { id, at, s, above, target }
}
function current(value: Device | Removed | undefined): value is Device {
  return !!value && !('revoked' in value)
}

// Keep one bounded document per browser. Rules, observations, durable send
// attempts and revision checks always move together, even across replicas.
export function alertStore(db: Firestore, clock: () => number = () => Date.now()) {
  const devices = db.collection('alertDevices')
  const pool = db.collection('alertLimits').doc('installations')
  const heartbeat = db.collection('alertLimits').doc('heartbeat')
  const lastCheck = async () => ((await heartbeat.get()).get('at') as number | undefined) ?? 0

  // Every write replaces the whole document that this transaction read.
  const change = <T>(run: (tx: Changes) => Promise<T>) =>
    atomic(db, (reader, writes) => {
      const snapshots = new Map<string, DocumentSnapshot>()
      return run({
        async get(ref) {
          const doc = await reader.get(ref)
          snapshots.set(ref.path, doc)
          return doc
        },
        set(ref, data) {
          const doc = snapshots.get(ref.path)!
          if (!doc.exists) return void writes().create(ref, data)
          const cleared: Record<string, FieldValue> = {}
          for (const key of Object.keys(doc.data()!))
            if (!Object.hasOwn(data, key)) cleared[key] = FieldValue.delete()
          writes().update(ref, { ...cleared, ...data }, { lastUpdateTime: doc.updateTime! })
        },
      })
    })

  // This small registry is touched only at enrollment, refresh and removal.
  // No client-provided network headers or raw subscription endpoints go here.
  async function membership(tx: Changes, device: string, now: number, enroll: boolean, state?: Device) {
    const registry = (await tx.get(pool)).data() as Pool | undefined
    const { members = {}, registerAt = 0 } = registry ?? {}
    for (const [id, item] of Object.entries(members))
      if (id === device || item.until <= now) delete members[id]
    if (state) {
      const endpoint = sha256(state.subscription.endpoint).toString('hex')
      // A new installation cannot take over a prior browser registration.
      // Require a fresh subscription if the original credential was lost.
      if (Object.values(members).some((item) => item.endpoint === endpoint))
        throw new Response(null, { status: 410 })
      if (Object.keys(members).length >= closedAlerts.browsers)
        throw new Response(null, { status: 429, headers: { 'retry-after': '300' } })
      members[device] = { endpoint, until: state.expiresAt.toMillis() }
    }
    tx.set(pool, {
      members,
      registerAt: enroll ? take(now, registerAt, 1000, 60) : registerAt,
      expiresAt: Timestamp.fromMillis(now + lease),
    })
  }

  // Keep only a tombstone, so a late registration cannot undo a revocation.
  async function revoke(tx: Changes, device: string, known: boolean) {
    const now = clock()
    await membership(tx, device, now, !known)
    tx.set(devices.doc(device), {
      revoked: true,
      expiresAt: Timestamp.fromMillis(now + lease),
      changed: FieldValue.serverTimestamp(),
    })
  }

  async function remove(device: string) {
    await change(async (tx) => {
      const state = (await tx.get(devices.doc(device))).data() as Device | Removed | undefined
      if (!state || current(state)) await revoke(tx, device, !!state)
    })
  }

  const save = (tx: Changes, ref: DocumentReference, state: Device) =>
    tx.set(ref, { ...state, changed: FieldValue.serverTimestamp() })

  // `admit` refuses a new browser from a network that has added too many.
  async function sync(device: string, request: SyncRequest, admit = () => {}): Promise<AlertSync> {
    const { revision, rules, subscription } = request
    const checkedAt = await lastCheck()
    const ref = devices.doc(device)
    return change(async (tx) => {
      const state = (await tx.get(ref)).data() as Device | Removed | undefined
      const now = clock()
      if (state && (!current(state) || state.expiresAt.toMillis() <= now))
        throw new Response(null, { status: 410 })
      if (state && revision < state.revision) return reply(state, checkedAt)
      const rotated = state && !sameSubscription(subscription, state.subscription)
      const refresh = !state || rotated || state.expiresAt.toMillis() <= now + lease - dayMs
      const prior = new Map(state?.rules.map((r) => [r.id, r]))
      for (const rule of rules) {
        const old = prior.get(rule.id)
        if (old && !sameTarget(old, rule)) throw new Response(null, { status: 409 })
      }
      if (state && revision === state.revision) {
        if (
          rotated ||
          prior.size !== rules.length ||
          rules.some((r) => prior.get(r.id)?.waiting !== r.waiting)
        )
          throw new Response(null, { status: 409 })
        if (!refresh) return reply(state, checkedAt)
      }
      const ids = new Set(rules.map((r) => r.id))
      const expiresAt = refresh
        ? Timestamp.fromMillis(Math.min(now + lease, subscription.expirationTime ?? Infinity))
        : state.expiresAt
      if (expiresAt.toMillis() <= now) throw new Response(null, { status: 410 })
      // A browser can opt in before it has a target. It needs no slot or
      // subscription document until it sends its first rule.
      if (!state && !rules.length)
        return { revision, ready: [], events: [], checkedAt, expiresAt: expiresAt.toMillis() }
      if (!state) admit()
      const next: Device = {
        rules,
        subscription,
        revision,
        expiresAt,
        changeAt: take(now, state?.changeAt ?? 0, 1000, 8),
        events: state?.events.filter((e) => ids.has(e.id)) ?? [],
        ready: state?.ready.filter((id) => ids.has(id)) ?? [],
        pending: (state?.pending ?? [])
          .map((entry) => ({ ...entry, ids: entry.ids.filter((id) => ids.has(id)) }))
          .filter((entry) => entry.ids.length),
      }
      // Free capacity once the browser acknowledges its last event or
      // removes its last rule. Keep its revision to reject late writes.
      if (rules.length && (refresh || !state?.rules.length))
        await membership(tx, device, now, !state || !!rotated, next)
      else if (!rules.length && state?.rules.length) await membership(tx, device, now, false)
      save(tx, ref, next)
      // The first price after reopening may already have fired locally. Return
      // prior observations once on acknowledgement so History can keep the
      // original time and value, even when this update removes the last rule.
      return { ...reply(next, checkedAt), events: state?.events ?? [] }
    })
  }

  // Every browser with something to watch, kept in memory between checks. Reading only what
  // changed keeps a check about as cheap for a thousand browsers as for one.
  const held = new Map<string, Device>()
  let readAt = 0
  async function watched(): Promise<ReadonlyMap<string, Device>> {
    const found = await (
      readAt
        ? devices.where('changed', '>=', Timestamp.fromMillis(readAt - overlapMs))
        : devices.where('expiresAt', '>', Timestamp.fromMillis(clock()))
    ).get()
    for (const doc of found.docs) {
      const state = doc.data() as Device | Removed
      if (current(state) && (state.pending.length || active(state).length)) held.set(doc.id, state)
      else held.delete(doc.id)
    }
    readAt = found.readTime.toMillis()
    for (const [id, state] of held) if (state.expiresAt.toMillis() <= clock()) held.delete(id)
    return held
  }

  // Apply prices to the saved rules, and return what to send. Two servers can never both send.
  async function record(device: string, marks: Marks): Promise<Delivery[]> {
    const ref = devices.doc(device)
    return change(async (tx) => {
      const state = (await tx.get(ref)).data() as Device | Removed | undefined
      const now = clock()
      if (!current(state) || state.expiresAt.toMillis() <= now || !needsRecord(state, marks, now))
        return []
      const { ready, hits } = evaluate(state, marks, now)
      state.ready.push(...ready)
      state.events.push(...hits)
      if (hits.length)
        state.pending.unshift({
          message: pushFor(hits, state.rules),
          ids: hits.map((h) => h.id),
          attempt: 0,
          triedAt: 0,
        })
      // A notification this late would mislead.
      state.pending = state.pending.filter(
        (entry) => entry.attempt < 3 && now - entry.message.at < 300000,
      )
      const deliveries = state.pending.filter(isDue(now)).map((entry) => {
        entry.triedAt = now
        return {
          device,
          subscription: state.subscription,
          message: entry.message,
          attempt: ++entry.attempt,
        }
      })
      save(tx, ref, state)
      return deliveries
    })
  }

  async function delivered(delivery: Delivery, result: 'sent' | 'gone' | 'retry' | 'failed') {
    const { device, message, subscription, attempt } = delivery
    if (result === 'retry' && attempt < 3) return
    const ref = devices.doc(device)
    await change(async (tx) => {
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
      save(tx, ref, state)
    })
  }

  // Tell browsers that checks are running.
  const beat = () => heartbeat.set({ at: clock() })

  return { sync, remove, watched, record, delivered, beat }
}
