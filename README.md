# Live Signals

Crypto signals dashboard that only shows signals from strategies that have passed a cost-aware,
walk-forward backtest, and keeps an honest forward-tested record of every signal it emits.

```
node server.js          # live data (needs internet access to Binance), http://localhost:3000
node server.js --demo   # synthetic data, UI testing only
npm test
```

**Binance spot data routes** (`public/binance.js`, no API key)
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

**How it works**
- `server.js` serves the page and proxies candles from Binance public market data (up to 1000 candles per market/timeframe, no API key). No dependencies.
- `public/engine.js` has indicators, three fixed-rule strategies (Zone Reversal from the RZI Pine indicator,
  Trend Pullback, Volume Breakout), a backtester (0.1% fee/side, 0.05% slippage, stop-before-target in the same
  candle, 48-bar max hold), and the qualification gate.
- Gate: out-of-sample (last 40% of history) >= 10 trades, expectancy >= +0.15R, profit factor >= 1.3, in-sample
  profitable, max drawdown <= 8R. Rules are fixed, not optimised, to limit overfitting.
- Fresh signals from qualified strategies are logged in your browser (localStorage) and resolved against later
  candles. A strategy is auto-paused after 8 closed live trades with negative expectancy.

**Limits:** no strategy wins every trade. Backtests can overfit and scanning many market/timeframe combos yields
some lucky passes, so trust the live record, not the scoreboard. Only closed candles are used. Not financial advice.
