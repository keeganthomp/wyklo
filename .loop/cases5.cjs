// Closing the vault and getting its SOL back, then starting over. Ends with the vault closed.
module.exports = async (browser, { device, ok, owner, sign, RPC, DEV }) => {
  const prog = await import(process.env.REPO + '/src/instant/program.ts'), { buildTransaction } = await import(process.env.REPO + '/src/instant/transaction.ts')
  const rpc = async (method, ...params) => { const r = await (await fetch(RPC || DEV, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw Error(r.error.message + JSON.stringify(r.error.data || '')); return r.result }
  const sol = async () => (await rpc('getBalance', owner, { commitment: 'finalized' })).value
  const a = await device(browser), { p } = a, row = p.locator('.instant .lineitem', { hasText: 'Close vault' })
  const back = async () => Number(/([\d.]+) SOL/.exec(await row.textContent())[1]) * 1e9
  const close = async (name) => { const text = await back(), before = await sol(); const t = Date.now(); await row.click(); await a.is('returned'); const ms = Date.now() - t, got = await sol() - before; await a.shot('closed'); ok(name, text <= got && text >= got * 0.99, `said ${text / 1e9}, got ${got / 1e9} SOL, ${ms} ms`); await a.is('Turn on') }
  const deposit = async (v) => { await p.waitForTimeout(300); console.log('  before deposit: ' + await a.act()); if (/^Get/.test(await a.act())) await a.go('get test USDC', '1,000 USDC'); if (/from wallet/.test(await a.act())) await a.click(); await a.type(v); await a.go('deposit ' + v, 'Deposited'); await a.is('Buy') }
  const empty = async () => { await p.click('.balance'); await p.click('.moves button:nth-child(2)'); await p.click('.max'); await a.go('withdraw everything', 'Sent to'); await p.waitForTimeout(300) }
  await a.load(); await a.open(); await a.click(); await a.is('Turn on'); await a.priced('turning on', () => a.go('turn on', 'is on')); await p.waitForTimeout(300)
  if (!/^Buy/.test(await a.act())) await deposit('20')
  await p.click('.balance'); await p.waitForTimeout(250); await row.click({ force: true }); ok('not while there is money', /withdraw everything first/.test(await a.note()), await a.note()); await a.shot('not-empty'); await a.close(); await a.open()
  await empty(); await a.shot('empty')
  await a.mode('decline'); await row.click(); await a.says('Canceled'); ok('close declined', true, await a.note()); await a.mode('ok')
  await close('closing')
  await a.priced('opening again', () => a.go('turn on after closing', 'is on')); await p.waitForTimeout(1500); await deposit('5'); await empty()
  // A crumb worth less than a trade, in a token the wallet has no account for
  const at = await prog.addresses(owner), { value } = await rpc('getLatestBlockhash'); value.lastValidBlockHeight = BigInt(value.lastValidBlockHeight)
  const wire = Buffer.from(await buildTransaction([await prog.mintTestTokens(at.vault, prog.markets.JUP.mint, 1000n)], [], { version: 0, feePayer: owner, latest: value })).toString('base64')
  await rpc('sendTransaction', sign(wire), { encoding: 'base64' }); await p.waitForTimeout(RPC ? 1500 : 5000); await a.load(); await a.open(); await a.is('Buy|Deposit'); await p.waitForTimeout(500)
  await p.click('.balance'); await p.waitForTimeout(600); await close('closing with a crumb left')
  const [mine] = await prog.tokenAccount(owner, prog.markets.JUP.mint); const left = await rpc('getTokenAccountBalance', mine, { commitment: 'finalized' }).catch((e) => ({ value: { amount: e.message } })); ok('the crumb is in the wallet', left.value.amount !== '0' && /^\d+$/.test(left.value.amount), left.value.amount)
  ok('nothing is left on chain', !(await rpc('getAccountInfo', at.vault, { commitment: 'finalized' })).value && !(await rpc('getTokenAccountsByOwner', at.vault, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'base64', commitment: 'finalized' })).value.length)
}
