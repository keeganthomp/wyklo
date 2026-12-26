# Using Wyklo

How the chart, tickets, alerts and rooms behave, in detail. [Live trading](live-trading.md) has its own page.

## Controls

Search with Ctrl K, Command K, or /. Arrow keys and Enter select a search result. Press W for the watchlist, D for drawings, I for indicators, B or S to open an order, and F to focus. Drag to pan, and older candles load as you go, back to the first trade the provider has. Pinch or scroll to zoom. Drag the price scale to stretch it, and double-click it to fit prices again. With a mouse, drag the time scale to zoom. Double-click the chart to reset everything.

Outside rooms, this tab remembers each market’s interval, zoom and chart position. Return through search or the watchlist to restore that view and any pin still in history. A second after a chart opens, its other intervals and the watchlist’s small charts load too. Opening search or the watchlist loads every market the server has ready on the current interval. Hovering over a market or interval, focusing it or pressing it can also preload its history. Hidden tabs and Data Saver skip prefetching.

Draw a line with two taps or one drag. The magnet starts on and remembers your choice. A ring and price label show the nearest candle body edge or wick tip in range. Line and area charts use only closing prices. Hold Alt or Option to place freely. Brushes and text always move freely. Pinching cancels a stroke, and undo cancels an unfinished drawing first.

In crosshair mode, tap a drawing to see its handles or drag an endpoint directly. Adjust a horizontal line anywhere along its length. Move any corner of a rectangle or measurement. Freehand strokes have no handles. Release to save one edit, or cancel with Escape, a pinch or a release outside the price pane. Undo restores the previous position.

Click in the price pane to pin a price. On touchscreens, hold, drag to a price, then lift. If a drawing is selected, click or tap away once to deselect it before pinning a price. To clear the pin, press Escape, tap the chart on touch, or use **×**. Pins stay local in shared charts.

With the chart focused, press Left or Right to step between candles, Up or Down to adjust the price by one tick, or Shift plus Up or Down for ten ticks. Enter reads the time, selected price and candle details. Switch intervals to keep inspecting the same time at the current zoom. When the requested time is missing, the chart shows the nearest history and hides the pin. **Latest** resumes following new candles.

Drag a mobile sheet down by its handle or header. A quick downward flick or a longer pull dismisses it. Short, slow pulls return it to its open position. The body scrolls independently.

Pin a price to open **Buy** (B), **Sell** (S) or **Alert** (A) at that price. You can also press A on a selected horizontal line or endpoint to set an alert. Alerts wait for a fresh market price. Buy and Sell open a Paper limit at that price with a blank amount, and never submit an order. In Live, limits aren’t available and the ticket trades at the market.

## Data and execution

- Inactive tabs close their price stream and stop refreshing. The market data indicator identifies cached prices. Network conditions, provider limits and token liquidity affect freshness.
- BTC, ETH, ZEC and HYPE display wrapped tokens on Solana. They can differ from native-chain prices and carry custody and bridge risks. Stocks are tokens that track a share. They trade around the clock, and their issuers can pause or freeze them. The server [reads how many shares](../server/market/shares.ts) each token counts as, which changes with every dividend and split, and shows the price of one share.
- Paper trading is the default. The app remembers the mode you last used. The browser keeps simulated holdings, outstanding limits, drawings, alerts and preferences. Market orders simulate the estimated fill when available. While pricing or offline they use the displayed market price, which may be a saved price. Paper trading does not simulate additional slippage, network costs or partial fills.
- Enter a dollar amount to see the estimated asset quantity. The ticket groups thousands as you type and accepts pasted USD values such as `$1,234.50`. A Paper limit keeps its target when you switch to Market and back within the same ticket. Tap the available balance to use all unreserved funds.
- Paper limits appear in mint green for buys and pink for sells. Tap a chart marker to edit or drag it to preview a price. Confirm with **Update limit**. The reserved dollars for a buy or units for a sale stay the same. Tap a group to see individual orders. Only an active tab checks limits against fresh prices.
- Tap your Paper position to open Sell. The chart shows your weighted average entry and, with a fresh price, unrealized P&L. If older fills cannot establish the cost, it shows only the quantity. Position and limit markers stay private and out of chart images.
- For [live trading](live-trading.md), which is on at wyklo.com, tap **Paper** in the ticket to switch to **Live** and back. Switching clears the draft and leaves paper holdings and pending orders intact. Portfolio follows the mode. Enter dollar amounts on both sides. Paper sales use the current price or the chosen limit. Percentage sales reserve the exact fraction of available units.
- Dollar amounts convert to exact input units at a recent price, rounding down. Selling $100 means selling about $100 worth of the asset. Proceeds can differ after fees, price movement and rounding.
- Typing pauses for 160 ms before the browser asks Jupiter for a price at that size. Only Live with a connected wallet sends its public address. No recovery phrase or private key belongs in Wyklo.

## Size-aware pricing

- Enter a market order in dollars to see the estimated fill per unit and the value of the output. The chart guide is local to the ticket. It never appears in room messages or exported charts. Quote updates move a separate element, leaving the candle canvas alone.
- The comparison values both legs at the same reference prices. The quoted output already reflects trading fees. For sales, estimated proceeds and the quoted minimum use the same input size and dollar reference before network costs. A dash means the provider supplied no valid minimum. Wyklo shows net proceeds separately when it knows the wallet costs and includes those costs once in the comparison. The difference can include market movement and rounding. The final review may use a newer quote.
- Edits cancel prior previews. Quotes expire at the earliest of the provider deadline, eight seconds from request, or fifteen seconds from the underlying dollar prices. Automatic previews use up to twelve requests per rolling minute per tab. An explicit review can request a fresh price independently.
- On Sell, tap the bell beside estimated proceeds to watch that exact quantity. Alerts use anonymous quotes before network costs. An active tab checks one distinct sale size every twenty seconds in rotation, subject to fresh data and request limits. Brief crossings can be missed. Alerts never place orders. Manage them alongside price alerts.

