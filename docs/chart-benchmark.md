# Chart interaction benchmarks

Local Paper build, December 14, 2026. The Wyklo baseline was `ce66d80`. The browser comparisons used the same Mac and in-app browser, with a 1280 × 720 CSS pixel viewport at 2× unless noted. Each test answers a different question.

## How far does the price move vertically when you pan sideways?

| Renderer                             | p99 shift | Worst shift | Steps over 10 px |
| ------------------------------------ | --------: | ----------: | ---------------: |
| Wyklo baseline                       |  14.54 px |    36.10 px |               44 |
| Wyklo after                          |   1.36 px |     1.56 px |                0 |
| TradingView Lightweight Charts 5.4.0 |  14.11 px |    36.13 px |               42 |

Both browser charts used the same 400 synthetic SOL 15-minute candles, EMA 21 samples and volume. The replay advances one CSS pixel per frame across 2,657 steps. Before each step, it records the price at mid-height on each chart and measures its vertical displacement after the step. Chart dimensions were 390 × 480 CSS px with 7.422 px per candle. The center candle’s horizontal position matched within 0.001 px throughout. The baseline used the same projection test under Node 24.21.0. The new Wyklo result matched in Node and the browser.

The comparison uses [TradingView’s open-source Lightweight Charts](https://github.com/tradingview/lightweight-charts). The numbers describe autoscale movement on this fixture. They say nothing about the frame rate of the hosted TradingView terminal. Wyklo blends the visible range with progressively smaller contributions from nearby candles. A spike just outside the screen can leave some extra space in the price pane.

To replay locally, install the reference library outside the checkout. It stays out of Wyklo's application bundle and dependency tree.

```sh
comparison_dir=$(mktemp -d)
npm install --prefix "$comparison_dir" --no-save --no-package-lock --ignore-scripts --no-audit --no-fund lightweight-charts@5.4.0
node scripts/bench-browser.mjs --pan "$comparison_dir/node_modules/lightweight-charts"
```

Open the printed loopback address, choose **Run comparison**, and leave the tab visible. The replay rejects runs with horizontal mismatch above 1 px. The independent `node --test tests/autoscale.test.js` check also covers log scale, a tall wick and the 5 px regression limit.

## How quickly does an interval change draw in Wyklo?

Five paired runs alternated build order. Each used a fresh page, one cold 5m selection, one 1h selection after 350 ms of simulated mouse hover, then 100 cached switches between 5m and 15m. History responses were delayed by 180 ms. Cells show the median of five run statistics, with p95 calculated separately in each 100-switch batch.

| Measurement                                        | Baseline |    After |
| -------------------------------------------------- | -------: | -------: |
| Cold click to next frame after drawing             | 200.2 ms | 202.2 ms |
| Same measurement after hover, excluding hover time | 206.1 ms |   6.1 ms |
| Cached selection to canvas commands, median        |   8.5 ms |   8.4 ms |
| Cached selection to canvas commands, p95           |   9.9 ms |  10.1 ms |
| Cached click to next frame after drawing, median   |  16.7 ms |  16.7 ms |
| Cached click to next frame after drawing, p95      |  17.9 ms |  18.1 ms |

Prefetch moves work into the hover period. A direct cold click still waits for history. The cached batches made no additional history requests. Their p95 times were similar across builds. A separate 390 × 844 viewport test at 1× measured 18.1 ms p95 for the new build. This is a responsive rendering check using programmatic button clicks, without physical touch hardware.

Run `npm run build`, then `node scripts/bench-browser.mjs`. To compare a saved version, run `node scripts/bench-browser.mjs /path/to/baseline.mjs 4181` with a copy of its built `dist/server/index.js`. Open each printed URL in the foreground. The app records `market-paint` when chart commands have been submitted. The harness also samples the next animation callback. Physical screen presentation can occur later.

## Returning to a chart

The December 18 Paper build can reuse up to 400 public candles per market and interval for an hour. The app displays them as **Saved** and requests current history in parallel. Cached candles never supply a quote for an order or alert.

Run the browser harness above at `/app?frame=15m` to prime the cache, then open `/app?frame=15m&restore` on the same loopback origin. The replay checks for one history request, a visible saved chart and canvas submission before the simulated 180 ms reply. The timer starts at the app's market selection, excluding the initial page download and startup.

| Local viewport at 1× | Saved chart to canvas, median of 5 reloads | 100 cached interval switches to canvas, p95 |
| -------------------- | -----------------------------------------: | ------------------------------------------: |
| 390 × 844            |                                    12.7 ms |                                     10.4 ms |
| 1440 × 900           |                                    14.3 ms |                                     10.8 ms |

Use `/app?frame=15m&dock&stress` on desktop to exercise interrupted panel transitions. The report includes frame gaps, peak position errors and canvas resizes. The phone viewport uses the same desktop browser. These tests measure browser timing and geometry, excluding physical display latency.

## How many actions does the public chart require?

On the [public TradingView chart](https://www.tradingview.com/chart/) and Wyklo, switch between 15m and 5m on SOL/USD using the visible interval controls. Use one warm-up per product, alternate products and reverse the order between pairs. Time from the first automated action until the toolbar reports the target interval. The observed TradingView layout used an interval menu. Wyklo exposed both choices directly.

| Desktop toolbar | Clicks | Successful changes | Median |    p95 | Median for final click alone |
| --------------- | -----: | -----------------: | -----: | -----: | ---------------------------: |
| Wyklo           |      1 |              20/20 | 273 ms | 278 ms |                       273 ms |
| TradingView     |      2 |              20/20 | 556 ms | 564 ms |                       285 ms |

Automation accounts for much of each click time. The useful difference here is one fewer action. The final clicks were close. Custom interval favorites and keyboard workflows were outside the trial. Wyklo used Jupiter data and TradingView used POLONIEX:SOLUSD. Market prices, feed speed and chart presentation times are outside this comparison.

## Interaction checks

The Paper preview kept the same price in the Buy, Sell and Alert drafts. Keyboard navigation, single and ten-tick adjustments, on-demand candle details, interval round trips and switching markets were exercised. The controls also fit at 390 and 320 px. The synthetic hold and drag tests cover cancellation, pinch and stale gestures. Physical touch and screen reader output still need device checks.
