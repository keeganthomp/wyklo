// Version, one signer and no settings.
const header = [129, 1, 0, 0, 0, 0, 0, 0]
export const blockhashAt = header.length

// A version 1 message with no instructions, so it can do nothing. Its signature goes at the end.
export const emptyMessage = (payer, blockhash = new Uint8Array(32), others = []) =>
  Uint8Array.from([
    ...header,
    ...blockhash,
    0,
    1 + others.length,
    ...[payer, ...others].flatMap((a) => [...a]),
  ])
