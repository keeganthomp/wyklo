import { assets, isTicker, validUnits, type Ticker } from '../market/assets.ts'

// One ID per arming. No wallet, balance, cost basis or order instructions.
export interface AlertRule {
  id: string
  s: Ticker
  above: boolean
  target: number
  waiting: boolean
  amount?: string
}

export interface AlertEvent {
  id: string
  value: number
  at: number
}

export interface AlertSync {
  revision: number
  events: AlertEvent[]
  expiresAt: number
  checkedAt: number
  ready: string[]
}

export const maxRemoteRules = 25
export const maxRemoteSales = 3
export const isAlertId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
const time = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8.64e15

export function isAlertRule(value: unknown): value is AlertRule {
  if (!value || typeof value !== 'object') return false
  const r = value as AlertRule
  if (
    !isAlertId(r.id) ||
    !isTicker(r.s) ||
    typeof r.waiting !== 'boolean' ||
    typeof r.above !== 'boolean' ||
    !Number.isFinite(r.target) ||
    r.target <= 0 ||
    (r.amount !== undefined && !validUnits(r.amount)) ||
    Object.keys(r).length !== (r.amount === undefined ? 5 : 6)
  )
    return false
  const digits = r.amount ? 2 : assets[r.s].digits
  return (
    Number.isSafeInteger(Math.round(r.target * 10 ** digits)) &&
    Number(r.target.toFixed(digits)) === r.target
  )
}

export function isAlertSync(value: unknown): value is AlertSync {
  if (!value || typeof value !== 'object') return false
  const r = value as AlertSync
  return (
    Number.isSafeInteger(r.revision) &&
    r.revision >= 0 &&
    time(r.expiresAt) &&
    time(r.checkedAt) &&
    Array.isArray(r.ready) &&
    r.ready.length <= maxRemoteRules &&
    r.ready.every(isAlertId) &&
    Array.isArray(r.events) &&
    r.events.length <= maxRemoteRules &&
    r.events.every(
      (e) => e && isAlertId(e.id) && time(e.at) && e.at > 0 && e.value > 0 && Number.isFinite(e.value),
    )
  )
}
