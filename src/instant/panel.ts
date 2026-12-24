import { assetName, dollarCents, type Ticker } from '../market/assets.ts'
import { money, number, quantity } from '../shared/format.ts'
import { reducedMotion } from '../shared/motion.ts'
import { bindDecimal, decimalText, groupDecimal } from '../ui/decimal.ts'
import { close, dialog, modal, notify } from '../ui/dialogs.ts'
import { $, active, setText } from '../ui/dom.ts'
import { icon, svg, vaultShapes } from '../ui/icons.ts'
import { orderKeypad } from '../ui/keypad.ts'
import { attempt, Stopped } from './attempt.ts'
import { qrCode } from './qr.ts'
import { testMoney, type Account, type Step, type Vault } from './vault.ts'

type Screen = 'start' | 'deposit' | 'add' | 'trade' | 'account' | 'withdraw' | 'how'
type Phase = 'idle' | 'connecting' | 'wallet' | 'sent' | 'done' | 'unknown'

interface Job {
  // The three words of a button's life: "Buying $25", "Bought $25". The wallet step names itself.
  doing: string
  done: string
  act(step: Step): Promise<Account>
  next: Screen
}

interface Market {
  symbol(): Ticker
  price(symbol: Ticker): number | undefined
  // Go back to paper trading.
  paper(): void
}

// The most a trade without popups can lose to bad prices in a day. The vault enforces it.
const protection = '$25 a day'

const markup = `
  <div class="stage"></div>
  <div class="sides" role="group" aria-label="Order side"><button>Buy</button><button>Sell</button></div>
  <label class="sum"><span aria-hidden="true">$</span><input autocomplete="off" placeholder="0"><small>USDC</small></label>
  <p class="note" role="status"></p>
  <div class="keys" role="group" aria-label="Amount keypad"></div>
  <button class="primary act"><span></span></button>
  <button class="aside"></button>`

const figure = `<div class="path" aria-hidden="true">
  <span>${svg('', vaultShapes.wallet)}Your wallet</span><i></i><span>${svg('', vaultShapes.lock)}Your vault</span><i></i><span>${svg('', vaultShapes.candles)}The market</span>
</div>`

const wholeCents = (value: number) => Math.floor(value * 100 + 1e-6) / 100
function usdc(value: number) {
  const amount = wholeCents(value)
  return number(amount, amount % 1 ? 2 : 0) + ' USDC'
}

