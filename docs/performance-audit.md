# Wyklo performance audit

Keeping private drawings in memory freed up main-thread time when switching intervals. With 250 brush strokes, the click handler took 0.6 ms at p95 in both runs. Median time from click to the first animation frame after canvas submission stayed near 33 ms.

## Chart interaction

We compared local builds against `e99b91c` in headless Chromium 156 at 1440 × 900 and 2× pixel density, with 400 synthetic SOL candles and the default studies. We reversed the build order for the second round. Each cell shows the two p95 results in milliseconds.

| Workload                                                                                                   | Before      | After       |
| ---------------------------------------------------------------------------------------------------------- | ----------- | ----------- |
| Animation callbacks during 48 horizontal wheel pans of 3 px each, 250 offscreen Fibonacci drawings         | 1.9 / 1.8   | 0.6 / 0.7   |
| Frame gaps during those pans                                                                               | 16.7 / 16.7 | 16.7 / 16.7 |
| Click handler during 24 cached switches between 5m and 15m, 250 offscreen brush strokes of 256 points each | 5.6 / 7.7   | 0.6 / 0.6   |

The brush fixture held 2.09 MB of serialized drawings. Storage reads during the 24 switches fell from 24 to zero. In a separate run with 4× CPU throttling, click-handler p95 fell from 13.8 to 0.5 ms. A wheel replay at the limits of pan, zoom and price scale cut 30 redundant chart redraws to zero. Reversing direction still drew the next frame.

Ordinary cached switches remained close to one frame for canvas submission. In 100 switches with no annotations, Chromium p95 was 17.8 ms before and 17.2 ms after on desktop. At 390 × 844 it was 18.6 ms in both builds. For a cold switch with a simulated 180 ms response, elapsed time was still about 230 ms. The biggest gains were on charts with many saved drawings.

With all studies enabled, 1,000 cycles of eight open-candle ticks and a paint took 0.318 ms at p95 with 400 candles and 0.293 ms with 40,000. This uses a fixed viewport at normal zoom. The native canvas benchmark measures CPU work up to command submission and excludes browser layout and GPU presentation.

## Paper tickets and watchlist

- On a 59-edit replay, Chromium p95 time from an edit to the next animation callback was 17.9 ms on desktop and 17.7 ms at phone size, versus 17.4 and 17.9 ms before. Each run made one quote request. The 145 ms roll animates a visual copy while the native input accepts the next edit immediately.
- The browser test checks both edges of the sheet, title, controls, amount area, price slot, submit button and keypad. The input can grow horizontally with the digits. The other bounds stayed fixed in Chromium and WebKit, including while a market quote arrived. The regression test fails on any displacement.
- In Chromium, 20 warm watchlist switches restored the crosshair without new history requests. Click to the frame after drawing took 16.7 ms at p95 on desktop and 16.9 ms at phone size. Including the panel exit, p95 rose to about 168 ms on both.
- With 1,000 resting Paper orders, the local scan across all ten symbols without fills took about 0.05 ms. Account validation and serialization were each below 0.2 ms. These measurements exclude synchronous browser storage writes.
- Initial JavaScript grew from 42,916 to 43,874 bytes compressed with gzip, an increase of 958 bytes.

## Startup and market data

- Across five alternating pairs of local homepage loads, median first contentful paint fell from 76 to 28 ms at 1440 × 900 and from 40 to 24 ms at 390 × 844. Terrain generation now yields between batches of rows. Desktop startup still had a long task of 81 ms in headless Chromium.
- Ten simulated tab returns one second apart triggered zero additional 400-candle downloads, down from ten. Each return still requested prices and the latest one-second candles. Automatic history reads reuse data for 15 seconds. Manual refresh bypasses that check.
- After seven simulated days of minute ticks, the inactive chart’s candle count fell from 10,480 to 1,440. Background rollovers retain up to a full day for one-minute VWAP and 400 candles for other intervals. The visible chart keeps its existing history to preserve the user's position.

## Server and rooms

Node 24.21.0 served the same assets in both builds. Times below are median / p95 in milliseconds after warmup.

| Request                                       | Samples per build | Before        | After         |
| --------------------------------------------- | ----------------- | ------------- | ------------- |
| Inter font through the Worker handler         | 80                | 1.704 / 1.958 | 0.030 / 0.042 |
| SOL 15m room preview JPEG through the handler | 80                | 0.831 / 0.966 | 0.015 / 0.022 |
| Inter font over loopback HTTP                 | 60                | 2.038 / 2.321 | 0.240 / 0.331 |

Each instance decodes bundled binaries on first request. All 79 files matched byte for byte on two reads. Caching every file would retain 2,004,620 bytes plus cache overhead per instance.

Two full rooms with 24 seats across two local replicas ran against Firestore emulator 1.19.7. Sync p95 was 9.0 ms and catch-up p95 was 14.1 ms over 48 calls each. Twelve simultaneous polls on one replica read 13 documents total. PostgreSQL 16.8 passed the storage suite in a disposable cluster.

Room traffic rises sharply when direct connections fail. With one moving cursor, 12 seats and 40 ms round-trip time, the cadence model estimates 427 polls per minute with direct connections and 6,552 with full relay. Measure actual relay share, database reads, throttling and cursor age under production traffic before raising room limits.

## Repeating the checks

Run `npm run check` on Node 24 for type, lint, unused code, format, tests and both builds. Run `node --expose-gc scripts/bench-gestures.mjs` for the native canvas replay. After `npm run build`, start `node scripts/bench-browser.mjs` and open the printed path on a fresh local origin. Add `&ticket`, `&dock` or `&watch` to run each interaction test. The browser harness serves synthetic responses and disables outbound connections. The drawing stress fixtures, local replicas and homepage timings were separate experiments.

Browser timestamps exclude physical touch and display latency. The room benchmark excludes HTTP and WebRTC. These local checks do not establish cloud capacity, external feed latency or live order execution time.
