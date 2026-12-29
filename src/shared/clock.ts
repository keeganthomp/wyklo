// How far this device's clock runs ahead of the server's. Candles follow the server's, and so must
// everything compared with them.
let ahead = 0
export function setServerTime(ms: number) {
  ahead = Date.now() - ms
}
export const serverTime = (at = Date.now()) => at - ahead
