import type { Ticker } from '../market/assets.ts'
import type { Frame } from '../market/timeline.ts'
import { roomHash } from '../shared/hosts.ts'

// Only the market and interval belong in the HTTP request.
export const roomPath = (symbol: Ticker, frame: Frame) => '/room/' + symbol + '/' + frame
export const roomLink = (symbol: Ticker, frame: Frame, key: string) =>
  roomPath(symbol, frame) + roomHash + key
// Where a tab keeps its secret, so a reload returns to the same seat.
export const seatKey = (key: string) => 'room:' + key
