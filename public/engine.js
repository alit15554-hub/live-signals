/* Signal engine: indicators, strategies, cost-aware backtester, walk-forward qualification.
 * UMD: works in the browser (window.Engine) and in Node (require). No look-ahead: signal[i]
 * only uses candles 0..i. Candle = {t,o,h,l,c,v}, oldest first. */
(function (root) {
  'use strict';
  const E = {};

  // ---------- indicators ----------
  function ema(a, n) {
    const out = new Array(a.length).fill(NaN), k = 2 / (n + 1);
    let prev = 0;
    for (let i = 0; i < a.length; i++) {
      if (i === n - 1) { let s = 0; for (let j = 0; j < n; j++) s += a[j]; prev = s / n; out[i] = prev; }
      else if (i >= n) { prev = a[i] * k + prev * (1 - k); out[i] = prev; }
    }
    return out;
  }
  function sma(a, n) {
    const out = new Array(a.length).fill(NaN); let s = 0;
    for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
    return out;
  }
  function rsi(c, n) {
    const out = new Array(c.length).fill(NaN); let g = 0, l = 0;
    for (let i = 1; i < c.length; i++) {
      const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } }
      else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    }
    return out;
  }
  function atr(c, n) {
    const out = new Array(c.length).fill(NaN); let prev = 0;
    for (let i = 1; i < c.length; i++) {
      const tr = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
      if (i < n) prev += tr;
      else if (i === n) { prev = (prev + tr) / n; out[i] = prev; }
      else { prev = (prev * (n - 1) + tr) / n; out[i] = prev; }
    }
    return out;
  }
  function indicators(c) {
    const close = c.map(x => x.c);
    return { ema50: ema(close, 50), ema200: ema(close, 200), rsi: rsi(close, 14), atr: atr(c, 14), vol: sma(c.map(x => x.v), 20) };
  }

  // ---------- strategies: (candles, ind) -> array of null | {side, sl, tpR} ----------
  const PIVOT = 8;
  function candleConfirm(c, i, side, wick) {
    const x = c[i], p = c[i - 1];
    const body = Math.max(Math.abs(x.c - x.o), 1e-12);
    if (side === 'long') {
      const engulf = x.c > x.o && p.c < p.o && x.c >= p.o && x.o <= p.c;
      const rej = x.c > x.o && (Math.min(x.o, x.c) - x.l) >= body * wick;
      return engulf || rej;
    }
    const engulf = x.c < x.o && p.c > p.o && x.c <= p.o && x.o >= p.c;
    const rej = x.c < x.o && (x.h - Math.max(x.o, x.c)) >= body * wick;
    return engulf || rej;
  }

  // Reversal zones from confirmed pivots (same idea as the RZI Pine indicator) + candle confirmation.
  function zoneReversal(c, ind) {
    const sigs = new Array(c.length).fill(null), zones = [];
    for (let i = 2 * PIVOT; i < c.length; i++) {
      const j = i - PIVOT; // pivot candidate, confirmed only now (uses PIVOT bars after it)
      let isLow = true, isHigh = true;
      for (let k = j - PIVOT; k <= j + PIVOT; k++) {
        if (k === j) continue;
        if (c[k].l <= c[j].l) isLow = false;
        if (c[k].h >= c[j].h) isHigh = false;
      }
      if (isLow) zones.push({ side: 'long', top: Math.max(c[j].o, c[j].c), bot: c[j].l, born: i, dead: false });
      if (isHigh) zones.push({ side: 'short', top: c[j].h, bot: Math.min(c[j].o, c[j].c), born: i, dead: false });
      const a = ind.atr[i];
      for (const z of zones) {
        if (z.dead || i <= z.born || !(z.top > z.bot)) continue;
        if (z.side === 'long' && c[i].c < z.bot) { z.dead = true; continue; }
        if (z.side === 'short' && c[i].c > z.top) { z.dead = true; continue; }
        const touch = c[i].l <= z.top && c[i].h >= z.bot;
        if (!touch || sigs[i] || !(a > 0) || !candleConfirm(c, i, z.side, 1.5)) continue;
        const sl = z.side === 'long' ? z.bot - 0.1 * a : z.top + 0.1 * a;
        const risk = Math.abs(c[i].c - sl);
        if (risk < 0.3 * a || risk > 3 * a) continue;
        sigs[i] = { side: z.side, sl, tpR: 2 };
        z.dead = true; // one signal per zone
      }
      if (zones.length > 40) zones.splice(0, zones.length - 40);
    }
    return sigs;
  }

  // Trade with the 50/200 EMA trend, enter when RSI recovers through 40 (long) / 60 (short).
  function trendPullback(c, ind) {
    const sigs = new Array(c.length).fill(null);
    for (let i = 201; i < c.length; i++) {
      const a = ind.atr[i], r = ind.rsi[i], r0 = ind.rsi[i - 1];
      if (!(a > 0) || isNaN(ind.ema200[i])) continue;
      if (ind.ema50[i] > ind.ema200[i] && c[i].c > ind.ema200[i] && r0 < 40 && r >= 40 && c[i].c > c[i].o)
        sigs[i] = { side: 'long', sl: c[i].c - 1.5 * a, tpR: 2 };
      else if (ind.ema50[i] < ind.ema200[i] && c[i].c < ind.ema200[i] && r0 > 60 && r <= 60 && c[i].c < c[i].o)
        sigs[i] = { side: 'short', sl: c[i].c + 1.5 * a, tpR: 2 };
    }
    return sigs;
  }

  // 20-bar Donchian breakout on 1.5x volume, in the direction of the 200 EMA.
  function breakout(c, ind) {
    const sigs = new Array(c.length).fill(null);
    for (let i = 201; i < c.length; i++) {
      const a = ind.atr[i];
      if (!(a > 0) || !(ind.vol[i] > 0) || c[i].v < 1.5 * ind.vol[i]) continue;
      let hh = -Infinity, ll = Infinity;
      for (let k = i - 20; k < i; k++) { hh = Math.max(hh, c[k].h); ll = Math.min(ll, c[k].l); }
      if (c[i].c > hh && c[i].c > ind.ema200[i]) sigs[i] = { side: 'long', sl: c[i].c - 2 * a, tpR: 2.5 };
      else if (c[i].c < ll && c[i].c < ind.ema200[i]) sigs[i] = { side: 'short', sl: c[i].c + 2 * a, tpR: 2.5 };
    }
    return sigs;
  }

  const STRATEGIES = {
    zone: { name: 'Zone Reversal', run: zoneReversal },
    trend: { name: 'Trend Pullback', run: trendPullback },
    breakout: { name: 'Volume Breakout', run: breakout },
  };

  // ---------- trade simulation (shared by backtest and live ledger) ----------
  const COSTS = { fee: 0.001, slip: 0.0005, maxHold: 48 }; // 0.1% per side, 0.05% slippage

  // Net result in R (1R = initial risk) after fees on both sides.
  function rMultiple(entry, exit, dir, sl, fee) {
    return (dir * (exit - entry) - (fee == null ? COSTS.fee : fee) * (entry + exit)) / (dir * (entry - sl));
  }

  // Walks candles from index k0 with a filled entry. Stop is checked before target in the same
  // candle (pessimistic). Returns {status:'open'} if no exit yet.
  function simulate(c, k0, entry, dir, sl, tpR, o) {
    o = Object.assign({}, COSTS, o);
    const risk = dir * (entry - sl);
    if (!(risk > 0)) return { status: 'invalid' };
    const tp = entry + dir * risk * tpR;
    const last = Math.min(c.length - 1, k0 + o.maxHold - 1);
    for (let k = k0; k <= last; k++) {
      const hitSL = dir > 0 ? c[k].l <= sl : c[k].h >= sl;
      const hitTP = dir > 0 ? c[k].h >= tp : c[k].l <= tp;
      let exit = null, status = null;
      if (hitSL) { exit = sl - dir * o.slip * entry; status = 'sl'; }
      else if (hitTP) { exit = tp; status = 'tp'; }
      else if (k === k0 + o.maxHold - 1) { exit = c[k].c; status = 'timeout'; }
      if (status) {
        return { status, exitIdx: k, exit, R: rMultiple(entry, exit, dir, sl, o.fee) };
      }
    }
    return { status: 'open' };
  }

  function backtest(c, sigs, from, to, o) {
    o = Object.assign({}, COSTS, o);
    const trades = []; let i = from;
    while (i < to - 1) {
      const s = sigs[i];
      if (!s) { i++; continue; }
      const dir = s.side === 'long' ? 1 : -1, e = i + 1;
      const entry = c[e].o * (1 + dir * o.slip);
      const r = simulate(c, e, entry, dir, s.sl, s.tpR, o);
      if (r.status === 'invalid') { i++; continue; }
      if (r.status === 'open') break; // trade not finished inside data: ignore
      trades.push({ i, side: s.side, R: r.R, status: r.status, t: c[e].t });
      i = r.exitIdx + 1;
    }
    return trades;
  }

  function stats(trades) {
    const n = trades.length;
    let sum = 0, gw = 0, gl = 0, wins = 0, peak = 0, eq = 0, dd = 0;
    for (const t of trades) {
      sum += t.R; eq += t.R; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq);
      if (t.R > 0) { wins++; gw += t.R; } else gl += -t.R;
    }
    return { trades: n, winRate: n ? wins / n : 0, expR: n ? sum / n : 0, totalR: sum,
      pf: gl === 0 ? (gw > 0 ? 99 : 0) : gw / gl, maxDD: dd };
  }

  // Walk-forward check: fixed rules (no parameter fitting), judged on the unseen last 40%.
  const GATE = { minOosTrades: 10, minOosExpR: 0.15, minOosPF: 1.3, minIsExpR: 0, maxDD: 8 };
  function qualify(c, stratKey, ind) {
    ind = ind || indicators(c);
    const sigs = STRATEGIES[stratKey].run(c, ind);
    const split = Math.floor(c.length * 0.6), warm = 210;
    const is = stats(backtest(c, sigs, warm, split));
    const oos = stats(backtest(c, sigs, split, c.length));
    const all = stats(backtest(c, sigs, warm, c.length));
    const fails = [];
    if (oos.trades < GATE.minOosTrades) fails.push('only ' + oos.trades + ' out-of-sample trades');
    if (oos.expR < GATE.minOosExpR) fails.push('out-of-sample expectancy ' + oos.expR.toFixed(2) + 'R');
    if (oos.pf < GATE.minOosPF) fails.push('out-of-sample profit factor ' + oos.pf.toFixed(2));
    if (is.expR <= GATE.minIsExpR) fails.push('in-sample not profitable');
    if (all.maxDD > GATE.maxDD) fails.push('drawdown ' + all.maxDD.toFixed(1) + 'R');
    return { sigs, is, oos, all, qualified: fails.length === 0, fails };
  }

  Object.assign(E, { ema, sma, rsi, atr, indicators, STRATEGIES, COSTS, GATE, simulate, rMultiple, backtest, stats, qualify });
  if (typeof module !== 'undefined' && module.exports) module.exports = E; else root.Engine = E;
})(typeof self !== 'undefined' ? self : this);
