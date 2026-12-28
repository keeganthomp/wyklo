# Working on Wyklo

Wyklo is an open source charting platform. Its markets and trades settle on Solana. The browser client is strict TypeScript with Canvas 2D and no UI framework. A Node server supplies prices, history, chart rooms and live trading, with [a folder for each](docs/architecture.md#the-server). [docs](docs) covers behavior in full. [SECURITY.md](SECURITY.md) covers credentials and releases.

## Commands

Use Node 24.

- `npm ci --ignore-scripts` installs dependencies.
- `npm run build && npm run dev` serves the app at `http://127.0.0.1:4173`. Prices are synthetic without provider keys.
- `npm run check` must pass before a change is done. It runs types, lint, unused code, formatting, tests, the build and a secret scan.
- `npm run format` fixes formatting.

## Add a market

[src/market/assets.ts](src/market/assets.ts) is the only list of markets. The chart, watchlist, search, alerts, rooms, paper trading, swaps and server all read from it.

```sh
npm run market -- TICKER
npm run check
```

The command picks the most traded verified token, or the one whose address you put after the ticker. It finds the best supported pool, compares it with the market price and writes the entry. It refuses quiet tokens, transfer fees, and thin or inaccurate pools. Several tickers at once are fine. Prefer it over editing by hand. Never list markets anywhere else, including in tests. A stock from a new issuer also needs that issuer's countries in [regions.ts](server/trading/regions.ts), and stays closed to Live until then. If a stock's early trades set prices that were never real, give it a `since` date and its chart starts there. To remove a market, mark it `retired: true`. Deleting it would wipe the paper account of anyone who holds it.

## Change where prices come from

[server/market/index.ts](server/market/index.ts) is the only place that picks providers. Implement `LiveSource` or `HistorySource` from [source.ts](server/market/source.ts) in its own file and name it there. The browser only talks to Wyklo's server. Jupiter is for quoting and executing swaps, never for charts.

Candles and volume need a visible “Data by Birdeye” wherever they appear, including saved images. Use [credit.ts](src/shared/credit.ts), and change it if the history provider changes.

## Change the trading vault

[programs/vault](programs/vault) is a Lean program that will hold people's money. Run `programs/vault/check.sh` after any change to it, and `npm test` in [infra/kora](infra/kora) after a change to either. Add an attack to the tests for every check you add, keep the theorems in `Vault/Proofs` saying what the README claims, and raise a number in `tests/src/costs.rs` only on purpose. Neither is part of `npm run check`, but CI runs both. Never deploy the vault to mainnet.

## Conventions

- Keep one source of truth for each fact and one way to do each thing. Delete code that nothing uses.
- Write functions with statements as `function`, and single expressions as arrows. Describe object shapes with `interface`. Declare one variable per line, in camelCase, constants included.
- Look for the shared helper first: [checks.ts](src/shared/checks.ts) validates, [api.ts](src/shared/api.ts) calls our server, [storage.ts](src/shared/storage.ts) names what a browser saves, [format.ts](src/shared/format.ts) formats, [dom.ts](src/ui/dom.ts) reaches the page and [atomic.ts](server/storage/atomic.ts) writes to Firestore.
- Comments explain why, and use `//`. The code should already say what.
- Take colors, type sizes, corners and motion from the tokens in [base.css](src/shared/base.css), [palette.ts](src/shared/palette.ts) and the top of [style.css](src/style.css). Respect reduced motion.
- Interface copy is short and plain. Say "markets", not "Solana markets". Wyklo is a charting platform, never a crypto one, so titles, previews and headlines don't say "crypto". Name it only where the fact matters, such as risks.
- Always include screenshots in a pull request that changes the interface. Show before and after, on desktop and phone sizes when both change. Use Paper mode, and keep room links and wallet details out of the picture.
- Never leave someone waiting. Send anything that needs a wallet or the chain through [attempt.ts](src/trading/attempt.ts), say whether money moved, and offer a next step.
- Validate anything from a wallet, provider, room guest or saved storage before using it.

## Safety

- Never put keys in source, logs, tests or command arguments. Provider errors can contain them.
- Tests use synthetic data and unsigned fixtures. Never sign or send a real transaction, and never turn on `LIVE_TRADING` to test.
- A push to `main` deploys to production.
