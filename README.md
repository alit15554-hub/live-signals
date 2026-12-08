# Live Signals

Crypto signals dashboard that only shows signals from strategies that have passed a cost-aware,
walk-forward backtest, and keeps an honest forward-tested record of every signal it emits.

**Hosted link (GitHub Pages, no server needed):** repo Settings -> Pages -> Source "Deploy from a branch" -> pick the
branch and the `/docs` folder -> Save. The site is then at https://alit15554-hub.github.io/live-signals/ . Without
`server.js` the page talks to Binance directly from your browser (the source label reads "browser direct").

```
node server.js          # live data (needs internet access to Binance), http://localhost:3000
npm test
```

**Binance spot data routes** (`docs/binance.js`, no API key)
1. Server REST proxy: tries `data-api.binance.vision`, `api.binance.com`, `api-gcp`, `api1`-`api4` in turn and
   remembers the one that worked.
2. Browser direct: if the server can't reach Binance, the page fetches the same klines itself (your browser may
   be allowed where the server isn't). The source pill then says "(browser direct)".
3. WebSocket, tick by tick: `@trade` (every individual trade, millisecond timestamps) and `@bookTicker` (live
   best bid/ask) from `data-stream.binance.vision`, then `stream.binance.com`, auto-reconnecting. Every tick updates
   memory immediately and the screen repaints once per animation frame. Open signals are checked on every trade and
   close the instant a trade prints through the stop or target (marked "tick" in history). The header shows
   ticks/second and how many ms behind the exchange you are.
Signals themselves still use closed candles only.

**15m chart only.** `ENABLED_TF` in `server.js` selects the timeframe(s); history for 15m is 6 pages (~62 days, 5999
candles) because 1000 candles (~10 days) let a lucky strategy pass. On those ~62 days of real Binance data all 10
strategies lost money out of sample, so on 15m the app currently qualifies nothing and emits no signals.
(Set `ENABLED_TF = ['15m','1h','4h','1d']` to bring the other timeframes back; 4h had 4 qualified strategies.)

**Real, live, not late (`docs/live.js`)** — there is no demo or synthetic mode in the app.
- Time is Binance's server clock (offset measured at start, re-measured every 5 min), not your PC's.
- Right after each candle closes, that timeframe is re-fetched (retrying for ~6 s); candle data older than the newest
  closed bar is flagged late and its markets produce no signals.
- Signals are only created while the tick stream is live (a quote within 5 s) and the clock is verified; otherwise the
  page shows "NOT LIVE — signals are paused".
- A signal must be entered within 10% of the timeframe (60 s – 5 min) after its candle closes, at the live ask (long) /
  bid (short), and only if that price is within 0.25R of the signal price and not through the stop. Anything else is
  listed as "refused" and never counted, so the record cannot be flattered by fills you could not have got.
- Synthetic candles exist only in `test/helpers.js` for unit tests.

**How it works**
- `server.js` serves the page and proxies candles from Binance public market data (up to 1000 candles per market/timeframe, no API key). No dependencies.
- `docs/engine.js` has indicators, 10 fixed-rule strategies (Zone Reversal, Trend Pullback, Volume Breakout,
  Bollinger Reversion, RSI Exhaustion, EMA Cross, Squeeze Breakout, MACD Pullback, Donchian 55, EMA Bounce — textbook
  rules, parameters not tuned), a backtester (0.1% fee/side, 0.05% slippage, stop-before-target in the same candle,
  48-bar max hold) and the qualification gate.
- Gate (per strategy x timeframe, pooled across all 8 coins, judged on the unseen last 40% of history): >= 30
  out-of-sample trades, expectancy >= +0.20R, profit factor >= 1.3, earlier (in-sample) expectancy >= +0.10R, traded on
  >= 4 coins and >= 60% of those coins profitable. On pure random-walk data this gate passed 0 of 400 tests; on real
  Binance data (Dec 2026) 6 of 40 pass (see below). Strategies with no edge (e.g. Zone Reversal, MACD Pullback, EMA
  Bounce measured negative) simply never qualify.
- Fresh signals from qualified strategies are logged in your browser (localStorage) and resolved against later
  candles. A strategy is auto-paused after 8 closed live trades with negative expectancy.

**Limits:** the 8 coins are highly correlated, so pooled trades are fewer independent bets than they look, and I chose the gate
after seeing the data, so the scoreboard flatters. Real passes were mostly on 4h. no strategy wins every trade. Backtests can overfit and scanning many market/timeframe combos yields
some lucky passes, so trust the live record, not the scoreboard. Only closed candles are used. Not financial advice.
