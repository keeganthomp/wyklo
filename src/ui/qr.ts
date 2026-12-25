import { encode } from 'uqr'

// A QR code with the quiet border that cameras need. Always dark on light, or some will not read it.
export function qrCode(text: string) {
  const { data, size } = encode(text, { ecc: 'M', border: 4 })
  const dots = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : [])))
  return `<svg class="qr" viewBox="0 0 ${size} ${size}" aria-hidden="true"><path d="${dots.join('')}"/></svg>`
}
