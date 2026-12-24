import { assets, dollarCents, type Ticker } from '../market/assets.ts'
import { money, quantity } from '../shared/format.ts'
import { reducedMotion } from '../shared/motion.ts'
import { bindDecimal, decimalText, groupDecimal } from '../ui/decimal.ts'
import { close, dialog, modal, notify } from '../ui/dialogs.ts'
import { $, active, setText } from '../ui/dom.ts'
import { icon, svg } from '../ui/icons.ts'
import { orderKeypad } from '../ui/keypad.ts'
import { attempt, Stopped } from './attempt.ts'
import type { Account, Step, Vault } from './vault.ts'

type Screen = 'start' | 'add' | 'trade' | 'account' | 'withdraw' | 'how'
type Phase = 'idle' | 'connecting' | 'wallet' | 'sent' | 'done' | 'unknown'

interface Job {
  /** The three words of a button's life: "Buying $25", "Bought $25". The wallet step names itself. */
  doing: string
  done: string
  act(step: Step): Promise<Account>
  next: Screen
}

interface Market {
  symbol(): Ticker
  price(symbol: Ticker): number | undefined
  /** Go back to paper trading. */
  paper(): void
}

/** The most a trade without popups can lose to bad prices in a day. The vault enforces it. */
const protection = '$25 a day'

const markup = `
  <div class="stage"></div>
  <div class="sides" role="group" aria-label="Order side"><button>Buy</button><button>Sell</button></div>
  <label class="sum"><span aria-hidden="true">$</span><input aria-label="Amount USD" autocomplete="off" placeholder="0"></label>
  <p class="note" role="status"></p>
  <div class="keys" role="group" aria-label="Amount keypad"></div>
  <button class="primary act"><span></span></button>
  <button class="aside"></button>`