## Alerts

Open the bell to manage active price and proceeds alerts. Each alert fires once. **History** keeps the latest 100 hits in this browser with the observed price or estimated proceeds and check time. **Rearm** waits for a fresh reading on the other side of the target, then watches for the next crossing. Tabs share one list using IndexedDB. A visible tab and fresh prices or quotes are required for local checks.

The optional [background alert pilot](alert-monitor.md) adds closed-tab Web Push on a configured Firestore Paper deployment. Turning it on shares current and future targets, exact sale quantities and a browser push subscription with Wyklo. It requires no account or wallet. Checks can be several minutes apart. Reopen the app to renew monitoring before the displayed expiration. To disconnect, turn it off and wait for confirmation before clearing site data. Clearing browser data loses the local history and the credential for managing that device.

## Chart rooms

Choose **Share → Copy chart link** to share a market and interval. Tap a candle first to include its UTC time and the pinned price. Wyklo reads back up to 4,800 candles to find it. If the candle is further back, Wyklo opens the market and explains why the pin is missing. Chart links contain no room credentials, drawings, trades or order instructions.

For a live session, choose **Share → Chart together**. The room opens at once. On a computer its link is already copied, and until someone joins the room shows a code to scan with a phone. On a phone the share sheet opens with the link. Guests can add a name before they join. If clipboard access fails, select the link shown in the room. `/app?share` opens the share menu directly. Anyone with the invitation can join and chat. The host controls the market, interval and each guest’s drawing access, and can remove anyone. Personal annotations, watchlists, balances and order sizes stay outside the room.

Guests can choose **Follow host** to match the host’s visible time range. Pan or zoom to explore independently. Tap a candle and choose **Add price to chat** to include a level in your message. Tap a shared level in chat to find its candle. On the same market and interval, **Draft** opens a private Paper buy limit at that price with the amount blank. It never submits an order.

Tap the participant count to see people, permissions and room controls. On phones, drag the grip to switch between a preview, conversation and full chat. Hiding the panel keeps the session active. Removing someone deletes their messages and drawings and turns off **Let new people join**, because the link would let them straight back in. People already in the room can still reload.

**Save chart image** requests a local PNG download inside or outside a room. Tap **Open** on the thumbnail to preview the same file and share it on supported devices. The browser controls the download destination. If drawings are visible, choose **Chart only** or **Include visible drawings**. It omits the order ticket, previews, trade markers, chat and cursors. Copying a chart link or saving a solo image creates no room or peer connections.

Chart settings → Show my trades displays personal paper history or live fills confirmed in this tab for the connected wallet. The overlay is off by default and excluded from exported chart images. **Share my trades** is a separate control within the room. Paper and live sharing both start off on every join. Each person can share up to 16 recent new markers from the chart while enabled and hide other participants individually. The server accepts only minute, symbol, side and mode for each marker and attributes them to the sender. These are self-reported, not verified receipts. Anyone with the link can see them while shared. Disabling removes them on the next successful sync. It cannot recall copies already seen.

In a room, drag your own drawing handles while you have drawing access. The server checks the author and stroke revision. If a second tab changed the same line first, the later edit cannot overwrite it. Failed chat messages stay in their own bubbles while the room is open. Retry keeps the original message ID and leaves the composer alone. If a message may have left the 80-message history, Wyklo disables retry to avoid a duplicate. Unsent text is held in memory and disappears when you leave or reload.

The unlisted link expires after 24 hours. Keep the host tab open. Reloading that tab restores access via session storage. A link alone gives no host privileges. End room deletes chat and drawings. [limits.ts](../src/shared/limits.ts) sets how many people, messages and drawings a room holds.

The room module loads on demand. WebRTC data channels carry cursor previews, typing hints and change notifications through the host. A typing hint says only who is writing, never what, and needs a data channel. About once a second the host also says which revision and people it last saw, so guests ask the server only when they are behind, and every five seconds to keep their seat. Channels only ever run through [Cloudflare’s relay](https://developers.cloudflare.com/realtime/turn/), so nobody in a room learns anyone else’s network address. The server also strips every other address from connection details. When the relay is unavailable, the server carries motion itself, more slowly. Local rooms have no relay. The server validates access and serializes committed edits with revision checks. Every cursor sample carries the sender’s time, and [playback.ts](../src/rooms/playback.ts) replays it just far enough behind that a late or lost sample never shows. A separate canvas draws remote cursors without repainting candles.

### Room capacity and abuse controls

- [limits.ts](../src/shared/limits.ts) holds every limit on rooms and traffic. Change a number there and the server, the app and the help pages follow.
- A room reserves one seat for the host. New joins reclaim the seats of guests who have gone quiet. Anyone with a link can take a free seat until the host closes the room to new people.
- Each participant has separate allowances for messages, edits and controls. Changing tabs or reconnecting with the same active session does not reset these limits.
- Guests need the signed invite, and each seat then proves itself with its own token. A server starts rooms only when `EDGE_KEY` shows requests came through Cloudflare, which supplies the address. Limits per network depend on it. The server keeps addresses in memory and never stores or logs them.
- Each server has a daily spending limit for rooms, and each network a small share of it. When the day’s money runs low, new rooms and joins wait first. Allowances refill steadily and reset when a server restarts.
- [relay.ts](../server/relay.ts) gives each current participant a short-lived pass to the relay. Cloudflare has no spending cap, so the server checks usage every minute. Near the free allowance it stops giving passes and revokes the ones it gave.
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
