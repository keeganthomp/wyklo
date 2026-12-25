# Architecture

What each part of the code does and why it is built that way.

## Where to make changes

[AGENTS.md](../AGENTS.md) has the short version for contributors and coding agents.

- [Homepage](../src/home) introduces Wyklo at `/`. It opens on one live chart. The server [draws it into the page](../server/market/page.ts), axes and all, so it arrives with the first paint and the candles rise into place without a script. Then the [app’s own chart](../src/home/hero.ts) takes over with nothing moving, because both follow the same [layouts](../src/home/snapshot.ts), and streams prices only while it is on screen. A seeded [line drawing](../src/home/strands.ts) stands in when the server has no candles yet, and appears on the social card. A second [figure](../src/home/figure.ts) changes shape between the three feature descriptions. A short section explains the trading vault, which is not live yet, in one picture. Reduced motion shows the candles at once. Data Saver keeps the drawn candles and opens no stream. Existing room links forward their invite fragment.
- [Discovery](../scripts/discovery.ts) writes the guides, page titles, structured data, sitemap and `/llms.txt` during the build. The [terms, privacy and risk pages](../scripts/legal.ts) describe wyklo.com and name who runs it, so rewrite them before hosting your own copy. Keep them true when a change affects what is stored, shared or traded. Discovery also writes a page for each market, and the server [adds current figures](../server/market/page.ts) from the daily candles it already caches. Market, indicator and tool lists come from the app's own code. [Cards](../scripts/cards.ts) draws the link previews.
- [App](../src/app.ts) wires the chart, current market, shortcuts and settings. [UI](../src/ui) owns the order ticket, watchlist, dialogs, alerts and sharing.
- [Market](../src/market) owns price history, intervals and asset metadata. [Chart](../src/chart) owns canvas painting, indicators, drawing controls and fill markers.
- [Trading](../src/trading) separates the paper ledger, exact-unit conversions, quote preparation, wallet signing and order recovery. [Instant](../src/instant) is the panel for trading without a wallet popup per order. [vault.ts](../src/instant/vault.ts) is all it needs from a vault, and [attempt.ts](../src/instant/attempt.ts) makes sure every wait ends. [Rooms](../src/rooms) owns synchronization, cursors and opt-in trade sharing.
- [Worker](../worker) serves the bundle, handles trading requests and passes room requests on. [Shared](../src/shared) holds formatting and local storage helpers. [base.css](../src/shared/base.css) defines the colors and motion for every page, and [palette.ts](../src/shared/palette.ts) gives canvas code the same colors. Text sizes, corners and panel motion for the app sit at the top of [style.css](../src/style.css). Use those tokens instead of new values.
- [Server](../server) runs the Worker on Node HTTP, keeps chart rooms in Firestore and connects PostgreSQL. [Infrastructure](../infra/gcp) covers keyless Paper releases and the separate Cloud SQL Terraform stack.
- [Trading vault](../programs/vault) is a Solana program in Lean for trading without a popup per order, and [Kora](../infra/kora) pays its network fees. Both are prototypes for local and devnet use. The public app does not use them.

## Market data

Charts have one engine with two parts, both in [server/market](../server/market). Jupiter is only used to quote and execute swaps.

| Part               | Source                                        | How it reaches the browser                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live prices        | Solana pool accounts, streamed through Helius | [One connection](../server/market/prices.ts) per server opens with the first viewer, closes after the last and feeds everyone through `/api/prices`, a server-sent event stream.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Candles and volume | Birdeye, across every pool for the token      | [One copy](../server/market/history.ts) of each chart is shared through `/api/candles/SYMBOL/INTERVAL`. Refreshes read only the newest candles, within a daily budget. As it runs down they come less often, and live prices keep the candles current until exact volume arrives. An outage or a spent budget keeps the last good copy. `/api/charts/SYMBOL` and `/api/charts/INTERVAL` send charts ahead, so switching never waits. They return what the server already holds, and only read a market’s missing intervals while more than half the budget allowance is left. Older candles come in fixed [pages](../src/market/timeline.ts) of 960 through `/api/candles/SYMBOL/INTERVAL/PAGE`, shared by everyone and limited to a quarter of the budget. |