const shapes = {
  wallet: 'M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 7a2 2 0 0 1 2-2h10v2M16 13.5h.01',
  lock: 'M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6zM12 14.5v2',
  candles: 'M7 4v3m0 8v4M4.500 7h5v8h-5zM17 5v4m0 7v3M14.500 9h5v7h-5z',
}
const figure = `<div class="path" aria-hidden="true">
  <span>${svg('', shapes.wallet)}Your wallet</span><i></i><span>${svg('', shapes.lock)}Your vault</span><i></i><span>${svg('', shapes.candles)}The market</span>
</div>`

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
  orderKeypad(root, keys, input)

  let account: Account | undefined
  let screen: Screen = 'start'
  let previous: Screen = 'start'
  let buy = true
  let phase: Phase = 'idle'
  let job: Job | undefined
  let cancel: AbortController | undefined
  let problem = ''
  let settle: ReturnType<typeof setTimeout>
  let checks = 0

  const busy = () => phase === 'connecting' || phase === 'wallet' || phase === 'sent'
  const shown = () => root.isConnected && dialog.open && !dialog.inert
  const on = () => !!account && account.until > Date.now()
  const worth = (symbol: Ticker) => (account?.held[symbol] ?? 0) * (market.price(symbol) ?? 0)

  /** The most this screen can spend, in whole cents. */
  function limit() {
    if (!account) return 0
    const most =
      screen === 'add'
        ? account.wallet
        : screen === 'trade' && !buy
          ? worth(market.symbol())
          : account.cash
    return Math.floor(most * 100 + 1e-6) / 100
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

  /** Put the current state into words. Every state has a button that leads somewhere. */
  function refresh() {
    input.style.width = Math.max(1, input.value.length) + 'ch'
    const value = dollars()
    const most = limit()
    const symbol = market.symbol()
    aside.hidden = screen === 'trade'
    setText(aside, screen === 'how' ? 'Done' : 'How it works')

    if (phase === 'connecting') {
      setText(aside, 'Cancel')
      return say('Connecting', 'Your wallet may ask first')
    }
    if (phase === 'wallet') {
      aside.hidden = false
      setText(aside, 'Cancel')
      return say('Approve in your wallet', 'Nothing moves until you approve')
    }
    if (phase === 'sent') {
      aside.hidden = true
      return say(job!.doing, screen === 'trade' ? '' : 'Usually takes a second or two')
    }
    if (phase === 'done') {
      aside.hidden = true
      return say(job!.done, '')
    }
    if (phase === 'unknown') {
      aside.hidden = true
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
    const amount = value ? ' ' + money(value, value % 1 ? 2 : 0) : ''
    if (screen === 'trade' && !on())
      return say('Turn on instant trading', problem || 'One approval, good for 7 days', { tone })
    const hint =
      problem ||
      (over
        ? 'You have ' + money(most)
        : screen === 'add'
          ? money(most) + ' USDC in your wallet'
          : money(most) +
            (screen === 'withdraw' ? ' ready to withdraw' : buy ? ' to spend' : ' of ' + symbol))
    const verb =
      screen === 'add' ? 'Add' : screen === 'withdraw' ? 'Withdraw' : (buy ? 'Buy ' : 'Sell ') + symbol
    say(verb + (screen === 'trade' ? '' : amount), hint, { enabled, tone: over ? 'issue' : tone })
  }
  const noWallet = () =>
    vault.wallets().length ? '' : 'No wallet found. Open Wyklo in your wallet’s browser.'

  const titles: Record<Screen, string> = {
    start: '',
    add: 'Add money',
    trade: '',
    account: 'Your money',
    withdraw: 'Withdraw',
    how: 'How it works',
  }

  function show(next: Screen, amount = '') {
    if (next !== screen) previous = screen
    screen = next
    problem = ''
    root.dataset.screen = next
    const title = titles[next] || assets[market.symbol()].name.split(' · ')[0]
    setText($('title'), title + (vault.practice ? ' · Pretend money' : ''))
    input.value = groupDecimal(amount)
    active(buyButton, buy)
    active(sellButton, !buy)
    root.dataset.side = buy ? 'buy' : 'sell'
    fill()
    refresh()
    if (!input.readOnly && input.offsetParent) input.focus({ preventScroll: true })
  }
  function fill() {
    stage.replaceChildren()
    if (screen === 'start')
      stage.innerHTML =
        '<h3>Trade with a tap.</h3><p>Approve once in your wallet. After that, no popups when you buy or sell.</p>'
    if (screen === 'add' && !on())
      stage.innerHTML = `<p>One approval adds your money and turns on trading without popups for 7 days, with bad-swap protection of ${protection}.</p>`
    if (screen === 'trade') tradeStage()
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
  function accountStage() {
    if (!account) return
    const sum = document.createElement('h3')
    sum.textContent = money(total())
    const moves = document.createElement('div')
    moves.className = 'moves'
    moves.append(
      button('Add', 'primary', () => show('add', '100')),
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
      line('Cash', money(account.cash)),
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
    if (job!.next === screen) input.value = ''
    delete root.dataset.busy
    fill()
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
  /** Usually answers before anyone reads the message. Slows down while the connection stays lost. */
  function checkLater() {
    settle = setTimeout(check, Math.min(3000 * 2 ** checks++, 60_000))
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
      if (total() > 0) show('trade')
      else show('add', '100')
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
        next: 'trade',
      })
    const value = dollars()
    if (!value || value > limit()) return
    const text = money(value, value % 1 ? 2 : 0)
    if (screen === 'add')
      return run({
        doing: 'Adding ' + text,
        done: 'Added ' + text,
        act: (step) => vault.add(value, step),
        next: 'trade',
      })
    if (screen === 'withdraw')
      return run({
        doing: 'Withdrawing ' + text,
        done: 'Sent to your wallet',
        act: (step) => vault.withdraw(value, step),
        next: 'account',
      })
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
    show(screen === 'how' ? previous : 'how')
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
      setText($('title'), titles[screen])
      return refresh()
    }
    buy = isBuy
    show(account ? 'trade' : 'start')
  }
}
