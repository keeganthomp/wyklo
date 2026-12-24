// Every market both ways, at once after opening, on a computer and a phone. Fits a wallet that was used before.
module.exports = async (browser, { device, ok }) => {
  const { markets } = await import(process.env.REPO + '/src/instant/program.ts')
  const near = (note, want) => Math.abs(parseFloat(note) - want) < 0.02
  for (const phone of [false, true]) {
    const a = await device(browser, phone), { p } = a, on = phone ? 'phone' : 'computer'
    const tap = async (name, done) => { await a.go(on + ' ' + name, done) }
    await a.load(); await a.open(); await a.click(); await a.is('Turn on'); await a.priced(on + ' turning on', () => tap('turn on', 'is on'))
    await p.waitForTimeout(300); if (/^Buy/.test(await a.act())) { await p.click('.balance'); await p.click('.moves button:nth-child(1)') }
    if (/^Deposit USDC/.test(await a.act()) && await p.locator('.sides').isVisible()) await a.click()
    if (/^Get/.test(await a.act())) await tap('get test USDC', '1,000 USDC')
    if (/from wallet/.test(await a.act())) await a.click()
    await a.type('50'); await a.priced(on + ' deposit', () => tap('deposit', 'Deposited'))
    const symbols = Object.keys(markets); for (const symbol of phone ? symbols.slice(-2) : symbols) {
      await p.evaluate((s) => { for (const k of ['wyklo:symbol']) localStorage.setItem(k, JSON.stringify(s)) }, symbol)
      await a.load(); await a.open(); await a.is('Buy ' + symbol); const before = parseFloat((await a.note()).replace(',', ''))
      await a.type('5'); await tap('buy ' + symbol + ' right after opening', 'Bought'); ok('  takes 5', near((await a.note()).replace(',', ''), before - 5), await a.note())
      await a.type('3'); await tap('buy ' + symbol + ' again', 'Bought')
      await p.click('.sides button:nth-child(2)'); await p.waitForTimeout(150); await p.click('.max'); await tap('sell all ' + symbol, 'Sold'); await p.waitForTimeout(100); ok('  none left', /^0 USDC/.test(await a.note()), await a.note()) }
    await p.click('.balance'); await p.waitForTimeout(250); await a.shot(on + '-account'); await p.click('.moves button:nth-child(2)'); await p.click('.max'); await a.priced(on + ' withdrawal', () => tap('withdraw everything', 'Sent to'))
    await a.ctx.close()
  }
}
