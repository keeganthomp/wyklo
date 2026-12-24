// A second wallet: money from outside, a wallet without SOL, the keyboard, other markets, lost connections.
module.exports = async (browser, { device, ok, sign, RPC, DEV }) => {
  const { deposit, addresses } = await import(process.env.REPO + '/src/instant/program.ts'); const { buildTransaction } = await import(process.env.REPO + '/src/instant/transaction.ts')
  const { owner } = require('./loop.cjs')
  const rpc = async (method, ...params) => { const r = await (await fetch(RPC || DEV, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw Error(r.error.message); return r.result }
  const a = await device(browser), { p } = a
  await a.load(); await a.open()
  a.net.drop = (m) => m === 'getMultipleAccounts' && 'before'; await a.click(); await a.says('No connection'); ok('connect, network down', true, await a.note()); a.net.drop = null
  await a.click(); await a.is('Turn on')
  a.net.drop = (m) => m === 'sendTransaction' && 'before'; await a.click(); await a.says('Not sure|Nothing moved'); ok('turn on, network down when sending', true, await a.note()); a.net.drop = null
  await a.idle().catch(() => {}); await a.is('Turn on|is on|Get'); ok('and it recovers', true, `${await a.act()} | ${await a.note()}`)
  await a.idle(); await a.load(); await a.open(); await a.is('Turn on|Get'); if (/Turn on/.test(await a.act())) await a.priced('turning on', () => a.go('turn on', 'is on'))
  await a.is('Get'); await a.priced('test USDC', () => a.go('get test USDC', '1,000 USDC')); await a.is('Deposit from'); await a.click(); await a.type('20'); await a.shot('add'); let left = 3; a.net.drop = (m) => /sendTransaction|getLatestBlockhash/.test(m) && left-- > 0 && 'busy'; await a.priced('deposit', () => a.go('deposit 20, busy network', 'Deposited')); a.net.drop = null; await p.click('.balance'); await p.click('.moves button:nth-child(2)'); await a.type('20'); await a.priced('withdrawal', () => a.go('withdraw 20', 'Sent to')); await a.close(); await a.open(); await a.is('Deposit from')
  const at = await addresses(owner), { value } = await rpc('getLatestBlockhash'); value.lastValidBlockHeight = BigInt(value.lastValidBlockHeight)
  const wire = Buffer.from(await buildTransaction([await deposit(at, 60000000n)], [], { version: 0, feePayer: owner, latest: value })).toString('base64')
  await rpc('sendTransaction', sign(wire), { encoding: 'base64' }); const t = Date.now(); await a.is('60 USDC arrived'); ok('sent from outside, noticed by itself', true, Date.now() - t + ' ms'); await a.shot('arrived'); await a.is('Buy')
  // Keyboard only
  await p.keyboard.press('Tab').catch(() => {}); await p.focus('.instant .sum input'); await p.keyboard.type('12.5'); await p.keyboard.press('Enter'); await a.is('Bought 12.50'); ok('type and Enter buys', true); await a.idle()
  await p.keyboard.type('5'); await p.keyboard.press('Enter'); await a.is('Bought 5 '); await p.keyboard.type('6'); await p.keyboard.press('Enter'); await a.is('Bought 6 '); ok('orders back to back without waiting', true); await a.idle(); ok('sums', /^36.50 USDC/.test(await a.note()), await a.note())
  await a.type('0.5'); ok('trades under 1 USDC', (await p.getAttribute('.act', 'aria-disabled')) === 'true', await a.note()); await a.type('')
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('#dialog').open); ok('Escape closes', true)
  // Prices really down
  a.net.drop = (m) => m === '/prices' && 'before'; await a.open(); await p.waitForTimeout(7500); await a.type('5'); await a.click(); await a.says('Nothing was traded'); ok('buy with no prices', true, await a.note()); a.net.drop = null
  a.net.drop = (m) => m === '/send' && 'before'; await a.type('5'); await a.click(); await a.says('Not sure'); a.net.drop = null; await p.waitForFunction(() => /Nothing was traded/.test(document.querySelector('.instant .note').textContent), null, { timeout: 100000 }); ok('order never reached us, settled by itself', true, await a.note())
  await a.type('5'); await a.go('and buys again', 'Bought')
  await p.click('.balance'); await p.waitForTimeout(300); await p.click('.moves button:nth-child(2)'); await p.click('.max'); await a.go('withdraw everything', 'Sent to'); await a.idle(); await a.close(); await a.open(); ok('out of cash offers a deposit', /Deposit USDC/.test(await a.act()), await a.note()); await a.click(); await p.waitForTimeout(200); ok('and goes there', /Deposit USDC/.test(await a.title()))
  await p.click('.instant .aside'); await a.is('Connect wallet'); ok('use another wallet', true)
}
