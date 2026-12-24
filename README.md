# Wyklo

**[wyklo.com](https://wyklo.com)** · [Open the app](https://wyklo.com/app)

Wyklo is a chart-first Solana trading workspace in beta. Start in **Paper** to explore charts, practice orders and share drawings. **Live** submits real mainnet transactions through your wallet. The client uses native ES modules, Canvas 2D and DOM controls. Wallet Standard and the Solana transaction decoder load on demand. Market previews call Jupiter directly. The Worker verifies signed submissions and claims each intent before forwarding it to Jupiter. No centralized exchange account or server-side signing key is used.

## Develop

Use Node 24 and a full Git checkout.

```sh
npm ci --ignore-scripts
npm run check
npm run dev
```

The local preview serves the built Worker at [127.0.0.1:4173](http://127.0.0.1:4173) with an in-memory database. Rebuild and restart after edits. It uses synthetic prices unless you set `HELIUS_API_KEY` and `BIRDEYE_API_KEY`. It defaults to Paper with the live endpoint blocked. Explicitly enabling `LIVE_TRADING=true` targets mainnet. Use inert fixtures for tests. To try [chart rooms](#chart-rooms) locally, start `gcloud emulators firestore start --host-port=127.0.0.1:8765` and set `FIRESTORE_EMULATOR_HOST=127.0.0.1:8765` for `npm run dev`. The Worker target needs the `DB` binding and the migration in `drizzle`. See [SECURITY.md](SECURITY.md) for configuration and release checks.

To try the unfinished [instant trading](src/instant) panel, run `npm run build -- --instant && npm run dev`, then choose Buy and **Live**. It runs on practice money. The cents of an amount pick how it ends: `.01` is declined in the wallet, `.02` fails and `.03` loses the connection after sending. It can also [trade a real vault on devnet](infra/kora/README.md#try-the-app-on-devnet) with test money. Builds without the flag leave the panel out.

For Google Cloud, see the [Cloud Run deployment guide](infra/gcp/README.md). Run `npm run build:cloud` to produce the Node service. It shares the client and request handlers with the Worker. The low-cost Paper deployment uses Firestore for chart rooms and disables real orders. The separate PostgreSQL deployment uses private Cloud SQL with IAM authentication for the order ledger, and has no chart rooms.

The default build needs no provider credentials, hosting account or data downloads. The Node server supplies [market data](#market-data). The Worker target has no price stream or history of its own. The tests use synthetic candles and inert orders. For a source archive without Git history, use `npm test` and `npm run build` instead of the full history check.

## License

[MIT](LICENSE) covers Wyklo's original code. See the [Inter font license](public/inter-license.txt) and [bundled package notices](public/third-party.txt). Builds serve these at `/license.txt`, `/inter-license.txt` and `/third-party.txt`. External services and market data have their own terms. Review the terms for [Jupiter](https://developers.jup.ag/docs/legal/sdk-api-license-agreement), Helius and Birdeye before using or distributing data.

## Font

`public/inter.woff2` is the full Latin font. `public/inter-core.woff2` holds only the characters and weights the interface uses, so pages can show sooner. Rebuild it with [fontTools](https://github.com/fonttools/fonttools) after adding a symbol to the interface, and update the matching ranges in [base.css](src/shared/base.css).

```sh
fonttools varLib.instancer public/inter.woff2 wght=400:540 -o /tmp/inter.ttf
pyftsubset /tmp/inter.ttf --flavor=woff2 --output-file=public/inter-core.woff2 \
  --unicodes="U+20-7E,U+A0,U+B7,U+D7,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2026,U+2190-2193,U+2212,U+2248,U+2264,U+2265,U+2318" \
  --layout-features=kern,mark,mkmk,calt,ccmp,tnum,pnum,locl
```

## Language choices

| Where                                         | Choice                  | Why                                                                                                                                                                                                                  |
| --------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser and Worker                            | Strict TypeScript       | Symbols, candle tuples, drawing points and order states cross module boundaries. Shared types catch mismatches before deployment. Inputs from wallets, providers, storage and room guests still need runtime checks. |
| Shipped client and Worker                     | JavaScript ES modules   | esbuild strips the types, splits modules and hashes assets. Wallets, quotes, alerts and rooms load on demand. The browser runs standard JavaScript with no TypeScript runtime.                                       |
| Interface                                     | HTML, CSS and Canvas 2D | Native dialogs handle focus. CSS handles responsive layouts and transitions. Separate canvas layers let the crosshair move without redrawing candles. Static icons are rendered during the build.                    |
| Storage                                       | Firestore and SQL       | Chart rooms live in Firestore, which expires them after a day. The order ledger is SQL, where unique constraints stop a signed order from being sent twice. D1 and PostgreSQL share its statements.                  |
| Server, build and scripts                     | TypeScript on Node 24   | Node runs the erasable TypeScript sources directly. The market server shares the app's symbols, intervals and candle validation.                                                                                     |
| Tests, preview, benchmark and credential scan | JavaScript on Node 24   | Tests can feed deliberately invalid values to the real TypeScript modules. The small scripts use Node APIs directly, including dynamic imports of older JavaScript checkouts for comparisons.                        |

## Where to make changes

[AGENTS.md](AGENTS.md) has the short version for contributors and coding agents.

- [Homepage](src/home) introduces Wyklo at `/`. One seeded [line drawing](src/home/strands.ts) resolves noise into a single line, settles on scroll and also appears on the social card. A second [figure](src/home/figure.ts) changes shape between the three feature descriptions. A short section explains the trading vault, which is not live yet, in one picture. The page requests no market data. Reduced motion and Data Saver show a still. Existing room links forward their invite fragment.
- [Discovery](scripts/discovery.ts) writes the guides, page titles, structured data, sitemap and `/llms.txt` during the build. The [terms, privacy and risk pages](scripts/legal.ts) describe wyklo.com and name who runs it, so rewrite them before hosting your own copy. Keep them true when a change affects what is stored, shared or traded. Discovery also writes a page for each market, and the server [adds current figures](server/market/page.ts) from the daily candles it already caches. Market, indicator and tool lists come from the app's own code. [Cards](scripts/cards.ts) draws the link previews.
- [App](src/app.ts) wires the chart, current market, shortcuts and settings. [UI](src/ui) owns the order ticket, watchlist, dialogs, alerts and sharing.
- [Market](src/market) owns price history, intervals and asset metadata. [Chart](src/chart) owns canvas painting, indicators, drawing controls and fill markers.
- [Trading](src/trading) separates the paper ledger, exact-unit conversions, quote preparation, wallet signing and order recovery. [Instant](src/instant) is the panel for trading without a wallet popup per order. [vault.ts](src/instant/vault.ts) is all it needs from a vault, and [attempt.ts](src/instant/attempt.ts) makes sure every wait ends. [Rooms](src/rooms) owns synchronization, cursors and opt-in trade sharing.
- [Worker](worker) serves the bundle, handles trading requests and passes room requests on. [Shared](src/shared) holds formatting and local storage helpers. [base.css](src/shared/base.css) defines the colors and motion for every page, and [palette.ts](src/shared/palette.ts) gives canvas code the same colors. Text sizes, corners and panel motion for the app sit at the top of [style.css](src/style.css). Use those tokens instead of new values.
- [Server](server) runs the Worker on Node HTTP, keeps chart rooms in Firestore and connects PostgreSQL. [Infrastructure](infra/gcp) covers keyless Paper releases and the separate Cloud SQL Terraform stack.
- [Trading vault](programs/vault) is a Solana program in Lean for trading without a popup per order, and [Kora](infra/kora) pays its network fees. Both are prototypes for local and devnet use. The public app does not use them.

## Market data

Charts have one engine with two parts, both in [server/market](server/market). Jupiter is only used to quote and execute swaps.

| Part               | Source                                        | How it reaches the browser                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live prices        | Solana pool accounts, streamed through Helius | [One connection](server/market/prices.ts) per server opens with the first viewer, closes after the last and feeds everyone through `/api/prices`, a server-sent event stream.                                                                                                                                                                                                                                                                                                                                   |
| Candles and volume | Birdeye, across every pool for the token      | [One copy](server/market/history.ts) of each chart is shared through `/api/candles/SYMBOL/INTERVAL`. Refreshes read only the newest candles, within a daily budget. As it runs down they come less often, and live prices keep the candles current until exact volume arrives. An outage or a spent budget keeps the last good copy. Older candles come in fixed [pages](src/market/timeline.ts) of 960 through `/api/candles/SYMBOL/INTERVAL/PAGE`, shared by everyone and limited to a quarter of the budget. |

To switch a source, implement `LiveSource` or `HistorySource` from [source.ts](server/market/source.ts) and name it in [index.ts](server/market/index.ts). Nothing else changes.

To add markets, run `npm run market -- NVDA TSLA`. It picks the most traded verified token for each ticker, finds the pool that a $1,000 order moves least, compares it with Jupiter's price and adds the entry to [assets.ts](src/market/assets.ts). It skips tokens that few people trade, that charge a fee on transfers, or whose pool is thin or off the market price. Put a token's address after its ticker to choose it yourself. Mark a market `retired` to stop offering it without breaking anyone's paper holdings. The chart, watchlist, search, alerts, rooms, paper trading and swaps all read from that one list. Then run `npm run check`.

Prices are in USDC, which counts as one dollar, matching how swaps settle. A price expires 15 seconds after the server last vouched for it. The chart follows one deep pool, while Jupiter can route an order through many, so a fill can differ slightly. The ticket always shows Jupiter's own quote.

## Quality checks

`npm run check` runs the following checks in order. GitHub Actions runs the same command on pull requests and pushes to `main`. CI also runs the PostgreSQL integration tests, production dependency audit, Docker build and Terraform validation with mock plans. Run `npm run format` to apply formatting locally.

| Command                          | Checks                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run typecheck`              | Strict TypeScript for browser, Worker and Node tooling. Missing returns, unused locals and unused parameters fail the check.                                                   |
| `npm run lint`                   | Oxlint with warnings treated as errors, including shadowed variables, duplicate imports, circular dependencies, explicit `any` and type suppression comments.                  |
| `npm run unused`                 | Knip follows production, tool and test entry points to find unused files, exports, class members, types and dependencies. Review dynamic imports before deleting flagged code. |
| `npm run format:check`           | Prettier verifies source, tests, configuration and docs.                                                                                                                       |
| `npm test`                       | Offline tests run against the source with simulated provider responses, temporary signing keys and SQLite. Room tests run when the Firestore emulator is up, as it is in CI.   |
| `npm run build`                  | esbuild produces the Worker and reports gzipped startup size. `npm run build:cloud` builds the Node version.                                                                   |
| `node scripts/check-secrets.mjs` | Checks the working tree, Git history and both builds for common credential patterns. Manual review is still required before a public release.                                  |

## Data and execution

- Inactive tabs close their price stream and stop refreshing. The market data indicator identifies cached prices. Network conditions, provider limits and token liquidity affect freshness.
- BTC, ETH, ZEC and HYPE display wrapped tokens on Solana. They can differ from native-chain prices and carry custody and bridge risks. Stocks are tokens that track a share. They trade around the clock, and their issuers can pause or freeze them. The server [reads how many shares](server/market/shares.ts) each token counts as, which changes with every dividend and split, and shows the price of one share. Confirm the asset and amount in the live review.
- Paper trading is the default on every page load. The browser keeps simulated holdings, outstanding limits, drawings, alerts and preferences. Market orders simulate the estimated fill when available. While pricing or offline they use the displayed market price, which may be a saved price. Paper trading does not simulate additional slippage, network costs or partial fills.
- Enter a dollar amount to see the estimated asset quantity. The ticket groups thousands as you type and accepts pasted USD values such as `$1,234.50`. A Paper limit keeps its target when you switch to Market and back within the same ticket. Tap the available balance to use all unreserved funds.
- Paper limits appear in mint green for buys and pink for sells. Tap a chart marker to edit or drag it to preview a price. Confirm with **Update limit**. The reserved dollars for a buy or units for a sale stay the same. Tap a group to see individual orders. Only an active tab checks limits against fresh prices.
- Tap your Paper position to open Sell. The chart shows your weighted average entry and, with a fresh price, unrealized P&L. If older fills cannot establish the cost, it shows only the quantity. Position and limit markers stay private and out of chart images.
- Choose Buy or Sell, then tap Live to use real funds. Switching clears drafts and leaves paper holdings and pending orders intact. Portfolio opens in the selected mode. The portfolio switch changes the view without changing the ticket mode. Enter dollar amounts on both sides. Paper sales use the current price or the chosen limit. Percentage sales reserve the exact fraction of available units.
- Live market orders settle in USDC on Solana. Wyklo converts dollar amounts to exact input units using a recent USDC or asset price, rounding down. Selling $100 means selling approximately $100 worth of the asset. Proceeds can differ after fees, price movement and rounding.
- In either mode, typing pauses for 160 ms before the browser requests a Jupiter quote for the pair and input size. Only Live with a connected wallet sends its public address to prepare an unsigned order. Review can use that preview once before the next scheduled refresh (under six seconds). The wallet, side, asset, dollar amount, pair and exact input must match. The provider quote and both dollar references must have more than three seconds left. A stale preview needs a fresh `/swap/v2/order` response. An expired dollar reference stops review. No signature is requested until approval. Check settlement details and fees before approving. A connected Solana Wallet Standard wallet with transaction signing support is required. No recovery phrase or private key belongs in Wyklo.
- Jupiter supplies the transaction. Wyklo checks quote fields, expiry, the requested signer and that the wallet returned the same message. It relies on Jupiter for instruction construction and the wallet for transaction review. Submission uses `/swap/v2/execute` once. Check wallet activity if confirmation is uncertain. No automatic resubmission.

## Size-aware pricing

- Enter a market order in dollars to see the estimated fill per unit and the value of the output. The chart guide is local to the ticket. It never appears in room messages or exported charts. Quote updates move a separate element, leaving the candle canvas alone.
- The comparison values both legs at the same reference prices. The quoted output already reflects trading fees. For sales, estimated proceeds and the quoted minimum use the same input size and dollar reference before network costs. A dash means the provider supplied no valid minimum. Wyklo shows net proceeds separately when it knows the wallet costs and includes those costs once in the comparison. The difference can include market movement and rounding. The final review may use a newer quote.
- Edits cancel prior previews. Quotes expire at the earliest of the provider deadline, eight seconds from request, or fifteen seconds from the underlying dollar prices. Automatic previews use up to twelve requests per rolling minute per tab. An explicit review can request a fresh price independently.
- On Sell, tap the bell beside estimated proceeds to watch that exact quantity. Alerts use anonymous quotes before network costs. An active tab checks one distinct sale size every twenty seconds in rotation, subject to fresh data and request limits. Brief crossings can be missed. Alerts never place orders. Manage them alongside price alerts.

## Alerts

Open the bell to manage active price and proceeds alerts. Each alert fires once. **History** keeps the latest 100 hits in this browser with the observed price or estimated proceeds and check time. **Rearm** waits for a fresh reading on the other side of the target, then watches for the next crossing. Tabs share one list using IndexedDB. A visible tab and fresh prices or quotes are required for local checks.

The optional [background alert pilot](docs/alert-monitor.md) adds closed-tab Web Push on a configured Firestore Paper deployment. Turning it on shares current and future targets, exact sale quantities and a browser push subscription with Wyklo. It requires no account or wallet. Checks can be several minutes apart. Reopen the app to renew monitoring before the displayed expiration. To disconnect, turn it off and wait for confirmation before clearing site data. Clearing browser data loses the local history and the credential for managing that device.

## Execution safeguards

1. The browser locks the wallet across tabs and stores a pending record before dispatch. It includes an opaque intent ID, request ID, time, operation and public signature when available. A canceled wallet request can safely return to review.
2. The Worker verifies the wallet signature on the exact message. One conditional database insert protects the intent, provider request and message with separate unique constraints. Only the winner dispatches. The Worker stores hashes, timestamps and the successful transaction's public signature. Successful traffic periodically removes entries over seven days old.
3. An additional fingerprint covers wallet, action, symbol, side, cents, target and cancellation ID. Matching requests are blocked for three seconds after completion, while an overlapping review is stale, or for up to three minutes if no response arrived. This heuristic can block intentional repeat orders. It cannot recognize every independently re-entered order. An exactly-once fill is not guaranteed.
4. The Worker continues processing a submitted request on disconnect within host lifetime limits. While the recovery dialog is open it checks the original receipt and finalized Solana signature with backoff. Reopen Live → Check previous order after a reload. If the result remains unknown, verify it independently in your wallet. Explicit acknowledgment is available after three minutes and only closes the previous ticket. Wyklo never automatically signs a replacement.

## Live controls

- **Quick trade** is opt-in under Live → Market. Enter a whole-dollar budget from $1 to $10,000 for ten minutes in this tab. Each eligible tap skips the Wyklo review and calls the connected wallet. The wallet controls its own confirmation prompt. This is a local interaction limit on requested order value, excluding network costs. Changing wallet or switching to paper clears it. Unknown submissions consume budget. The standard review handles amounts outside the cap, stale quotes and prices outside quick trade tolerances.
- **Price trigger** uses [Jupiter Trigger V2](https://developers.jup.ag/docs/trigger). Buy below or sell above a USD threshold with a $10 minimum, seven-day expiry and 0.5% configured slippage. Approval moves the specified input into a custodial vault managed by Privy. Jupiter monitors the order after the browser closes. Execution price and completion are not guaranteed. Live portfolio lists the first 100 active orders filtered to supported single triggers and provides a signed cancellation flow. A deposit confirmation is never counted as a market fill.
- **Live portfolio** reads native SOL and supported SPL holdings from Solana. USD values use recent marks. A local weighted-average ledger covers market trades with confirmed receipts in this browser. Open P&L and cost appear only when tracked quantities match. Transfers, outside activity, trigger fills, missing receipts and network fees can leave this estimate incomplete. It is not a tax record.
- **Execution stats** keeps the last 100 samples per metric in tab memory. Market orders show p50 and p95. Quote covers the original request through validation. Review wait includes waiting for a prepared quote. Signing includes wallet interaction. Submission measures server checks and the durable claim. Confirmation covers Jupiter’s combined broadcast and confirmation call. Signed to receipt measures the full client round trip including transport. Stage timings only cover completed stages, and lost responses do not contribute successful receipt times. Slippage compares receipt value at review prices to the quote. Unconfirmed includes submission outcomes still unknown at response time. Reconciliation failures are measured separately. Wyklo does not upload these measurements.

Run `node scripts/bench-routing.ts 24` from Node for an unsigned USDC to SOL comparison. Optionally inject `JUPITER_API_KEY` through the server environment. Keep server keys out of source, browser assets and command arguments. The Worker uses its runtime secret for execution and triggers. Browser previews remain direct and keyless.

Each round rotates request order across standard and [Fast Mode](https://developers.jup.ag/docs/swap/advanced/reduce-latency) builds with an ephemeral public address and a separate indicative order without a taker. Sizes cycle through 10, 100 and 1,000 USDC in six-round blocks. Results report round-trip p50 and p95, error counts and any upstream timing header. Sequential output differences include market movement. No transaction is signed or sent. Build times exclude client assembly and landing.

## Chart rooms

Choose **Share → Copy chart link** to share a market and interval. Tap a candle first to include its UTC time and the pinned price. Wyklo reads back up to 4,800 candles to find it. If the candle is further back, Wyklo opens the market and explains why the pin is missing. Chart links contain no room credentials, drawings, trades or order instructions.

For a live session, choose **Share → Start room**. The room opens at once with its link copied, ready to send. Guests can add a name before they join. If clipboard access fails, select the link shown in the room. Anyone with the invitation can join and chat. The host controls the market, interval and each guest’s drawing access, and can remove anyone. Personal annotations, watchlists, balances and order sizes stay outside the room.

Guests can choose **Follow host** to match the host’s visible time range. Pan or zoom to explore independently. Tap a candle and choose **Add price to chat** to include a level in your message. Tap a shared level in chat to find its candle. On the same market and interval, **Draft** opens a private Paper buy limit at that price with the amount blank. It never submits an order.

Tap the participant count to see people, permissions and room controls. On phones, drag the grip to switch between a preview, conversation and full chat. Hiding the panel keeps the session active. Removing someone deletes their messages and drawings and turns off **Let new people join**, because the link would let them straight back in. People already in the room can still reload.

**Save chart image** requests a local PNG download inside or outside a room. Tap **Open** on the thumbnail to preview the same file and share it on supported devices. The browser controls the download destination. If drawings are visible, choose **Chart only** or **Include visible drawings**. It omits the order ticket, previews, trade markers, chat and cursors. Copying a chart link or saving a solo image creates no room or peer connections.

Chart settings → Show my trades displays personal paper history or live fills confirmed in this tab for the connected wallet. The overlay is off by default and excluded from exported chart images. **Share my trades** is a separate control within the room. Paper and live sharing both start off on every join. Each person can share up to 16 recent new markers from the chart while enabled and hide other participants individually. The server accepts only minute, symbol, side and mode for each marker and attributes them to the sender. These are self-reported, not verified receipts. Anyone with the link can see them while shared. Disabling removes them on the next successful sync. It cannot recall copies already seen.

In a room, drag your own drawing handles while you have drawing access. The server checks the author and stroke revision. If a second tab changed the same line first, the later edit cannot overwrite it. Failed chat messages stay in their own bubbles while the room is open. Retry keeps the original message ID and leaves the composer alone. If a message may have left the 80-message history, Wyklo disables retry to avoid a duplicate. Unsent text is held in memory and disappears when you leave or reload.

The unlisted link expires after 24 hours. Keep the host tab open. Reloading that tab restores access via session storage. A link alone gives no host privileges. End room deletes chat and drawings. [limits.ts](src/shared/limits.ts) sets how many people, messages and drawings a room holds.

The room module loads on demand. WebRTC data channels carry cursor previews, typing hints and change notifications through the host. A typing hint says only who is writing, never what, and needs a data channel. Channels only ever run through [Cloudflare’s relay](https://developers.cloudflare.com/realtime/turn/), so nobody in a room learns anyone else’s network address. The server also strips every other address from connection details. When the relay is unavailable, the server carries motion itself, more slowly. Local rooms have no relay. The server validates access and serializes committed edits with revision checks. A separate canvas interpolates remote motion without repainting candles.

### Room capacity and abuse controls

- [limits.ts](src/shared/limits.ts) holds every limit on rooms and traffic. Change a number there and the server, the app and the help pages follow.
- A room reserves one seat for the host. New joins reclaim the seats of guests who have gone quiet. Anyone with a link can take a free seat until the host closes the room to new people.
- Each participant has separate allowances for messages, edits and controls. Changing tabs or reconnecting with the same active session does not reset these limits.
- Guests need the signed invite, and each seat then proves itself with its own token. A server starts rooms only when `EDGE_KEY` shows requests came through Cloudflare, which supplies the address. Limits per network depend on it. The server keeps addresses in memory and never stores or logs them.
- Each server has a daily spending limit for rooms, and each network a small share of it. When the day’s money runs low, new rooms and joins wait first. Allowances refill steadily and reset when a server restarts.
- [relay.ts](server/relay.ts) gives each current participant a short-lived pass to the relay. Cloudflare has no spending cap, so the server checks usage every minute. Near the free allowance it stops giving passes and revokes the ones it gave.
- Names cannot copy the host’s or another guest’s, and hidden characters are dropped.
- Per-process throttles protect parsing and storage, and Firestore enforces the same limits across replicas. HTTP 429 responses include a retry delay. The client does not replay a rejected edit. In large rooms, the host batches ordinary cursor motion for up to 8 ms. Drawing samples bypass that delay. Direct previews expire and never grant editing rights.
- Monitor rejected requests, database latency and capacity. Rate limits reduce abuse but cannot distinguish a coordinated botnet from real guests.

## Calculation conventions

- Wyklo uses the observed candles. Missing intervals stay empty. The chart spaces observations evenly and interpolates timestamps across gaps for drawings and shared cursors. A trade marker requires a matching candle. Wicks include the reported open and close. Duplicate, unordered and invalid histories are rejected.
- The daily summary covers available 15-minute bars in the trailing 24-hour window ending at the latest candle boundary. It has 15-minute granularity. The 24-hour change compares the live price with the first of those bars. The server works out that starting price for every market from one 15-minute history read, repeated every 12 hours, and sends it with live prices. Search and the watchlist show the change without loading each chart. One-second updates use source timestamps and extrema. Volume refreshes with the historical feed.
- Averages follow TradingView's published definitions. EMA 9 and 21 start from the mean of their first 9 and 21 closes. MACD is EMA 12 minus EMA 26, with a nine-period EMA of that difference as its signal and their difference as the histogram. SMA 50 requires 50 closes. Bollinger bands use a 20-close mean and two population standard deviations. RSI 14 uses Wilder smoothing from the mean of the first 14 changes. A completely flat history reads 50, where TradingView reads 100.
- The server sends 250 closes from before the first candle. They settle every average before the chart begins, so values at the left edge match a much longer history. After scrolling back, the oldest 250 candles read do the same and stay hidden until the ones before them arrive. A new market has no earlier closes and starts later, as on TradingView. Different price feeds still give different results.
- Intraday VWAP resets at UTC midnight. It divides the dollars traded by the tokens traded, which is the exact average price paid over finished history. TradingView instead weighs each candle's mean of high, low and close by volume, so the two can differ slightly. That mean is also the fallback when the reported volumes put the average outside the candle. No value appears until volume arrives. A partial label indicates a truncated first session. The open candle's volume updates with each history refresh.
- Dollar inputs parse as integer cents. Wyklo uses the full decimal representation of the received price and floors once to the last whole input unit. Wallet quantities and portfolio coverage use integer base units. Dollar marks, average costs, P&L and simulated balances are estimates.

## Performance checks

After `npm run build`, run `node scripts/bench-browser.mjs` and open the loopback address it prints. The benchmark serves a synthetic market on a separate origin. It measures cold, hovered and cached interval switches and checks that a repeated click during loading preserves the pinned price. To compare a previous build, pass its compiled Worker file and a different port. See `docs/chart-benchmark.md` for the paired results and the optional side-by-side pan replay.

Use `/app?frame=15m&ticket` on a fresh benchmark origin to check Paper ticket layout, time to the next animation frame and quote count across 59 edits. The test uses synthetic prices and submits no orders.

Open `/app?frame=15m&watch` on a fresh benchmark origin to switch between SOL 5m and BTC 1h twenty times. It checks the restored pin and zero extra history reads on cached returns. It reports time to the next frame after drawing and time through watchlist dismissal separately.

With a disposable Firestore emulator running locally, run `FIRESTORE_EMULATOR_HOST=127.0.0.1:8765 node scripts/bench-rooms.mjs 20`. Two local replicas handle 20 rooms of 12 simulated participants each, with invite and seat checks enabled. The replay checks concurrent chat, drawings, cursor sync and recovery after rejoining. Timings exclude HTTP, WebRTC and browser rendering and cannot predict production capacity.

Run `node --expose-gc scripts/bench-gestures.mjs 5000` to replay mobile inspection, live ticks and sheet drags. The benchmark compares 400 and 40,000 candles, checks frame coalescing and pointer cleanup, and reports handler and native canvas command times plus post-GC heap changes. Browser layout, GPU presentation and physical touch latency require device testing.

Run `node scripts/bench.mjs` to measure all indicators on 400 synthetic SOL candles. Pass a previous checkout's `src` path to alternate the two implementations in one process. Results are medians across 21 warmed batches. The test suite independently recalculates each market and interval, including any locally saved series, with direct window sums and separate smoothing passes. It checks missing values explicitly and uses a tolerance of 1e-11 times the price scale, or 1e-9 RSI points. Order-sizing tests verify the integer rounding bounds in both directions for every supported market.

The build renders the toolbar and keypad into the initial HTML. The browser binds their controls once. The base canvas draws candles in two color batches. The local crosshair and remote pointers have separate transparent overlays. The drawing layer allocates on the first stroke. Acknowledgements reuse stroke IDs, appends paint only new lines, and undo or coordinate changes rebuild the layer. Single-step room syncs send the new drawing or message. Skipped revisions recover from a complete snapshot. Each live tick recalculates only the open candle against the state of completed candles. A new series, changed indicators or a new candle rebuilds the buffers. Versioned scripts and styles use immutable browser caching. To reproduce the browser microbenchmarks, bundle tests/render.js and tests/switch.js individually with esbuild as browser ES modules and use tests/render.html as the page template with the respective bundle names in a temporary copy of public before building. Timings include JavaScript drawing commands and exclude display presentation, network latency and wallet response time. The Performance API measure `market-paint` covers selection through issuing chart commands.

## Controls

Search with Ctrl K, Command K, or /. Arrow keys and Enter select a search result. Press W for the watchlist, D for drawings, I for indicators, B or S to open an order, and F to focus. Drag to pan, and older candles load as you go, back to the first trade the provider has. Pinch or scroll to zoom, drag the price scale to adjust it and double-click to reset.

Outside rooms, this tab remembers each market’s interval, zoom and chart position. Return through search or the watchlist to restore that view and any pin still in history. Opening the watchlist preloads nearby charts. Hovering over a market or interval, focusing it or pressing it can also preload its history. Hidden tabs and Data Saver skip prefetching.

Draw a line with two taps or one drag. The magnet starts on and remembers your choice. A ring and price label show the nearest candle body edge or wick tip in range. Line and area charts use only closing prices. Hold Alt or Option to place freely. Brushes and text always move freely. Pinching cancels a stroke, and undo cancels an unfinished drawing first.

In crosshair mode, tap a drawing to see its handles or drag an endpoint directly. Adjust a horizontal line anywhere along its length. Move any corner of a rectangle or measurement. Freehand strokes have no handles. Release to save one edit, or cancel with Escape, a pinch or a release outside the price pane. Undo restores the previous position.

Click in the price pane to pin a price. On touchscreens, hold, drag to a price, then lift. If a drawing is selected, click or tap away once to deselect it before pinning a price. To clear the pin, press Escape, tap the chart on touch, or use **×**. Pins stay local in shared charts.

With the chart focused, press Left or Right to step between candles, Up or Down to adjust the price by one tick, or Shift plus Up or Down for ten ticks. Enter reads the time, selected price and candle details. Switch intervals to keep inspecting the same time at the current zoom. When the requested time is missing, the chart shows the nearest history and hides the pin. **Latest** resumes following new candles.

Drag a mobile sheet down by its handle or header. A quick downward flick or a longer pull dismisses it. Short, slow pulls return it to its open position. The body scrolls independently.

Pin a price to open **Buy** (B), **Sell** (S) or **Alert** (A) at that price. You can also press A on a selected horizontal line or endpoint to set an alert. Alerts wait for a fresh market price. Price-based order drafts start with a blank amount in the current mode, with a Paper limit or Live price trigger. They turn off Quick trade and never submit an order.
