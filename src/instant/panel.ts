import { assetName, dollarCents, type Ticker } from '../market/assets.ts'
import { money, number, quantity } from '../shared/format.ts'
import { keys } from '../shared/keys.ts'
import { read, save } from '../shared/storage.ts'
import { reducedMotion } from '../shared/motion.ts'
import { bindDecimal, decimalText, groupDecimal } from '../ui/decimal.ts'
import { close, dialog, modal, notify } from '../ui/dialogs.ts'
import { $, active, setText } from '../ui/dom.ts'
import { icon, svg, vaultShapes } from '../ui/icons.ts'
import { orderKeypad } from '../ui/keypad.ts'
import { attempt, Stopped, type Step } from '../trading/attempt.ts'
import { qrCode } from '../ui/qr.ts'
import { testMoney, type Account, type Approval, type Vault } from './vault.ts'

type Screen = 'start' | 'deposit' | 'add' | 'trade' | 'account' | 'withdraw' | 'how'
type Phase = 'idle' | 'connecting' | 'wallet' | 'sent' | 'done' | 'unknown'

interface Job {
  // The three words of a button's life: "Buying $25", "Bought $25". The wallet step names itself.
  doing: string
  done: string
  // What happened exactly, when only the result can say.
  tell?(now: Account): string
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
// Wyklo pays the network fee, so a trade has to be worth it.
const smallestTrade = 1

const markup = `
  <div class="stage"></div>
  <div class="sides" role="group" aria-label="Order side"><button>Buy</button><button>Sell</button></div>
  <label class="sum"><input aria-label="Amount USDC" autocomplete="off" placeholder="0"><small>USDC</small></label>
  <button class="max">Max</button>
  <p class="note" role="status"></p>
  <div class="keys" role="group" aria-label="Amount keypad"></div>
  <button class="primary act"><span></span></button>
  <button class="aside"></button>`

// Where money goes, drawn as a line between two or three places.
function path(...places: [shape: keyof typeof vaultShapes, label: string, holds?: string][]) {
  const spots = places.map(
    ([shape, label, holds]) =>
      `<span class="${shape}">${svg('', vaultShapes[shape])}${label}${holds ? `<b>${holds}</b>` : ''}</span>`,
  )
  return `<div class="path">${spots.join('<i></i>')}</div>`
}

const wholeCents = (value: number) => Math.floor(value * 100 + 1e-6) / 100
function usdc(value: number) {
  const amount = wholeCents(value)
  return number(amount, amount % 1 ? 2 : 0) + ' USDC'
}

// Three digits are plenty. A cost is rounded up so that it is always enough, and a refund down.
function sol(billionths: number, round = Math.ceil) {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(billionths)) - 2)
  return quantity('SOL', (round(billionths / unit) * unit) / 1e9)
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
  const pad = find('.keys')
  const mode = document.createElement('button')
  mode.className = 'mode'
  mode.setAttribute('aria-label', 'Live trading. Switch to Paper')
  pad.innerHTML = $('keypad').innerHTML
  const selectField = orderKeypad(root, pad, input)

  let account: Account | undefined
  let screen: Screen = 'start'
  let previous: Screen = 'start'
  let buy = true
  let phase: Phase = 'idle'
  let job: Job | undefined
  let cancel: AbortController | undefined
  let problem = ''
  // Max was pressed on a sale. Its price keeps moving, so the amount follows it.
  let sellingAll = false
  let settle: ReturnType<typeof setTimeout>
  let watching: ReturnType<typeof setTimeout>
  let checks = 0
  let returning = false

  const busy = () => phase === 'connecting' || phase === 'wallet' || phase === 'sent'
  const shown = () => root.isConnected && dialog.open && !dialog.inert
  const on = () => !!account && account.until > Date.now()
  const worth = (symbol: Ticker) => (account?.held[symbol] ?? 0) * (market.price(symbol) ?? 0)

  // Less than a cent can't be spent or withdrawn.
  const hasCash = () => account!.cash >= 0.01
  const funded = () => !!account && (hasCash() || Object.values(account.held).some(Boolean))
  // Nothing left that could be sold or withdrawn.
  const emptied = () =>
    !hasCash() &&
    keys(account!.held).every((symbol) => market.price(symbol) && worth(symbol) < smallestTrade)
  const home = () => (!account ? 'start' : on() && !funded() ? 'deposit' : 'trade')
  // Nothing can be traded until instant trading is on.
  const blocked = () => screen === 'trade' && !on()
  const outOfCash = () => screen === 'trade' && buy && !limit()

  // What the wallet would approve next on this screen, and any SOL it lacks for that.
  function approval(): Approval | undefined {
    if (screen === 'trade' || screen === 'account') return on() ? undefined : 'turnOn'
    if (screen === 'deposit') return limit() ? undefined : 'fund'
    return screen === 'add' || screen === 'withdraw' ? screen : undefined
  }
  function cost() {
    const next = approval()
    return account && next ? account.costs[next] : 0
  }
  const short = (price = cost()) => (price ? Math.max(0, price - account!.sol) : 0)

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
    if (sellingAll) return limit()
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
    // Hidden without giving up its space, so the button above never moves.
    aside.inert = phase === 'sent' || phase === 'done' || phase === 'unknown'
    setText(
      aside,
      screen === 'how'
        ? 'Done'
        : screen === 'add'
          ? 'Back'
          : blocked() || screen === 'deposit'
            ? 'Use another wallet'
            : 'How it works',
    )

    if (phase === 'connecting') {
      setText(aside, 'Cancel')
      return returning ? say('Opening your account', '') : say('Connecting', 'Check your wallet')
    }
    if (phase === 'wallet') {
      setText(aside, 'Cancel')
      return say('Approve in your wallet', '')
    }
    if (phase === 'sent') {
      return say(job!.doing, '')
    }
    if (phase === 'done') {
      return say(job!.done, '')
    }
    if (phase === 'unknown') {
      return say('Check again', problem, { tone: 'issue' })
    }

    const tone = problem && !problem.startsWith('Canceled') ? 'issue' : ''
    if (screen === 'how') return say('', '')
    if (screen === 'start')
      return say(vault.wallets().length ? 'Connect wallet' : 'Check again', problem || noWallet(), {
        tone,
      })
    const missing = short() ? addSol(short()) : ''
    const price = cost() ? 'Costs ' + sol(cost()) : ''
    const ready = { enabled: !missing, tone: missing ? 'issue' : tone }
    if (screen === 'account') return say('', problem || missing || price, ready)
    if (blocked())
      return say('Turn on instant trading', problem || missing || 'Lasts 7 days · ' + price, ready)
    if (screen === 'deposit')
      return say(
        most ? 'Deposit from wallet' : 'Get ' + usdc(testMoney),
        problem || missing || (most ? usdc(most) + ' in wallet' : price),
        ready,
      )
    if (outOfCash()) return say('Deposit USDC', problem || 'No USDC left to spend', { tone })
    const over = value > most
    const small = screen === 'trade' && value > 0 && value < smallestTrade
    const enabled = value > 0 && !over && !small && !missing
    const available = usdc(most) + (screen === 'trade' && !buy ? ' of ' + symbol : '')
    const wrong = missing || (over ? 'Only ' + available : small ? usdc(smallestTrade) + ' minimum' : '')
    const hint = problem || wrong || available + ' available' + (cost() ? ` · ${sol(cost())} fee` : '')
    const label =
      screen === 'trade'
        ? (buy ? 'Buy ' : 'Sell ') + symbol
        : (screen === 'add' ? 'Deposit ' : 'Withdraw ') + (value ? usdc(value) : 'USDC')
    say(label, hint, { enabled, tone: wrong ? 'issue' : tone })
  }
  const addSol = (billionths: number) => 'Add ' + sol(billionths) + ' to your wallet'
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

  function heading() {
    const title = titles[screen] || assetName(market.symbol())
    setText($('title'), title + (vault.label ? ' · ' + vault.label : ''))
  }
  // Start with an amount the wallet can cover. Typing replaces it.
  function suggest() {
    sellingAll = false
    input.value = screen === 'add' && limit() ? groupDecimal(String(Math.min(100, limit()))) : ''
    selectField(input, true)
  }
  // Another computer can trade, withdraw or take over, and anyone can send money to the address. So look again
  // on every screen, and keep looking while the address is showing.
  async function look() {
    clearTimeout(watching)
    const before = account
    if (!before || !shown()) return
    if (phase === 'idle' && !document.hidden) {
      const now = await vault.read().catch(() => before)
      if (phase === 'idle' && account === before) {
        if (screen === 'deposit' && now.cash > before.cash) {
          job = {
            doing: '',
            done: usdc(now.cash - before.cash) + ' arrived',
            act: vault.read,
            next: 'trade',
          }
          return finish(now)
        }
        account = now
        // The address never changes, and the rest is only drawn again for something new.
        if (screen !== 'deposit' && JSON.stringify(now) !== JSON.stringify(before)) fill()
        refresh()
      }
    }
    clearTimeout(watching)
    if (screen === 'deposit' || short()) watching = setTimeout(look, 3000)
  }

  function show(next: Screen) {
    if (next !== screen) previous = screen
    screen = next
    problem = ''
    root.dataset.screen = next
    heading()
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
    if (screen === 'trade' && limit()) vault.prepare?.(market.symbol())
    void look()
  }
  function fill() {
    stage.replaceChildren()
    root.toggleAttribute('data-blocked', blocked())
    if (screen === 'start')
      stage.innerHTML = '<h3>Trade with a tap.</h3><p>No popups when you buy or sell.</p>'
    if (screen === 'deposit') depositStage()
    if (screen === 'add' || screen === 'withdraw') moveStage()
    if (blocked())
      stage.innerHTML = funded()
        ? '<h3>Instant trading is off.</h3><p>Your money is still here.</p>'
        : '<h3>One approval to start.</h3><p>Only you can withdraw.</p>'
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
      `<p>Only send ${vault.label ? vault.label.toLowerCase() + ' USDC' : 'USDC on Solana'}</p>`
    stage.firstElementChild!.after(copy)
  }
  // Where the money comes from, where it goes and what is in each.
  function moveStage() {
    const wallet = ['wallet', 'Your wallet', usdc(account!.wallet)] as const
    const cash = ['lock', 'Your vault', usdc(account!.cash)] as const
    stage.innerHTML = screen === 'add' ? path([...wallet], [...cash]) : path([...cash], [...wallet])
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
        : short() ||
          run({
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
      button('Use another wallet', 'lineitem', leave),
      ...(account.refund > 0 ? [closeRow(sol(account.refund, Math.floor))] : []),
    )
  }
  // Opening the vault paid for its space on Solana. Closing it gives that back.
  function closeRow(refund: string) {
    const row = button('Close vault', 'lineitem', () => {
      const lacking = short(account!.costs.close)
      problem = !emptied() ? 'Sell and withdraw everything first.' : lacking ? addSol(lacking) : ''
      if (problem) return refresh()
      void run({
        doing: 'Closing',
        done: refund + ' returned',
        act: vault.close,
        next: 'trade',
      })
    })
    row.setAttribute('aria-disabled', String(!emptied()))
    row.insertAdjacentHTML('beforeend', `<small>Get ${refund} back</small>`)
    return row
  }
  function howStage() {
    stage.innerHTML =
      path(['wallet', 'Your wallet'], ['lock', 'Your vault'], ['candles', 'The market']) +
      `<p><strong>Only you can withdraw.</strong>Not Wyklo, not this browser.</p>
      <p><strong>Taps can only trade.</strong>What you buy stays in your vault.</p>
      <p><strong>Bad swaps are refused.</strong>Every price is checked. Markets can still fall.</p>`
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
    job!.done = job!.tell?.(result) ?? job!.done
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
    // It may have failed because something changed elsewhere.
    if (reason === 'failed') void look()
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

  // Someone who connected before goes straight to their account.
  function resume() {
    const wallet = read('instantWallet', '')
    if (account || !vault.wallets().includes(wallet)) return
    const started = connect(wallet, true)
    const patience = setTimeout(() => cancel?.abort(), 8000)
    void started.finally(() => clearTimeout(patience))
  }
  function leave() {
    save('instantWallet', '')
    account = undefined
    show('start')
  }
  async function connect(wallet: string, silent = false) {
    returning = silent
    phase = 'connecting'
    problem = ''
    cancel = new AbortController()
    refresh()
    try {
      account = await attempt(
        () => vault.connect(wallet, silent),
        () => {},
        cancel.signal,
      )
      save('instantWallet', wallet)
      phase = 'idle'
      show(home())
    } catch (e) {
      phase = 'idle'
      problem = silent
        ? ''
        : (e as Stopped).reason === 'canceled'
          ? 'Canceled. Connect when you’re ready.'
          : (e as Stopped).message || 'Your wallet didn’t connect. Try again.'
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
    if (phase !== 'idle' || short()) return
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
    // What is held may be worth less than when it was typed, so say so.
    if (!value || value > limit() || (screen === 'trade' && value < smallestTrade)) return refresh()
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
    const text = usdc(value)
    // Within 1% of everything means everything, so no dust is left behind.
    const all = !buy && value > limit() * 0.99
    const { cash } = account!
    const order = { symbol: market.symbol(), buy, dollars: value, all }
    return run(
      {
        doing: (buy ? 'Buying ' : 'Selling ') + text,
        done: (buy ? 'Bought ' : 'Sold ') + text + ' of ' + order.symbol,
        // A sale brings in what the market paid, which can differ a little from the chart.
        ...(!buy && { tell: (now) => `Sold ${order.symbol} for ${usdc(now.cash - cash)}` }),
        act: (step) => vault.trade(order, step),
        next: 'trade',
      },
      false,
    )
  }
  act.onclick = submit
  find('.max').onclick = () => {
    if (phase !== 'idle') return
    input.value = groupDecimal(String(limit()))
    sellingAll = screen === 'trade' && !buy
    selectField(input, true)
    problem = ''
    refresh()
  }
  aside.onclick = () => {
    if (phase === 'wallet' || phase === 'connecting') return cancel?.abort()
    if (blocked() || screen === 'deposit') return leave()
    show(screen === 'how' ? previous : screen === 'add' ? 'deposit' : 'how')
  }
  bindDecimal(input, () => {
    if (busy() || phase === 'unknown') return
    sellingAll = false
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
    resume()
  }
}