export function instantPanel(vault: Vault, market: Market) {
  const root = document.createElement('div')
  root.className = 'instant'
  root.innerHTML = markup
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  const stage = find('.stage')
  const input = find<HTMLInputElement>('.sum input')
  const note = find('.note')
  const act = find<HTMLButtonElement>('.act')
  const aside = find<HTMLButtonElement>('.aside')
  const [buyButton, sellButton] = root.querySelectorAll<HTMLButtonElement>('.sides button')
  const keys = find('.keys')
  const mode = document.createElement('button')
  mode.className = 'mode'
  mode.setAttribute('aria-label', 'Live trading. Switch to Paper')
  keys.innerHTML = $('keypad').innerHTML
  const selectField = orderKeypad(root, keys, input)

  let account: Account | undefined
  let screen: Screen = 'start'
  let previous: Screen = 'start'
  let buy = true
  let phase: Phase = 'idle'
  let job: Job | undefined
  let cancel: AbortController | undefined
  let problem = ''
  let settle: ReturnType<typeof setTimeout>
  let watching: ReturnType<typeof setTimeout>
  let checks = 0

  const busy = () => phase === 'connecting' || phase === 'wallet' || phase === 'sent'
  const shown = () => root.isConnected && dialog.open && !dialog.inert
  const on = () => !!account && account.until > Date.now()
  const worth = (symbol: Ticker) => (account?.held[symbol] ?? 0) * (market.price(symbol) ?? 0)

  const funded = () => !!account && (account.cash > 0 || Object.values(account.held).some(Boolean))
  const home = () => (!account ? 'start' : on() && !funded() ? 'deposit' : 'trade')
  // Nothing can be traded until instant trading is on.
  const blocked = () => screen === 'trade' && !on()
  const outOfCash = () => screen === 'trade' && buy && !limit()

  // The most this screen can spend, in whole cents.
  function limit() {
    if (!account) return 0
    const most =
      screen === 'add' || screen === 'deposit'
        ? account.wallet
        : screen === 'trade' && !buy
          ? worth(market.symbol())
          : account.cash
    return wholeCents(most)
  }
  function dollars() {
    try {
      return Number(dollarCents(decimalText(input))) / 100
    } catch {
      return 0
    }
  }

  function say(label: string, hint: string, { enabled = true, tone = '' } = {}) {
    const text = act.querySelector('span')!
    if (text.textContent !== label) {
      text.textContent = label
      // Typing changes the amount in the label. Only a new step should move.
      if (phase !== act.dataset.phase && !reducedMotion())
        text.animate([{ opacity: 0, transform: 'translateY(8px)' }, {}], {
          duration: 180,
          easing: 'ease-out',
        })
    }
    act.querySelector('.check')?.remove()
    if (phase === 'done') act.insertAdjacentHTML('afterbegin', icon('check'))
    act.dataset.phase = root.dataset.phase = phase
    act.setAttribute('aria-busy', String(busy()))
    // A disabled button would drop keyboard focus, so it stays focusable while it works.
    act.setAttribute('aria-disabled', String(!enabled || busy() || phase === 'done'))
    setText(note, hint)
    note.dataset.tone = tone
  }

  // Put the current state into words. Every state has a button that leads somewhere.
  function refresh() {
    if (phase === 'idle' && blocked() !== root.hasAttribute('data-blocked')) fill()
    input.style.width = Math.max(1, input.value.length) + 'ch'
    const value = dollars()
    const most = limit()
    const symbol = market.symbol()
    aside.hidden = screen === 'trade' && !root.hasAttribute('data-blocked')
    // Hidden without giving up its space, so the button above never moves.
    aside.inert = phase === 'sent' || phase === 'done' || phase === 'unknown'
    setText(aside, screen === 'how' ? 'Done' : screen === 'add' ? 'Back' : 'How it works')

    if (phase === 'connecting') {
      setText(aside, 'Cancel')
      return say('Connecting', 'Your wallet may ask first')
    }
    if (phase === 'wallet') {
      setText(aside, 'Cancel')
      return say('Approve in your wallet', 'Nothing moves until you approve')
    }
    if (phase === 'sent') {
      return say(job!.doing, screen === 'trade' ? '' : 'Usually takes a second or two')
    }
    if (phase === 'done') {
      return say(job!.done, '')
    }
    if (phase === 'unknown') {
      return say('Check again', problem, { tone: 'issue' })
    }

    const tone = problem && !problem.startsWith('Canceled') ? 'issue' : ''
    if (screen === 'account' || screen === 'how') return say('', problem, { tone })
    if (screen === 'start')
      return say(vault.wallets().length ? 'Connect wallet' : 'Check again', problem || noWallet(), {
        tone,
      })
    const over = value > most
    const enabled = value > 0 && !over
    if (blocked())
      return say(
        'Turn on instant trading',
        problem || `Lasts 7 days, with bad-swap protection of ${protection}`,
        { tone },
      )
    if (screen === 'deposit') {
      return say(
        most ? 'Deposit from wallet' : 'Get ' + number(testMoney, 0) + ' test USDC',
        problem || (most ? usdc(most) : 'No USDC') + ' in your wallet',
        { tone },
      )
    }
    if (outOfCash()) return say('Deposit USDC', problem || 'No USDC left to spend', { tone })
    const hint =
      problem ||
      (over
        ? 'You have ' + (screen === 'trade' && !buy ? money(most) + ' of ' + symbol : usdc(most))
        : screen !== 'trade'
          ? ''
          : buy
            ? usdc(most) + ' to spend'
            : money(most) + ' of ' + symbol)
    const label =
      screen === 'trade'
        ? (buy ? 'Buy ' : 'Sell ') + symbol
        : (screen === 'add' ? 'Deposit ' : 'Withdraw ') + (value ? usdc(value) : 'USDC')
    say(label, hint, { enabled, tone: over ? 'issue' : tone })
  }
  const noWallet = () =>
    vault.wallets().length ? '' : 'No wallet found. Open Wyklo in your wallet’s browser.'

  const titles: Record<Screen, string> = {
    start: '',
    deposit: 'Deposit USDC',
    add: 'Deposit USDC',
    trade: '',
    account: 'Your money',
    withdraw: 'Withdraw USDC',
    how: 'How it works',
  }

  const heading = () =>
    setText($('title'), (titles[screen] || assetName(market.symbol())) + ' · Test money')
  // Start with an amount the wallet can cover. Typing replaces it.
  function suggest() {
    input.value = screen === 'add' && limit() ? groupDecimal(String(Math.min(100, limit()))) : ''
    selectField(input, true)
  }
  // Money sent to the address can come from anywhere, so keep looking while it is on screen.
  async function look() {
    if (!shown() || screen !== 'deposit') return
    if (phase === 'idle' && !document.hidden) {
      const before = account!
      const now = await vault.read().catch(() => before)
      if (phase === 'idle' && account === before && screen === 'deposit') {
        if (now.cash > before.cash) {
          job = {
            doing: '',
            done: usdc(now.cash - before.cash) + ' arrived',
            act: vault.read,
            next: 'trade',
          }
          return finish(now)
        }
        account = now
        refresh()
      }
    }
    clearTimeout(watching)
    watching = setTimeout(look, 3000)
  }

  function show(next: Screen) {
    if (next !== screen) previous = screen
    screen = next
    problem = ''
    root.dataset.screen = next
    heading()
    input.setAttribute('aria-label', next === 'trade' ? 'Amount USD' : 'Amount USDC')
    suggest()
    active(buyButton, buy)
    active(sellButton, !buy)
    root.dataset.side = buy ? 'buy' : 'sell'
    fill()
    refresh()
    if (!input.readOnly && input.offsetParent) {
      input.focus({ preventScroll: true })
      input.select()
    }
    void look()
  }
  function fill() {
    stage.replaceChildren()
    root.toggleAttribute('data-blocked', blocked())
    if (screen === 'start')
      stage.innerHTML =
        '<h3>Trade with a tap.</h3><p>Approve once in your wallet. After that, no popups when you buy or sell.</p>'
    if (screen === 'deposit') depositStage()
    if (screen === 'add' || screen === 'withdraw') moveStage()
    if (blocked())
      stage.innerHTML = funded()
        ? '<h3>Instant trading is off.</h3><p>Your money is still in your vault. One approval turns it back on.</p>'
        : '<h3>One approval to start.</h3><p>This creates your vault, which only you can take money out of. Then add USDC and trade.</p>'
    else if (screen === 'trade') tradeStage()
    if (screen === 'account') accountStage()
    if (screen === 'how') howStage()
  }

  function button(label: string, className: string, click: () => void) {
    const b = document.createElement('button')
    b.className = className
    b.textContent = label
    b.onclick = () => {
      if (phase === 'idle') click()
    }
    return b
  }
  function total() {
    const held = Object.keys(account?.held ?? {}) as Ticker[]
    return held.reduce((sum, symbol) => sum + worth(symbol), account?.cash ?? 0)
  }
  function line(label: string, value: string) {
    const row = document.createElement('div')
    row.className = 'between'
    const [name, amount] = [document.createElement('span'), document.createElement('span')]
    name.textContent = label
    amount.textContent = value
    row.append(name, amount)
    return row
  }
  function tradeStage() {
    const balance = button(money(total()), 'balance', () => show('account'))
    balance.setAttribute('aria-label', 'Your money, ' + money(total()))
    stage.append(balance)
  }
  // An address that works from any wallet or exchange.
  function depositStage() {
    const text = vault.address()
    const copy = button('', 'address', async () => {
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        // Show all of it, selected, ready to copy by hand.
        copy.textContent = text
        return getSelection()?.selectAllChildren(copy)
      }
      copy.innerHTML = 'Copied' + icon('check')
      setTimeout(label, 1600)
    })
    const label = () => (copy.innerHTML = text.slice(0, 6) + '…' + text.slice(-6) + icon('copy'))
    label()
    copy.setAttribute('aria-label', 'Copy your deposit address')
    stage.innerHTML =
      qrCode(text) +
      '<p>Send USDC on Solana to this address.<br>It’s for testing, so never send real money.</p>'
    stage.firstElementChild!.after(copy)
  }
  // Where the money comes from, where it goes and what is in each.
  function moveStage() {
    if (!account) return
    const adding = screen === 'add'
    const wallet = usdc(account.wallet)
    const cash = usdc(account.cash)
    const from = line(adding ? 'From your wallet' : 'From your vault', adding ? wallet : cash)
    const max = button('Max', 'max', () => {
      input.value = groupDecimal(String(limit()))
      selectField(input, true)
      problem = ''
      refresh()
    })
    from.lastElementChild!.prepend(max)
    stage.append(from, line(adding ? 'To your vault' : 'To your wallet', adding ? cash : wallet))
  }
  function accountStage() {
    if (!account) return
    const sum = document.createElement('h3')
    sum.textContent = money(total())
    const moves = document.createElement('div')
    moves.className = 'moves'
    moves.append(
      button('Deposit', 'primary', () => show('deposit')),
      button('Withdraw', 'minor', () => show('withdraw')),
    )
    const held = (Object.entries(account.held) as [Ticker, number][])
      .filter(([, units]) => units > 0)
      .map(([symbol, units]) =>
        line(quantity(symbol, Number(units.toPrecision(6))), money(worth(symbol))),
      )
    const toggle = button('Instant trading', 'lineitem', () =>
      on()
        ? run({ doing: 'Turning off', done: 'Turned off', act: vault.turnOff, next: 'account' }, false)
        : run({
            doing: 'Turning on',
            done: 'Instant trading is on',
            act: vault.turnOn,
            next: 'account',
          }),
    )
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-checked', String(on()))
    toggle.insertAdjacentHTML('beforeend', '<span class="toggle"></span>')
    stage.append(
      sum,
      moves,
      line('USDC', money(account.cash)),
      ...held,
      toggle,
      line('Bad-swap protection', protection),
    )
  }
  function howStage() {
    stage.innerHTML =
      figure +
      `<p><strong>Only your wallet can take money out.</strong>Not Wyklo, and not this browser.</p>
      <p><strong>Taps can only trade.</strong>What you buy stays in your vault.</p>
      <p><strong>Bad swaps are refused.</strong>Your vault checks the price of every trade. It can’t stop the market from falling.</p>`
  }

  async function run(next: Job, popup = true) {
    if (busy() || phase === 'done') return
    clearTimeout(settle)
    job = next
    checks = 0
    problem = ''
    phase = popup ? 'wallet' : 'sent'
    cancel = new AbortController()
    root.dataset.busy = ''
    refresh()
    try {
      const result = await attempt(
        next.act,
        () => {
          phase = 'sent'
          refresh()
        },
        cancel.signal,
      )
      finish(result)
    } catch (e) {
      stopped(e as Stopped)
    }
  }
  function finish(result: Account) {
    account = result
    phase = 'done'
    delete root.dataset.busy
    // Turning trading on keeps its own words until the next screen.
    if (!root.hasAttribute('data-blocked')) fill()
    if (job!.next === screen) suggest()
    refresh()
    if (!shown()) notify(job!.done)
    settle = setTimeout(() => {
      phase = 'idle'
      show(job!.next)
    }, 1100)
  }
  function stopped({ reason, message }: Stopped) {
    phase = reason === 'unknown' ? 'unknown' : 'idle'
    if (phase === 'idle') delete root.dataset.busy
    problem =
      reason === 'unknown'
        ? 'Not sure that went through. Checking won’t resend it.'
        : (reason === 'canceled'
            ? 'Canceled.'
            : reason === 'silent'
              ? 'Your wallet didn’t answer.'
              : message || 'That didn’t go through.') +
          (screen === 'trade' && on() ? ' Nothing was traded.' : ' Nothing moved.')
    if (!shown()) notify(problem)
    if (phase === 'unknown') checkLater()
    refresh()
  }
  // Usually answers before anyone reads the message. Slows down while the connection stays lost.
  function checkLater() {
    settle = setTimeout(check, Math.min(3000 * 2 ** checks++, 60000))
  }
  async function check() {
    clearTimeout(settle)
    if (phase !== 'unknown') return
    phase = 'sent'
    const { doing } = job!
    job!.doing = 'Checking'
    refresh()
    try {
      const now = await attempt(
        (step) => {
          step.sent()
          return vault.check()
        },
        () => {},
      )
      job!.doing = doing
      if (now.landed) return finish(now.account)
      account = now.account
      stopped(new Stopped('failed'))
    } catch {
      job!.doing = doing
      phase = 'unknown'
      refresh()
      checkLater()
    }
  }

  async function connect(wallet: string) {
    phase = 'connecting'
    problem = ''
    cancel = new AbortController()
    refresh()
    try {
      account = await attempt(
        () => vault.connect(wallet),
        () => {},
        cancel.signal,
      )
      phase = 'idle'
      show(home())
    } catch (e) {
      phase = 'idle'
      problem =
        (e as Stopped).reason === 'canceled'
          ? 'Canceled. Connect when you’re ready.'
          : 'Your wallet didn’t connect. Try again.'
      refresh()
    }
  }
  function start() {
    const wallets = vault.wallets()
    if (wallets.length < 2) return wallets.length ? connect(wallets[0]) : refresh()
    stage.replaceChildren(...wallets.map((name) => button(name, 'lineitem', () => connect(name))))
    say('Choose a wallet', '', { enabled: false })
  }

  function submit() {
    if (phase === 'unknown') return check()
    if (phase !== 'idle') return
    if (screen === 'start') return start()
    if (screen === 'trade' && !on())
      return run({
        doing: 'Turning on',
        done: 'Instant trading is on',
        act: vault.turnOn,
        next: funded() ? 'trade' : 'deposit',
      })
    if (screen === 'deposit' && limit()) return show('add')
    if (screen === 'deposit')
      return run({
        doing: 'Getting ' + usdc(testMoney),
        done: usdc(testMoney) + ' in your wallet',
        act: vault.fund,
        next: 'deposit',
      })
    if (outOfCash()) return show('deposit')
    const value = dollars()
    if (!value || value > limit()) return
    if (screen === 'add')
      return run({
        doing: 'Depositing ' + usdc(value),
        done: 'Deposited ' + usdc(value),
        act: (step) => vault.add(value, step),
        next: 'trade',
      })
    if (screen === 'withdraw')
      return run({
        doing: 'Withdrawing ' + usdc(value),
        done: 'Sent to your wallet',
        act: (step) => vault.withdraw(value, step),
        next: 'account',
      })
    const text = money(value, value % 1 ? 2 : 0)
    const order = { symbol: market.symbol(), buy, dollars: value }
    return run(
      {
        doing: (buy ? 'Buying ' : 'Selling ') + text,
        done: (buy ? 'Bought ' : 'Sold ') + text + ' of ' + order.symbol,
        act: (step) => vault.trade(order, step),
        next: 'trade',
      },
      false,
    )
  }
  act.onclick = submit
  aside.onclick = () => {
    if (phase === 'wallet' || phase === 'connecting') return cancel?.abort()
    show(screen === 'how' ? previous : screen === 'add' ? 'deposit' : 'how')
  }
  bindDecimal(input, () => {
    if (busy() || phase === 'unknown') return
    // Typing the next order skips the rest of the tick.
    if (phase === 'done' && job!.next === screen) {
      clearTimeout(settle)
      phase = 'idle'
    }
    problem = ''
    if (screen === 'trade' && dollars()) vault.prepare?.(market.symbol())
    refresh()
  })
  input.onkeydown = (e) => {
    if (e.key === 'Enter') submit()
  }
  function side(isBuy: boolean) {
    if (phase !== 'idle') return
    buy = isBuy
    show('trade')
  }
  buyButton.onclick = () => side(true)
  sellButton.onclick = () => side(false)
  // It stays in the shared heading, beside Close. The style sheet hides it in every other dialog.
  $('close').before(mode)
  mode.innerHTML = 'Live' + $('mode').querySelector('svg')!.outerHTML
  mode.onclick = () => {
    close()
    market.paper()
  }

  return function open(isBuy: boolean) {
    if (phase === 'done') {
      clearTimeout(settle)
      phase = 'idle'
    }
    modal('Live trading', '', 'instant')
    $('content').append(root)
    if (phase !== 'idle') {
      heading()
      return refresh()
    }
    buy = isBuy
    // Say again what stopped them last time.
    const before = problem
    const same = home() === screen
    show(home())
    if (same && before) {
      problem = before
      refresh()
    }
  }
}
