import { isObject, isUuid } from '../shared/checks.ts'
import { read, save } from '../shared/storage.ts'

// A tab keeps its seat through a reload. A host's browser also keeps the last room it started,
// so closing the tab never leaves a room without its host.
interface Hosted {
  room: string
  secret: string
}
const tabKey = (room: string) => 'room:' + room
const isHosted = (value: unknown): value is Hosted =>
  isObject(value) &&
  'room' in value &&
  typeof value.room === 'string' &&
  'secret' in value &&
  isUuid(value.secret)
const nobody: Hosted = { room: '', secret: '' }
const hosted = () => read('hosting', nobody, isHosted)
const lasts = (room: string) => Number(room.split('.')[1]) > Date.now()

export const tabSeat = (room: string) => sessionStorage.getItem(tabKey(room))
// Two tabs can't share one seat, so a room that is still open in another tab isn't offered.
export async function hostSeat() {
  const last = hosted()
  if (!lasts(last.room)) return undefined
  const { held } = (await navigator.locks?.query()) ?? {}
  return held && !held.some((lock) => lock.name === tabKey(last.room)) ? last : undefined
}

export function takeSeat(room: string, secret: string, host: boolean, signal: AbortSignal) {
  sessionStorage.setItem(tabKey(room), secret)
  if (host) save('hosting', { room, secret })
  const left = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
  navigator.locks?.request(tabKey(room), { signal }, () => left).catch(() => {})
}
export function forgetSeat(room: string) {
  sessionStorage.removeItem(tabKey(room))
  if (hosted().room === room) save('hosting', nobody)
}
