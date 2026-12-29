# Wyklo

Chart together. An open source charting platform where you send a link, see each other’s cursors and draw on the same live chart. In beta.

**[wyklo.com](https://wyklo.com)** · [Open the app](https://wyklo.com/app)

[![Two people drawing on the same live chart in Wyklo](docs/app.png)](https://wyklo.com/app)

- **Chart rooms.** Send a link to chat and draw on the same live chart. Nobody needs an account.
- **Charts.** Seven intervals, indicators and drawing tools, on a plain Canvas 2D engine with no UI framework.
- **Lines that remember.** Draw a horizontal line, a trend line or a box and leave. When you come back, [dots show](docs/guide.md#lines-that-remember) where price held it or closed through it.
- **Paper trading.** Market and limit orders with simulated dollars. No account and no wallet.
- **Live trading.** Buy and sell from your own Solana wallet. You approve each trade, and Wyklo never holds your money. Jupiter does while a [limit order](docs/live-trading.md#limit-orders) is open. Any market, stocks included where their issuers allow it. wyklo.com [covers the network fee](docs/live-trading.md#when-wyklo-pays-the-network-fee) on market orders.
- **Alerts.** Price targets, set from the bell or a line on the chart, that can notify you even when Wyklo is closed.

[Live trading](docs/live-trading.md) is on at wyklo.com and off by default in the code. A [trading vault](programs/vault), written and proven in Lean, is a prototype on devnet.

## Develop

Use Node 24 and a full Git clone.

```sh
npm ci --ignore-scripts
npm run build
npm run dev
```

Open [127.0.0.1:4173/app](http://127.0.0.1:4173/app). Prices are synthetic, so you need no keys or accounts. Build and restart after each edit.

Run `npm run check` before you open a pull request. [CONTRIBUTING.md](CONTRIBUTING.md) explains what it covers.

| To try          | Do this                                                                                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real prices     | Set `HELIUS_API_KEY` and `BIRDEYE_API_KEY` for `npm run dev`.                                                                                                                 |
| Rooms, feedback | Start `gcloud emulators firestore start --host-port=127.0.0.1:8765` and set `FIRESTORE_EMULATOR_HOST=127.0.0.1:8765` for `npm run dev`.                                       |
| Instant trading | Run `npm run build -- --instant && npm run dev`, then choose Buy and **Live**. It uses practice money, or [test money on devnet](infra/kora/README.md#try-the-app-on-devnet). |

Never set `LIVE_TRADING=true` to test. It sends real orders to mainnet.

## How it fits together

| Folder                           | Holds                                                                                                    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [src](src)                       | The browser app and homepage                                                                             |
| [server](server)                 | Prices, candles, chart rooms, alerts and live trading, on Node                                           |
| [programs/vault](programs/vault) | The trading vault, a Solana program in Lean                                                              |
| [infra](infra)                   | [Google Cloud](infra/gcp/README.md) and [Kora](infra/kora/README.md), which pays network fees for people |

- [Architecture](docs/architecture.md): where each thing lives, where prices come from and how to add a market.
- [Using Wyklo](docs/guide.md): controls, rooms, alerts and how every number is calculated.
- [Live trading](docs/live-trading.md): how orders are signed, sent and recovered.
- [Performance](docs/performance.md) and [chart benchmarks](docs/chart-benchmark.md).

## Host your own

Follow the [Cloud Run guide](infra/gcp/README.md). Rewrite the [terms, privacy and risk pages](scripts/legal.ts) first, because they name who runs wyklo.com. [SECURITY.md](SECURITY.md) lists every setting.

## Contribute

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems [privately](SECURITY.md#reporting-a-vulnerability).

## License

[MIT](LICENSE) covers Wyklo's original code. See the [Inter font license](public/inter-license.txt) and [bundled package notices](public/third-party.txt). Builds serve these at `/license.txt`, `/inter-license.txt` and `/third-party.txt`. External services and market data have their own terms. Review the terms for [Jupiter](https://developers.jup.ag/docs/legal/sdk-api-license-agreement), Helius and Birdeye before using or distributing data. Keep the “Data by Birdeye” credit wherever its data appears.
