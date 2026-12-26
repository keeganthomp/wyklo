import { isObject } from '../shared/checks.ts'
import { hasKey } from '../shared/keys.ts'
import { drawingModes, type Point, type Drawing } from '../chart/drawings.ts'
import { isTicker, type Ticker } from '../market/assets.ts'
import { isFrame, type Frame } from '../market/timeline.ts'

export interface Viewport {
  symbol: Ticker
  frame: Frame
  bounds: [number, number]
}

export function isViewport(value: unknown): value is Viewport {
  if (!isObject(value) || Object.keys(value).length !== 3) return false
  const { symbol, frame, bounds } = value as Partial<Viewport>
  return (
    isTicker(symbol) &&
    isFrame(frame) &&
    Array.isArray(bounds) &&
    bounds.length === 2 &&
    bounds.every(Number.isSafeInteger) &&
    bounds[0] >= 0 &&
    bounds[0] < bounds[1] &&
    bounds[1] <= 1e11
  )
}

export interface Trade {
  symbol: Ticker
  at: number
  buy: boolean
  paper: boolean
  name?: string
  dollars?: number
}
export interface ChartRoom {
  key: string
  owner: boolean
  allowed?: boolean
  trades: Trade[]
  edit(action: 'undo' | 'clear' | 'add' | 'replace', drawing?: Drawing): void
  toggle(show?: boolean): void
  move(): void
  viewport?(): void
  detach?(): void
  redraw(immediate?: boolean): void
  lines(): void
  view(symbol: Ticker, frame: Frame): void
  shareTrade(trade: Trade): void
}
// Only chart coordinates cross the wire. Never screen pixels, HTML or account data.
export const point = (p: unknown): p is Point =>
  Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && Math.abs(v) < 1e12)
export function shape(input: unknown, preview = false): Drawing | undefined {
  if (!isObject(input) || !('kind' in input) || !('points' in input)) return
  const { kind, points } = input
  const text = 'text' in input ? input.text : undefined
  if (!hasKey(drawingModes, kind) || kind === 'cross' || !Array.isArray(points)) return
  const n = points.length
  if (
    kind === 'brush'
      ? n < 1 || n > (preview ? 64 : 1024)
      : n !== (kind === 'text' || kind === 'horizontal' ? 1 : 2)
  )
    return
  if (!points.every(point)) return
  if (kind === 'text') {
    if (typeof text !== 'string' || !text.trim() || text.length > 80) return
    return { kind, points, text }
  }
  return { kind, points }
}

export type SharedTrade = [minute: number, symbol: Ticker, buy: boolean, paper: boolean]
export interface Peer {
  id: string
  name: string
  draw: number
  seen: number
  cursor?: string
  tradeRev?: number
  trades?: string
  linked?: number
  offer?: string
  answer?: string
}
export interface Cursor {
  // When it was there, by the sender's clock.
  t?: number
  p: Point
  symbol: Ticker
  line?: Drawing
}
export interface Room extends ChartRoom {
  me: string
  people: Peer[]
}
export interface Message {
  uid: string
  id: string
  text: string
  name: string
  at: number
}
export interface Line extends Drawing {
  uid: string
  symbol: Ticker
  id?: string
}
export interface Board {
  symbol: Ticker
  frame: Frame
  messages: Message[]
  lines: Line[]
}
// A way through the relay, and how long it lasts.
export interface Relay {
  server: RTCIceServer
  lifeMs: number
}
export interface Update {
  revision: number
  people?: Peer[]
  board?: Board
  delta?: { op: 'chat'; item: Message } | { op: 'add'; item: Line }
  deltas?: NonNullable<Update['delta']>[]
  locked?: boolean
  // Whoever joins next can't draw until the host lets them.
  viewOnly?: boolean
  relay?: Relay | null
}
export interface Joined extends Update {
  id: string
  host: string
  room?: string
  seatToken?: string
  board: Board
}
export interface Sync {
  revision: number
  delta: boolean
  replay?: boolean
  viewport?: Viewport
  linked: boolean
  answered: boolean
  relay?: boolean
  cursor?: Cursor | null
  trades?: SharedTrade[]
  tradeRev?: number
  tradeVersions?: Record<string, number>
}
export type Mutation =
  'add' | 'replace' | 'undo' | 'clear' | 'access' | 'lock' | 'remove' | 'chat' | 'view'
type Operation = Mutation | 'sync' | 'offer' | 'answer' | 'end' | 'leave'
export type RequestRoom = (op: Operation, params?: object) => Promise<Update>