To switch a source, implement `LiveSource` or `HistorySource` from [source.ts](../server/market/source.ts) and name it in [index.ts](../server/market/index.ts). Nothing else changes.

To add markets, run `npm run market -- NVDA TSLA`. It picks the most traded verified token for each ticker, finds the pool that a $1,000 order moves least, compares it with Jupiter's price and adds the entry to [assets.ts](../src/market/assets.ts). It skips tokens that few people trade, that charge a fee on transfers, or whose pool is thin or off the market price. Put a token's address after its ticker to choose it yourself. Mark a market `retired` to stop offering it without breaking anyone's paper holdings. The chart, watchlist, search, alerts, rooms, paper trading and swaps all read from that one list. Then run `npm run check`.

Prices are in USDC, which counts as one dollar, matching how swaps settle. A price expires 15 seconds after the server last vouched for it. The chart follows one deep pool, while Jupiter can route an order through many, so a fill can differ slightly. The ticket always shows Jupiter's own quote.

## Builds

- `npm run build` makes the client and the Worker. The local preview serves that build with an in-memory database. The Worker needs the `DB` binding and the migration in [drizzle](../drizzle), and has no price stream or history of its own.
- `npm run build:cloud` makes the Node service, which shares the client and request handlers with the Worker. The low-cost Paper deployment uses Firestore for chart rooms and disables real orders. The separate PostgreSQL deployment uses private Cloud SQL with IAM authentication for the order ledger, and has no chart rooms. Both are in the [Cloud Run guide](../infra/gcp/README.md).

## Language choices

| Where                                         | Choice                  | Why                                                                                                                                                                                                                  |
| --------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser and Worker                            | Strict TypeScript       | Symbols, candle tuples, drawing points and order states cross module boundaries. Shared types catch mismatches before deployment. Inputs from wallets, providers, storage and room guests still need runtime checks. |
| Shipped client and Worker                     | JavaScript ES modules   | esbuild strips the types, splits modules and hashes assets. Wallets, quotes, alerts and rooms load on demand. The browser runs standard JavaScript with no TypeScript runtime.                                       |
| Interface                                     | HTML, CSS and Canvas 2D | Native dialogs handle focus. CSS handles responsive layouts and transitions. Separate canvas layers let the crosshair move without redrawing candles. Static icons are rendered during the build.                    |
| Storage                                       | Firestore and SQL       | Chart rooms live in Firestore, which expires them after a day. The order ledger is SQL, where unique constraints stop a signed order from being sent twice. D1 and PostgreSQL share its statements.                  |
| Server, build and scripts                     | TypeScript on Node 24   | Node runs the erasable TypeScript sources directly. The market server shares the app's symbols, intervals and candle validation.                                                                                     |
| Tests, preview, benchmark and credential scan | JavaScript on Node 24   | Tests can feed deliberately invalid values to the real TypeScript modules. The small scripts use Node APIs directly, including dynamic imports of older JavaScript checkouts for comparisons.                        |

## Font

`public/inter.woff2` is the full Latin font. `public/inter-core.woff2` holds only the characters and weights the interface uses, so pages can show sooner. Rebuild it with [fontTools](https://github.com/fonttools/fonttools) after adding a symbol to the interface, and update the matching ranges in [base.css](../src/shared/base.css).

```sh
fonttools varLib.instancer public/inter.woff2 wght=400:540 -o /tmp/inter.ttf
pyftsubset /tmp/inter.ttf --flavor=woff2 --output-file=public/inter-core.woff2 \
  --unicodes="U+20-7E,U+A0,U+B7,U+D7,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2026,U+2190-2193,U+2212,U+2248,U+2264,U+2265,U+2318" \
  --layout-features=kern,mark,mkmk,calt,ccmp,tnum,pnum,locl
```
