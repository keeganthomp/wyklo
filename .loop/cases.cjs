module.exports = async (browser, { device, ok }) => {
  const a = await device(browser), { p } = a
  await a.load(); await a.open()
  // Connecting
  ok('title says Devnet', /· Devnet$/.test(await a.title()), await a.title())
  await a.mode('decline'); await a.click(); await a.says('Canceled'); ok('declined connect', /Connect wallet/.test(await a.act()), await a.note())
  await a.mode('ok'); let t = Date.now(); await a.click(); await a.is('Turn on'); ok('connect', true, Date.now() - t + ' ms')
  // Turning on
  for (const [m, words] of [['decline', 'Canceled'], ['locked', 'Nothing moved'], ['tamper', 'changed the request']]) { await a.mode(m); await a.click(); await a.says(words); ok('turn on, wallet ' + m, /Turn on/.test(await a.act()), await a.note()) }
  await a.mode('silent'); await a.click(); await a.is('Approve'); await p.click('.instant .aside'); await a.says('Canceled'); ok('turn on, silent wallet, Cancel', true)
  await a.mode('late'); await a.click(); await a.is('Approve'); await a.close(); await p.waitForTimeout(300); await a.open(); ok('closed while the wallet asks, reopened', /Approve/.test(await a.act()), await a.act())
  await p.evaluate(() => approveLate()); await a.is('is on'); ok('approved after reopening', true); await a.is('Get 1,000'); await a.mode('ok'); await a.shot('deposit')
  ok('address is real', /^\w{6}…\w{6}/.test(await p.textContent('.address')), await p.textContent('.address'))
  await p.click('.address'); await p.waitForTimeout(150); ok('copy address', /Copied|^\w{32,44}$/.test(await p.textContent('.address')), await p.textContent('.address'))
  await a.close(); await a.open(); ok('reopen lands on deposit', /Deposit USDC/.test(await a.title()))
  // Money
  await a.go('get test USDC', 'USDC in your wallet|USDC'); await a.is('Deposit from'); ok('wallet balance is read', /1,000 USDC in wallet/.test(await a.note()), await a.note())
  await a.click(); await a.is('Deposit 100 USDC'); await p.click('.max'); ok('Max', /1,000 USDC/.test(await a.act()), await a.act())
  await a.type('1000.01'); ok('too much', (await p.getAttribute('.act', 'aria-disabled')) === 'true', await a.note())
  await a.type('0'); ok('zero', (await p.getAttribute('.act', 'aria-disabled')) === 'true'); await a.type('100')
  await a.mode('decline'); await a.click(); await a.says('Canceled'); ok('deposit declined, amount kept', (await p.inputValue('.sum input')) === '100', await a.act())
  await a.mode('ok'); a.net.drop = (m) => m === 'sendTransaction' && 'after'; await a.click(); await a.says('Not sure'); a.net.drop = null; await a.shot('unknown'); await a.is('Deposited'); ok('deposit, connection lost after sending', true, 'found it on its own'); await a.is('Buy SOL'); ok('deposited once', /^100 USDC/.test(await a.note()), await a.note())
  // Trading
  await a.type('25'); await p.waitForTimeout(1500); await a.go('buy 25', 'Bought'); ok('after buying', /^75 USDC/.test(await a.note()), await a.note())
  await a.type('10'); a.net.drop = (m) => m === '/send' && 'after'; await a.click(); await a.says('Not sure'); a.net.drop = null; await a.is('Bought'); await a.idle(); ok('buy, answer lost', /^65 USDC/.test(await a.note()), await a.note())
  await a.type('10'); a.net.drop = (m) => m === '/prices' && 'before'; await p.waitForTimeout(100); await p.keyboard.press('Enter'); await p.waitForTimeout(3000); ok('buy, prices down', true, `${await a.act()} | ${await a.note()}`); a.net.drop = null; await a.idle().catch(() => {})
  await a.type('10'); await a.click(); await a.is('Buying'); await a.close(); await p.waitForSelector('#toast.visible'); ok('closed while buying, told by a notice', true, await p.textContent('#toast')); await p.waitForTimeout(1300); await a.open()
  await p.click('.sides button:nth-child(2)'); await p.waitForTimeout(200); ok('sell shows what is held', /of SOL/.test(await a.note()), await a.note()); await p.click('.max'); await a.go('sell everything', 'Sold'); await p.waitForTimeout(100); ok('nothing left to sell', /^0 USDC of SOL/.test(await a.note()), await a.note())
  // Reload and come back
  await a.load(); t = Date.now(); await a.open(); await a.is('Buy|Deposit'); ok('reload goes straight to trading', (await p.evaluate(() => window.signed || 0)) === 0, Date.now() - t + ' ms with opening')
  // Account
  await p.click('.balance'); await p.waitForTimeout(250); await a.shot('account'); await p.click('.moves button:nth-child(2)'); await a.type('40'); await a.mode('decline'); await a.click(); await a.says('Canceled'); ok('withdraw declined', true); await a.mode('ok'); await a.go('withdraw 40', 'Sent to')
  await p.click('[role=switch]'); t = Date.now(); await a.is('Turned off'); ok('turn off', true, Date.now() - t + ' ms, no popup'); await a.idle(); await a.close(); await a.open(); ok('off, with money', /Instant trading is off/.test(await p.textContent('.stage')), await p.textContent('.stage')); await a.shot('off')
  await a.go('turn on again', 'is on'); await a.is('Buy')
  // Another computer
  const b = await device(browser); await b.load(); await b.open(); await b.click(); await b.is('Turn on'); ok('second computer sees the money', /still here/.test(await b.p.textContent('.stage')), await b.p.textContent('.stage')); await b.go('second computer turns on', 'is on'); await b.is('Buy')
  await b.type('5'); await b.go('second computer buys', 'Bought')
  await a.type('5'); await a.click(); await p.waitForTimeout(4000); await a.shot('replaced'); ok('first computer after being replaced', /Turn on/.test(await a.act()), `${await a.act()} | ${await a.note()}`)
  await b.ctx.close()
}
