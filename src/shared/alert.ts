import { assets, isTicker, validUnits, type Ticker } from '../market/assets.ts'
import { isTime } from '../market/timeline.ts'
import { isObject, isPositive, isUuid } from './checks.ts'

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

// Two alerts that would fire together and say the same thing.
export const sameTarget = (a: AlertRule, b: AlertRule) =>
  a.s === b.s && a.above === b.above && a.target === b.target && a.amount === b.amount

export const crossed = (a: AlertRule, value: number) => (a.above ? value >= a.target : value <= a.target)

export const maxRemoteRules = 25
export const maxRemoteSales = 3

export function isAlertRule(value: unknown): value is AlertRule {
  if (!isObject(value)) return false
  const r = value as AlertRule
  if (
    !isUuid(r.id) ||
    !isTicker(r.s) ||
    typeof r.waiting !== 'boolean' ||
    typeof r.above !== 'boolean' ||
    !isPositive(r.target) ||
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

// What the server agrees to watch for one browser.
export const areRemoteRules = (rules: unknown): rules is AlertRule[] =>
  Array.isArray(rules) &&
  rules.length <= maxRemoteRules &&
  rules.every(isAlertRule) &&
  new Set(rules.map((r) => r.id)).size === rules.length &&
  new Set(rules.filter((r) => r.amount).map((r) => r.s + ':' + r.amount)).size <= maxRemoteSales

export function isAlertSync(value: unknown): value is AlertSync {
  if (!isObject(value)) return false
  const r = value as AlertSync
  return (
    Number.isSafeInteger(r.revision) &&
    r.revision >= 0 &&
    isTime(r.expiresAt) &&
    isTime(r.checkedAt) &&
    Array.isArray(r.ready) &&
    r.ready.length <= maxRemoteRules &&
    r.ready.every(isUuid) &&
    Array.isArray(r.events) &&
    r.events.length <= maxRemoteRules &&
    r.events.every((e) => e && isUuid(e.id) && isTime(e.at) && e.at > 0 && isPositive(e.value))
  )
}
