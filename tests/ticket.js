// Open /app?frame=15m&ticket on a fresh scripts/bench-browser.mjs origin.
// Synthetic SOL costs $62.50. The test edits drafts only and never submits.
import { assets, usdc } from '../src/market/assets.ts'

let quotes = 0
export function ticketResponse({ pathname, searchParams }) {
  if (pathname === '/price/v3')
    return Response.json({
      [usdc]: { usdPrice: 1, blockId: Date.now() },
      [assets.SOL.mint]: { usdPrice: 62.5, blockId: Date.now() },
    })
  if (pathname !== '/swap/v2/order') return
  quotes++
  const { inputMint, outputMint, amount } = Object.fromEntries(searchParams)
  // At this price, one USDC micro-unit buys 16 SOL base units.
  const outAmount = inputMint === usdc ? BigInt(amount) * 16n : BigInt(amount) / 16n
  return Response.json({ inputMint, outputMint, inAmount: amount, outAmount: String(outAmount) })
}

const el = (id) => document.getElementById(id)
const frame = () => new Promise(requestAnimationFrame)

export async function checkTicket() {
  const buyButton = el('buyNow').getClientRects().length ? 'buyNow' : 'mobileBuy'
  const opened = performance.now()
  el(buyButton).click()
  await frame()
  const first = performance.now() - opened
  const panel = el('tradePanel')
  if (!panel.open || !el('submit').disabled) throw Error('Expected an empty Paper ticket')
  await Promise.all(panel.getAnimations().map((animation) => animation.finished))
  const amount = el('amount')
  const keypad = el('keypad')
  const controls = [amount, el('submit')]
  if (!keypad.hidden) controls.push(keypad)
  const positions = controls.map((node) => node.getBoundingClientRect().top)
  let drift = 0
  const samples = []
  function check() {
    if (amount.scrollWidth > amount.clientWidth + 1)
      throw Error('Amount text clipped at ' + amount.value)
    controls.forEach((node, i) => {
      const { top, bottom, height, left, right } = node.getBoundingClientRect()
      if (!height || top < 0 || bottom > innerHeight + 1 || left < 0 || right > innerWidth + 1)
        throw Error(node.id + ' outside viewport')
      drift = Math.max(drift, Math.abs(top - positions[i]))
    })
  }
  // One edit per frame. This measures dispatch to the next animation callback,
  // not device input latency or the time at which a pixel reaches the screen.
  async function edit(change) {
    const start = performance.now()
    change()
    await frame()
    samples.push(performance.now() - start)
    check()
  }
  const [buy, sell] = el('side').querySelectorAll('button')
  const digits = new Map([...keypad.children].map((key) => [key.textContent, key]))
  function type(key) {
    if (!keypad.hidden) return digits.get(key).click()
    const options = { inputType: 'insertText', data: key, bubbles: true }
    if (!amount.dispatchEvent(new InputEvent('beforeinput', { ...options, cancelable: true }))) return
    amount.setRangeText(key, amount.selectionStart, amount.selectionEnd, 'end')
    amount.dispatchEvent(new InputEvent('input', options))
  }
  for (let round = 0; round < 4; round++) {
    for (const key of '100001') await edit(() => type(key))
    if (amount.value !== '100,001') throw Error('Incorrect grouped amount ' + amount.value)
    if (!el('submit').disabled) throw Error('Overspending was enabled')
    for (const preset of el('presets').children) await edit(() => preset.click())
    if (el('submit').disabled || amount.value !== '10,000.00') throw Error('Incorrect full balance')
    await edit(() => el('paperLimit').click())
    if (!el('limit').getClientRects().length || el('dialog').open) throw Error('Expected inline limit')
    await edit(() => sell.click())
    if (!el('submit').disabled || amount.value) throw Error('Sell inherited the buy draft')
    await edit(() => el('paperMarket').click())
    if (el('limit').getClientRects().length) throw Error('Expected market draft')
    await edit(() => buy.click())
  }
  const before = quotes
  for (const key of '100') await edit(() => type(key))
  if (el('submit').disabled || amount.value !== '100') throw Error('Incorrect market draft')
  const start = performance.now()
  do {
    await frame()
    check()
  } while (performance.now() - start < 400)
  if (quotes - before !== 1) throw Error('Expected one quote for the final typing burst')
  samples.sort((a, b) => a - b)
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
  // A six-digit BTC target must fit even in the shorter landscape column.
  el('paperLimit').click()
  const target = el('limit')
  target.value = '120000.00'
  target.dispatchEvent(new Event('input', { bubbles: true }))
  await frame()
  if (target.value !== '120,000.00' || target.scrollWidth > target.clientWidth + 1)
    throw Error('Grouped limit clipped or misformatted')
  const names = controls.map((node) => node.id).join(', ')
  panel.querySelector('.dismiss').click()
  return [
    `${innerWidth} × ${innerHeight} · Paper ticket · open to next frame ${first.toFixed(1)} ms`,
    `${samples.length} edits · next-frame p95 ${p95.toFixed(1)} ms · quote requests ${quotes}`,
    `${drift > 1 ? 'FAIL ' : ''}${names} · maximum vertical drift ${drift.toFixed(2)}px`,
  ].join('\n')
}
