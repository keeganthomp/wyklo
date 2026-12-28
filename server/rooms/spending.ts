import { dayMs } from '../../src/market/timeline.ts'
import { roomSpending } from '../../src/shared/limits.ts'
import { deadlines } from '../shared/allowances.ts'
import { slowDown } from './rules.ts'

const { serverPerDay, networkPerDay, keptForOpenRooms, perRead, perWrite } = roomSpending
const retryMs = 60_000
const reportMs = 30_000

// Keeps what rooms cost under a ceiling, whoever is asking and however they ask. Each
// network has a small share, so no one visitor can spend everyone's.
export function roomBudget() {
  const networks = deadlines(4096)
  let spent = 0
  let reported = -Infinity
  return {
    check(network: string, opening = false) {
      const now = Date.now()
      if (networks.next(network, now) > now + dayMs) slowDown(retryMs)
      const reserve = opening ? keptForOpenRooms * dayMs : 0
      if (spent <= now + dayMs - reserve) return
      // Enough of these in a row emails the owner.
      if (now - reported >= reportMs) {
        reported = now
        console.error('Chart rooms have used their daily spending limit.')
      }
      slowDown(retryMs)
    },
    charge(network: string, reads: number, writes: number) {
      const now = Date.now()
      const cost = (reads * perRead + writes * perWrite) * dayMs
      networks.set(network, networks.next(network, now) + cost / networkPerDay)
      spent = Math.max(now, spent) + cost / serverPerDay
    },
  }
}
