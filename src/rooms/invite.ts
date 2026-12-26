import type { Ticker } from '../market/assets.ts'
import type { Frame } from '../market/timeline.ts'
import { roomHash } from '../shared/hosts.ts'

// Only the market and interval belong in the HTTP request.
export const roomPath = (symbol: Ticker, frame: Frame) => '/room/' + symbol + '/' + frame
export const roomLink = (symbol: Ticker, frame: Frame, key: string) =>
  roomPath(symbol, frame) + roomHash + key

// Phones have a share sheet that goes straight to a friend. Elsewhere copying is quicker.
export const hasShareSheet = () => !!navigator.share && matchMedia('(pointer: coarse)').matches
// False if the link still needs another way out. Closing the sheet is a choice.
export async function openShareSheet(url: string) {
  try {
    await navigator.share({ url })
  } catch (e) {
    return e instanceof Error && e.name === 'AbortError'
  }
  return true
}
