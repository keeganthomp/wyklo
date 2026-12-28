# Live trading

How people trade real money from their own wallet, and how an order is signed, sent and followed. It is on at wyklo.com, and off for any server not started with `LIVE_TRADING=true`. Without it the app has no Live option at all.

## What people see

1. Tap **Paper** in the ticket to switch to **Live**. Wyklo remembers the choice.
2. Tap **Connect wallet**. Any wallet that follows the [Wallet Standard](https://github.com/wallet-standard/wallet-standard) works. With one installed it opens right away, and with more Wyklo lists them. On a phone, where wallets are apps, Wyklo opens inside the wallet instead. The next visit connects without asking.
3. Enter dollars and tap **Buy** or **Sell**. The ticket already holds a price for that size, so the wallet opens at once.
4. Approve in the wallet. The button follows the order and ends on what was bought or sold, then the chart marks it at its price.

One button does everything, and always names the next step. [live-ticket.ts](../src/ui/live-ticket.ts) holds its states. Closing the ticket cancels, unless the order is already on its way.

Live takes market and [limit orders](#limit-orders) in USDC on every market. The app shows that money in plain dollars, and says it is USDC when someone taps the icon beside it. With none in the wallet, the button offers **Deposit**, which shows the wallet's own address and watches for the money. Money for market orders stays in the wallet until the trade. Money for a limit order doesn't. Selling all of a wallet's SOL leaves 0.01 behind for network fees.

## Limit orders

**While a limit order is open, its money is not in your wallet, and Wyklo doesn't hold it either.** Live limits use [Jupiter's Trigger API, version 2](https://developers.jup.ag/docs/trigger). Approving one sends its money to an account that Jupiter opens for your wallet. [Privy](https://www.privy.io), a wallet company, manages that account for Jupiter, and it is [custodial](https://developers.jup.ag/docs/trigger/deposit), so they control the money and you don't. Jupiter's servers watch the price, trade when it is reached, and send what was bought or sold to your wallet. Market orders never work this way.

### What to expect

- **Placing one** takes a single approval. The first in each visit also asks the wallet to sign a short message, which proves to Jupiter whose orders these are and can't move money.
- **Canceling** takes one tap and one approval. The order can't fill from the moment Jupiter accepts the tap, and the approval brings the money back.
- **Filling** doesn't need Wyklo to be open. The price you set is what starts the trade, not a promise. Jupiter then trades at the market with a slippage limit it chooses, so you can get a little less than your price, and a quick move can pass it by. An order can fill in parts. [Jupiter's fee](https://docs.jup.ag/user-docs/trade/spot/limit-orders) comes out when it fills.
- **Expiry** comes after 30 days, because Jupiter wants every order to end. It then sends the money back by itself. If that fails, the order stays in the list as **Tap to take back**.
- **Limits on limits.** An order starts at $10, a buy has to be below the market and a sale above it, and the wallet needs 0.01 SOL for costs.

### An order is never out of reach

- Jupiter keeps the list, not this browser. Any device with the same wallet can show it: open **Portfolio → Limit orders**, or [wyklo.com/app?limits](https://wyklo.com/app?limits).
- The browser talks to Jupiter directly. Seeing and canceling orders works when Live is switched off, when a stock is closed in your country and when a wallet can't trade here. Wyklo's server isn't involved.
- The deposit and the order are one request to Jupiter. If the answer gets lost, Wyklo sends the same signed request again, which [can't create a second order](https://developers.jup.ag/docs/api-reference/trigger/create-order), and then follows the deposit on Solana like any other order.
- Canceling has two steps, and stopping between them leaves the order over but its money at Jupiter. The button beside the price then reads **Money to take back** until the second step is done.
- An order missing from Jupiter's answer stays on screen until Jupiter says how it ended.

### What Wyklo can't promise

Canceling and filling need Jupiter and Privy to be up. If either is down, nobody can move the money until they are back, and Wyklo can't do it for you. If one of them were hacked, failed or froze an account, the money in open orders could be delayed or lost. Keep only what you need in open orders.

If Wyklo is down, try [jup.ag/limit](https://jup.ag/limit) with the same wallet. We haven't confirmed that it shows orders placed here. For an order that won't cancel anywhere, ask [Jupiter's support](https://support.jup.ag), with your wallet's address.

### How the code works

[trigger.ts](../src/trading/trigger.ts) is the only file that talks to this API, and [live-limits.ts](../src/ui/live-limits.ts) keeps the list current while someone is looking. Four things to know before changing them:

- The sign-in lives in memory and ends with the page. A stolen one could cancel or move orders, though it can't withdraw or place any. Never save it.
- Before the wallet opens, the deposit has to name this wallet's own account, token and amount. Wyklo relies on Jupiter for the rest of the transaction, and on the wallet to show it.
- The sign-in message and the deposit are fetched while someone types, so the wallet opens on the tap.
- Jupiter allows a limited number of requests per network without an API key: [30 a minute](https://developers.jup.ag/docs/portal/rate-limits) on paper, and about 20 every 10 seconds when we measured it. So watching open orders costs one request every eight seconds, and an order or a cancel waits and tries again when Jupiter is busy. Each visitor uses their own allowance, and Wyklo's server isn't involved, but people behind one shared address share it.

## Every kind of token

Each market trades the same way, whichever Solana token program made its token. Two facts are handled once each, so nothing else has to know:

- **Where a wallet holds it.** The account's address depends on the token's program. [trading.ts](../server/trading/trade.ts) works it out from [assets.ts](../src/market/assets.ts), and still reads every balance in one request.
- **How many shares it is.** A stock token counts as slightly more than one share, and the number changes with dividends and splits. Orders, balances and receipts travel in whole base units. `unitsPer` in [market.ts](../src/market/market.ts) turns them into shares to show, with the count the [server reads](../server/market/shares.ts) from the token itself. Until that count arrives, a stock can't be ordered.

Tokens that charge a fee on transfers aren't listed.

## Where stocks can trade

Issuers don't offer their stock tokens in every country, and none in this list offers them to US persons. [regions.ts](../server/trading/regions.ts) holds each issuer's countries. The server reads the visitor's country from Cloudflare, tells the ticket which markets are closed, and refuses an order for one with a 451. It keeps no record of the country. A stock stays closed when the country is unknown, so a server without Cloudflare in front never trades stocks live.

On a closed market the ticket reads **Paper only**, and in Live it offers **Switch to Paper**. Wyklo never changes the mode by itself. Elsewhere, the order details say that the token tracks the share price and isn't for US persons.

## Prices

The browser asks Jupiter's [`/order`](https://developers.jup.ag/docs/swap/order-and-execute) for the pair and size while someone types. With a wallet connected it sends the public address too, and the answer comes with an unsigned transaction. A tap uses that answer if it is under six seconds old and matches the order exactly, and otherwise asks again. If the new price is clearly worse than both the one on screen and the market, nothing reaches the wallet and the ticket says so. A trade that would lose more than 1% to the market says so on the button first. So does one whose network costs would take more than 2% of it.

The wallet has until the transaction expires to answer, at most 45 seconds. Some prices have a shorter deadline of their own, in `expireAt`. The transaction holds the least that may come back, so a slow approval can't end in a worse trade.

Wyklo asks for version 1 transactions when the wallet can sign them. Jupiter still answers with version 0 on some routes, and every wallet can sign those.

## One signer

Only the person's wallet signs a market order, unless [Wyklo covers the fee](#when-wyklo-pays-the-network-fee). Wyklo leaves out Jupiter's market makers and refuses an order that anyone else pays for, because both need a second signature. That takes longer, and wallets [warn about it](https://docs.phantom.com/developer-powertools/domain-and-transaction-warnings). So a wallet needs a little SOL for the network fee, and Wyklo caps the priority part at 0.0002 SOL.

## When Wyklo pays the network fee

A server started with `COVER_NETWORK_FEES=true` pays the network fee for market orders, so most people don't need SOL to trade. It is off by default in the code. [Kora](../infra/kora/README.md) holds the fee wallet and signs for it.

| Covered                                                                 | Not covered, so the person's wallet pays                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- |
| The network fee on market buys and sells of $1 or more                  | Smaller orders                                                |
| The deposit for a token's account on its first buy, up to a daily limit | First buys past that limit, and trades that open two accounts |
|                                                                         | Placing and canceling [limit orders](#limit-orders)           |
|                                                                         | [Jupiter's fee](#prices), which is part of the price          |

1. While someone types, the browser asks Wyklo's server for the order. The server asks Jupiter with the fee wallet as `payer`, checks what came back and seals it. The ticket then says what the fee is and that it is on us.
2. The person's wallet signs first, because [Phantom warns](https://docs.phantom.com/developer-powertools/domain-and-transaction-warnings) when it isn't the first.
3. The browser sends that to the server. Only a sealed order goes on to Kora, which adds the fee wallet's signature. Nothing has been sent yet.
4. The order carries on like any other, under the fee wallet's signature.

Wyklo only promises what it can pay. The offer needs Kora to answer and at least 0.01 SOL in the fee wallet. When either is missing, or an order isn't covered, the browser asks Jupiter itself and the person's wallet pays as usual. If Kora refuses after the wallet signed, nothing is sent and the next try is an ordinary order.

[sponsor.ts](../server/trading/sponsor.ts) decides what is covered. It has to be worth at least $1, and the fee wallet may only do two things in it: open the token account the trade needs, and get back what wrapping SOL borrowed. A trade that touches the fee wallet in any other way is never offered.

**The first buy of a token is covered too, up to a daily limit.** The first time a wallet holds a token, Solana takes a deposit of about 0.0008 SOL. Whoever closes the account keeps it, so people could open and close accounts for profit until the fee wallet was empty. [`coveredAccounts`](../src/shared/limits.ts) allows about five a day for each wallet, ten for each network and 50 for each server, after a slightly larger first day. The [counts](../server/trading/account-spending.ts) are in memory, so a restart begins them again, and an account counts as soon as Wyklo signs for it. Past the limit, Wyklo still pays when Jupiter's fee on the trade is more than the deposit, because then nobody can gain from it. Otherwise the person's wallet pays, as usual. A trade that opens two accounts at once is never covered.

Limit orders are not covered because Jupiter builds their transactions, and its API has no way to name who pays.

## Never twice

1. The browser locks the wallet across tabs and records the order before sending it: an opaque ID, the time and the public signature, never the signed bytes.
2. The server checks the wallet's signature on the exact message, then claims the order in one atomic write. The intent, Jupiter's request and the message can each be claimed once, so only one copy is ever sent. [Firestore](../server/trading/firestore-claims.ts) and [SQL](../server/trading/claims.ts) keep the same promise. A claim holds hashes, times and the public signature, for seven days.
3. The same wallet, market, side and amount can't be ordered again until the first one ends, or for three minutes if nobody knows how it ended. This can also stop someone who meant to repeat an order that quickly.

Wyklo relies on Jupiter to build the transaction and on the wallet to show what it does.

## Wallets that add their own checks

Some wallets change a transaction before signing it. Phantom adds [Lighthouse](https://github.com/Jac0xb/lighthouse) checks, which stop the trade if more would leave the wallet than it showed, and [may use a newer blockhash](https://docs.phantom.com/recipes/transactions/send-solana-v1-transaction). The browser then sends the server both versions. [guards.ts](../server/trading/guards.ts) accepts the signed one only if:

- every step of the trade is still there, byte for byte and in the same order, with the same accounts
- anything added is a Lighthouse check
- the wallet still pays, and is still the only signer
- the priority fee is at most 0.001 SOL

Anything else is refused before it is sent, and the server logs which rule it broke, without the wallet's address.

Jupiter's `/execute` only takes the exact transaction it made. So the server sends one with a wallet's checks to Solana itself, waits for it to be confirmed, and reads the amounts from Solana's record. A newer blockhash can land later than Jupiter's deadline, so the browser doesn't use that deadline to call such an order failed.

## Who can't trade

Wallets on the US Treasury's sanctions list can't read balances or place orders, which Jupiter's [API license](https://developers.jup.ag/docs/legal/sdk-api-license-agreement) asks for. [sanctions.ts](../server/trading/sanctions.ts) keeps the list on the server and refreshes it daily from a public copy, so nobody else learns which wallets are checked. If the copy can't be reached, the last list stays.

## When an answer goes missing

Every wait goes through [attempt.ts](../src/trading/attempt.ts), which ends in one of four ways. **Canceled**, **silent** and **failed** mean nothing was sent. **Unknown** means it was, and nobody has said how it ended.

After an unknown, the ticket keeps asking the server, also after a reload. The server answers from its claim, or from Solana's finalized record of the signature. An order counts as failed only if Solana finalized an error, or if its transaction can no longer land. If three minutes pass without an answer, the ticket asks the person to look at their wallet's activity. Wyklo never signs or sends a replacement.

## The wallet's portfolio

Portfolio shows the connected wallet's USDC and tradable tokens at recent prices. Cost and open P&L come from orders placed in this browser, and appear only while the amounts match. Transfers and trades made elsewhere hide them. It is not a tax record. Orders placed since the page opened are listed below, each linked to its transaction on Solscan.

## Switch it on

Follow [the Google Cloud guide](../infra/gcp/README.md#real-orders). The server needs its own Jupiter key and refuses to start live without one.

Run `node scripts/bench-routing.ts 24` for an unsigned comparison of Jupiter's routes. It takes `JUPITER_API_KEY` from the environment, and signs and sends nothing.

## Instant trading

[Instant trading](../src/instant) is an unfinished panel for trading without a wallet popup per order. Builds leave it out, along with its section on the homepage, unless you run `npm run build -- --instant`. It runs on practice money, and the cents of an amount pick how it ends: `.01` is declined in the wallet, `.02` fails and `.03` loses the connection after sending. It can also [trade a real vault on devnet](../infra/kora/README.md#try-the-app-on-devnet) with test money.
