// Plays the whole deposit and trading loop in a real browser with a throwaway wallet. Test tokens only.
//   node loop.cjs <key.pem> [rpc to use in place of devnet]     env: PW=<playwright module>, CHANNEL=chrome, SHOTS=<dir>
const { chromium } = require(process.env.PW || 'playwright')
const crypto = require('node:crypto'), fs = require('node:fs')
const key = crypto.createPrivateKey(fs.readFileSync(process.argv[2]))
const RPC = process.argv[3], DEV = 'https://api.devnet.solana.com', shots = process.env.SHOTS || '/tmp/loop/shots'
fs.mkdirSync(shots, { recursive: true })
const raw = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(12)
const b58 = (b) => { const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; let n = BigInt('0x' + b.toString('hex')), s = ''; while (n) { s = A[Number(n % 58n)] + s; n /= 58n } for (const x of b) { if (x) break; s = '1' + s } return s }
const owner = b58(raw)
const sign = (b64) => { const t = Buffer.from(b64, 'base64'); if (t[0] !== 1) throw Error('one signer expected'); crypto.sign(null, t.subarray(65), key).copy(t, 1); return t.toString('base64') }
let bad = 0
const ok = (name, pass, extra = '') => { if (!pass) bad++; console.log((pass ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')) }
async function device(browser, phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  const net = { drop: null, hold: null }
  p.on('response', (r) => { if (r.status() >= 400 && /solana|\/(send|prices|wallet)$/.test(r.url())) console.log('  http ' + r.status() + ' ' + new URL(r.url()).pathname + ' ' + (r.request().postData() || '').slice(0, 60)) })
  p.on('pageerror', (e) => ok('no page error', false, e.message))
  await p.exposeFunction('signTx', sign)
  await p.addInitScript(({ owner, raw }) => {
    window.mode = 'ok'
    const account = { address: owner, publicKey: new Uint8Array(raw), chains: ['solana:devnet'], features: ['solana:signTransaction'] }
    const enc = (u) => btoa(String.fromCharCode(...u)), dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
    const w = { version: '1.0.0', name: 'Test wallet', icon: 'data:image/png;base64,', chains: ['solana:devnet'], accounts: [account], features: {
      'standard:connect': { version: '1.0.0', connect: async () => { if (mode === 'decline') throw Object.assign(Error('User rejected'), { code: 4001 }); return { accounts: [account] } } },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: [0], signTransaction: async (...inputs) => {
        window.signed = (window.signed || 0) + 1
        if (mode === 'decline') { await new Promise((r) => setTimeout(r, 300)); throw Object.assign(Error('User rejected the request'), { code: 4001 }) }
        if (mode === 'silent') return new Promise(() => {})
        if (mode === 'late') await new Promise((r) => (window.approveLate = r))
        if (mode === 'locked') throw Error('Wallet is locked')
        const out = await Promise.all(inputs.map(async ({ transaction }) => ({ signedTransaction: dec(await signTx(enc(transaction))) })))
        if (mode === 'tamper') out[0].signedTransaction[out[0].signedTransaction.length - 5] ^= 1
        return out } } } }
    const cb = (api) => api.register(w)
    addEventListener('wallet-standard:app-ready', (e) => cb(e.detail)); dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: cb }))
  }, { owner, raw: [...raw] })
  await p.route(DEV + '/**', async (r) => {
    const body = r.request().postData(), { method } = JSON.parse(body)
    const drop = net.drop?.(method)
    if (drop === 'busy') return r.fulfill({ status: 429, body: '{}', headers: { 'access-control-allow-origin': '*' } })
    if (drop === 'before') return r.abort()
    if (!RPC && !net.drop) return r.continue()
    const res = await fetch(RPC || DEV, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    const text = await res.text()
    if (net.drop?.(method) === 'after') return r.abort()
    return r.fulfill({ status: res.status, body: text, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' } }).catch(() => {})
  })
  await p.route(/\/(send|prices|wallet)$/, async (r) => {
    const path = new URL(r.request().url()).pathname
    if (r.request().method() === 'OPTIONS') return r.continue()
    if (net.drop?.(path) === 'before') return r.abort()
    if (net.drop?.(path) === 'after') { await r.fetch(); return r.abort() }
    return r.continue()
  })
  const d = {
    p, net, ctx,
    act: () => p.textContent('.instant .act'), note: () => p.textContent('.instant .note'), title: () => p.textContent('#title'),
    is: (t, ms = 30000) => p.waitForFunction((t) => { const a = document.querySelector('.instant .act'); return a && new RegExp(t).test(a.textContent) }, t, { timeout: ms, polling: 20 }),
    says: (t, ms = 30000) => p.waitForFunction((t) => new RegExp(t).test(document.querySelector('.instant .note')?.textContent), t, { timeout: ms, polling: 20 }),
    idle: () => p.waitForFunction(() => document.querySelector('.instant')?.dataset.phase === 'idle', null, { timeout: 30000, polling: 20 }),
    mode: (m) => p.evaluate((m) => { window.mode = m }, m),
    click: () => p.click('.instant .act'),
    shot: (n) => p.locator('#dialog').screenshot({ path: `${shots}/${n}.png` }),
    async load() { await p.goto('http://localhost:4173/app'); await p.waitForTimeout(900) },
    async open() { await p.click(phone ? '#mobileBuy' : '#buyNow'); await p.waitForFunction(() => document.querySelector('#tradePanel').open || document.querySelector('.instant')?.isConnected); if (await p.evaluate(() => document.querySelector('#tradePanel').open)) { await p.waitForTimeout(300); await p.click('#mode') } await p.waitForSelector('.instant'); await p.waitForTimeout(350) },
    async close() { await p.click('#close'); await p.waitForFunction(() => !document.querySelector('#dialog').open) },
    async type(v) { if (!phone) return p.fill('.instant .sum input', v); const pad = p.locator('.instant button', { hasText: /^[0-9.]$/ }); for (const c of v) await pad.filter({ hasText: c === '.' ? /^\.$/ : new RegExp('^' + c + '$') }).click() },
    // The SOL shown must be what the wallet really pays, to three digits.
    async priced(name, act) {
      const sol = async () => (await (await fetch(RPC || DEV, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [owner, { commitment: 'finalized' }] }) })).json()).result.value
      const text = await d.note(), shown = Number(/([\d.]+) SOL/.exec(text)?.[1] || 0) * 1e9, before = await sol(); await act(); const paid = before - await sol()
      ok(name + ' costs what it said', shown >= paid && shown <= paid * 1.01 + 1, `"${text}" paid ${paid / 1e9}`)
    },
    // Click and time it: how long until it says something, is sent, and is done.
    async go(name, done) { const t = Date.now(); await d.click(); await p.waitForFunction(() => document.querySelector('.instant .act').getAttribute('aria-busy') === 'true' || document.querySelector('.instant').dataset.phase === 'done', null, { polling: 5 }); const first = Date.now() - t; await d.is(done); if (await p.evaluate(() => document.querySelector('.instant').dataset.phase) !== 'done') await p.waitForFunction((t) => document.querySelector('.instant').dataset.phase === 'done' && new RegExp(t).test(document.querySelector('.instant .act').textContent), done, { timeout: 30000, polling: 20 }); const all = Date.now() - t; ok(name, true, `feedback ${first} ms, done ${all} ms`); await d.shot(name.replace(/\W+/g, '-')); await d.idle() },
  }
  return d
}
module.exports = { device, ok, owner, chromium, sign, RPC, DEV, failed: () => bad }
if (require.main === module) (async () => {
  const browser = await chromium.launch({ channel: process.env.CHANNEL })
  try { await require(process.env.CASES || './cases.cjs')(browser, module.exports) } catch (e) { bad++; for (const c of browser.contexts()) for (const q of c.pages()) { console.log('  at: ' + await q.textContent('.instant').catch(() => '')); await q.screenshot({ path: shots + '/stopped.png' }).catch(() => {}) } console.log('STOPPED ' + e.message.split('\n')[0] + (e.stack.match(/cases\.cjs:\d+/) || '')) }
  await browser.close(); console.log(bad ? bad + ' FAILED' : 'ALL PASSED'); process.exit(bad ? 1 : 0)
})()
