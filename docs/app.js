(() => {
  const E = window.Engine, L = window.Live, B = window.Binance, $ = id => document.getElementById(id);
  const LS = 'live-signals-ledger-v1', PAUSE_AFTER = 8; // pause a strategy after 8 closed live trades with expectancy < 0
  const TFMS = { '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
  const fmt = p => p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(3) : p.toFixed(5);
  const R = x => (x >= 0 ? '+' : '') + x.toFixed(2) + 'R';
  const load = () => { try { return JSON.parse(localStorage.getItem(LS)) || []; } catch { return []; } };
  const save = l => localStorage.setItem(LS, JSON.stringify(l));
  let cfg, results = [], sources = new Set(), failures = [], showAll = false;
  let clockOffset = 0, clockOk = false, wsLive = false, staticMode = false; // staticMode: no server (e.g. GitHub Pages), browser talks to Binance directly
  const DEFAULT_CFG = { symbols: ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX'], timeframes: ['15m'], pages: { '15m': 6 } };
  const skipped = new Map(); // id -> reason, signals we refused to enter (late / price ran / stale)
  const serverNow = () => Date.now() + clockOffset; // Binance exchange time

  async function j(url) { const r = await fetch(url); const b = await r.json(); if (!r.ok) throw new Error(b.error || r.status); return b; }

  // ---- clock: align to Binance server time (lowest round-trip of 3 samples) ----
  async function syncClock() {
    let best = null;
    for (let i = 0; i < 3; i++) {
      try {
        const t0 = Date.now(); let st;
        try { if (staticMode) throw 0; st = (await j('/api/time')).serverTime; } catch { st = await B.fetchServerTime((u, o) => fetch(u, o)); }
        const t1 = Date.now(), rtt = t1 - t0, off = st + rtt / 2 - t1;
        if (!best || rtt < best.rtt) best = { rtt, off };
      } catch (e) { /* try again */ }
    }
    if (best) { clockOffset = best.off; clockOk = true; }
  }

  // ---- candles: ask our server first; if it can't reach Binance, fetch straight from Binance in this browser ----
  async function candles(sym, tf, pages) {
    try { if (staticMode) throw new Error('no server'); return await j(`/api/candles?symbol=${sym}&tf=${tf}&pages=${pages || 1}`); }
    catch (serverErr) {
      try { const d = await B.fetchKlinesDeep((u, o) => fetch(u, o), sym, tf, pages || 1, 6000); d.source += ' (browser direct)'; return d; }
      catch (e) { throw new Error('server: ' + serverErr.message + ' / browser: ' + e.message); }
    }
  }

  // Refresh one timeframe for all symbols. Candles must be fully closed and up to date (exchange time).
  // Qualification is per strategy x timeframe, pooled across all coins (see Engine.qualifyPooled).
  // Long history matters: 1000 candles of 15m is only ~10 days, where lucky strategies pass. Keep ~60 days and merge new bars in.
  const hist = {};
  async function getSeries(s, tf) {
    const key = s + '|' + tf, pages = (cfg.pages || {})[tf] || 1, d = await candles(s, tf, hist[key] ? 1 : pages);
    sources.add(d.source); let all = d.candles;
    if (hist[key] && all.length) all = hist[key].filter(x => x.t < all[0].t).concat(all);
    return (hist[key] = all.slice(-1000 * pages));
  }
  let pools = [];
  async function refreshTf(tf, retries) {
    const got = []; failures = failures.filter(f => !f.includes(' ' + tf + ':'));
    await Promise.all(cfg.symbols.map(async s => {
      try {
        let d, fr;
        for (let k = 0; k <= (retries || 0); k++) { // right after a close Binance may need a moment: retry
          d = await getSeries(s, tf);
          fr = L.candlesFresh(d.filter(x => x.t + TFMS[tf] <= serverNow()), serverNow(), TFMS[tf]);
          if (fr.fresh) break; await new Promise(r => setTimeout(r, 1000));
        }
        const c = d.filter(x => x.t + TFMS[tf] <= serverNow());
        if (c.length < 300) throw new Error('only ' + c.length + ' candles');
        got.push({ symbol: s, c, fresh: L.candlesFresh(c, serverNow(), TFMS[tf]).fresh });
      } catch (e) { failures.push(`${s} ${tf}: ${e.message}`); }
    }));
    const out = [], inds = got.map(x => E.indicators(x.c));
    pools = pools.filter(p => p.tf !== tf);
    for (const key of Object.keys(E.STRATEGIES)) {
      const pool = E.qualifyPooled(got.map(x => x.c), key, inds); pools.push({ tf, key, pool });
      got.forEach((x, n) => out.push({ symbol: x.symbol, tf, key, c: x.c, fresh: x.fresh, q: { qualified: pool.qualified, fails: pool.fails, sigs: pool.sigsList[n], oos: pool.oos } }));
    }
    results = results.filter(r => r.tf !== tf).concat(out);
  }

  // ---- tick by tick: every trade updates memory immediately; the screen repaints once per frame ----
  const tk = {}; let dirty = false, openList = [], tickCount = 0, lastRate = performance.now(), latency = 0, lastMsg = 0;
  const hms = ms => { const d = new Date(ms); return d.toLocaleTimeString([], { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0'); };
  const px = s => (tk[s] && tk[s].price) || null;
  function onTrade(t) {
    const o = tk[t.symbol] || (tk[t.symbol] = {});
    o.dir = o.price == null ? 0 : Math.sign(t.price - o.price) || o.dir; o.price = t.price; o.qty = t.qty; o.time = t.time; o.sell = t.sell; o.tradeAt = t.at;
    tickCount++; latency = serverNow() - t.time; lastMsg = t.at; dirty = true;
    for (const x of openList) if (x.symbol === t.symbol) checkExit(x, t.price);
  }
  function onBook(b) { const o = tk[b.symbol] || (tk[b.symbol] = {}); o.bid = b.bid; o.ask = b.ask; o.at = b.at; lastMsg = b.at; dirty = true; }
  // Close an open signal the instant a trade prints through its stop or target (stop wins if both at once).
  function checkExit(x, price) {
    const dir = x.side === 'long' ? 1 : -1, risk = Math.abs(x.entry - x.sl), tp = x.entry + dir * risk * x.tpR;
    const hitSL = dir > 0 ? price <= x.sl : price >= x.sl, hitTP = dir > 0 ? price >= tp : price <= tp;
    if (!hitSL && !hitTP) return;
    const ledger = load(), y = ledger.find(z => z.id === x.id); if (!y || y.status !== 'open') return;
    const entry = y.entry * (1 + dir * E.COSTS.slip), exit = hitSL ? y.sl - dir * E.COSTS.slip * entry : tp;
    y.status = hitSL ? 'sl' : 'tp'; y.R = E.rMultiple(entry, exit, dir, y.sl); y.exit = exit; y.exitT = serverNow(); y.byTick = true;
    save(ledger); openList = openList.filter(z => z.id !== x.id); render();
  }

  // ---- feed health: signals are only produced while everything is live and on time ----
  function health() {
    const now = Date.now(), problems = [];
    if (!window.WebSocket) problems.push('this browser has no WebSocket');
    else if (!wsLive) problems.push('price stream not connected');
    else if (now - lastMsg > L.TICK_MAX_AGE) problems.push(`no tick for ${Math.round((now - lastMsg) / 1000)}s`);
    if (!clockOk) problems.push('could not read Binance server time');
    else if (Math.abs(clockOffset) > 2000) problems.push(`your clock is ${Math.round(clockOffset / 1000)}s off Binance (corrected automatically)`);
    const late = results.filter(r => !r.fresh && r.key === Object.keys(E.STRATEGIES)[0]).map(r => r.symbol + ' ' + r.tf);
    if (late.length) problems.push('late candle data: ' + late.slice(0, 4).join(', ') + (late.length > 4 ? '…' : ''));
    const fatal = !window.WebSocket || !wsLive || now - lastMsg > L.TICK_MAX_AGE || !clockOk;
    return { ok: !fatal, problems };
  }

  // ---- signal detection on the freshly closed candle, entered at the LIVE quote or refused ----
  function detect() {
    const h = health(); if (!h.ok) return;
    const ledger = load(), have = new Set(ledger.map(x => x.id)), paused = pausedSet(ledger), now = serverNow(); let changed = false;
    for (const r of results) {
      if (!r.q.qualified || paused.has(r.key) || !r.fresh) continue;
      const n = r.c.length, s = r.q.sigs[n - 1]; if (!s) continue;
      const id = [r.symbol, r.tf, r.key, r.c[n - 1].t].join('|'); if (have.has(id) || skipped.has(id)) continue;
      const d = L.decide({ sig: s, sigPx: r.c[n - 1].c, barClose: r.c[n - 1].t + TFMS[r.tf], now, book: tk[r.symbol], localNow: Date.now(), tfMs: TFMS[r.tf] });
      if (d.action === 'wait') continue;
      if (d.action === 'skip') { skipped.set(id, { symbol: r.symbol, tf: r.tf, key: r.key, side: s.side, reason: d.reason, at: now }); changed = true; continue; }
      ledger.push({ id, symbol: r.symbol, tf: r.tf, key: r.key, side: s.side, entry: d.fill, sigPx: r.c[n - 1].c, sl: s.sl, tpR: s.tpR, t: r.c[n - 1].t, fillT: now, status: 'open' });
      have.add(id); changed = true;
    }
    if (changed) { save(ledger); render(); }
  }

  // Resolve open signals against candles (covers time the page was closed). Pessimistic for the candle the
  // entry happened in: a stop touch counts, a target touch does not.
  function resolveByCandles() {
    const ledger = load(); let changed = false;
    for (const x of ledger) {
      if (x.status !== 'open') continue;
      const r = results.find(y => y.symbol === x.symbol && y.tf === x.tf && y.key === x.key); if (!r) continue;
      const dir = x.side === 'long' ? 1 : -1, entry = x.entry * (1 + dir * E.COSTS.slip), ms = TFMS[x.tf];
      const k0 = r.c.findIndex(b => b.t + ms > (x.fillT || x.t + ms)); if (k0 < 0) continue;
      const own = r.c[k0], partial = own.t < (x.fillT || 0) && !x.byTick;
      let res;
      if (partial && (dir > 0 ? own.l <= x.sl : own.h >= x.sl)) res = { status: 'sl', exitIdx: k0, exit: x.sl - dir * E.COSTS.slip * entry, R: E.rMultiple(entry, x.sl - dir * E.COSTS.slip * entry, dir, x.sl) };
      else res = E.simulate(r.c, partial ? k0 + 1 : k0, entry, dir, x.sl, x.tpR);
      if (res.status !== 'open' && res.status !== 'invalid') { x.status = res.status; x.R = res.R; x.exit = res.exit; x.exitT = r.c[res.exitIdx].t; changed = true; }
    }
    if (changed) save(ledger);
  }
  function pausedSet(ledger) {
    const set = new Set();
    for (const key of Object.keys(E.STRATEGIES)) {
      const done = ledger.filter(x => x.key === key && x.status !== 'open');
      if (done.length >= PAUSE_AFTER && done.reduce((a, x) => a + x.R, 0) / done.length < 0) set.add(key);
    }
    return set;
  }

  function render() {
    const ledger = load(), paused = pausedSet(ledger), h = health();
    $('src').textContent = 'data: ' + ([...sources].join(', ') || 'none');
    $('upd').textContent = 'exchange clock offset ' + Math.round(clockOffset) + ' ms';
    $('banner').innerHTML = (h.ok ? '' : `<div class="err">NOT LIVE — signals are paused: ${h.problems.join(' · ')}</div>`) +
      (h.ok && h.problems.length ? `<div class="banner">${h.problems.join(' · ')}</div>` : '') +
      (failures.length ? `<div class="err">Could not load ${failures.length} feed(s): ${failures.slice(0, 3).join(' · ')}${failures.length > 3 ? ' …' : ''}</div>` : '');

    const done = ledger.filter(x => x.status !== 'open'), st = E.stats(done.map(x => ({ R: x.R })));
    $('kpis').innerHTML = [['Closed signals', st.trades], ['Win rate', done.length ? (st.winRate * 100).toFixed(0) + '%' : '–'],
      ['Avg per trade', done.length ? R(st.expR) : '–'], ['Total', done.length ? R(st.totalR) : '–'], ['Profit factor', done.length ? st.pf.toFixed(2) : '–'],
      ['Open', ledger.length - done.length]].map(([k, v]) => `<div class="kpi"><small>${k}</small><b>${v}</b></div>`).join('');

    $('ticks').innerHTML = cfg.symbols.map(sy => `<div class="tile" data-s="${sy}"><small>${sy}/USDT</small><div class="p">waiting…</div><small class="bk"></small><small class="tr"></small></div>`).join('');
    dirty = true;
    const open = ledger.filter(x => x.status === 'open').sort((a, b) => b.t - a.t);
    openList = open;
    $('open').innerHTML = open.length ? open.map(x => {
      const r = results.find(y => y.symbol === x.symbol && y.tf === x.tf && y.key === x.key);
      const dir = x.side === 'long' ? 1 : -1, risk = Math.abs(x.entry - x.sl), tp = x.entry + dir * risk * x.tpR, q = r && r.q.oos;
      return `<div class="card ${x.side}"><div class="row"><span class="big">${x.symbol}/USDT <span class="${x.side === 'long' ? 'up' : 'dn'}">${x.side.toUpperCase()}</span></span><span class="mut">${x.tf}</span></div>
      <div class="mut">${E.STRATEGIES[x.key].name} · filled at live ${x.side === 'long' ? 'ask' : 'bid'} ${hms(x.fillT || x.t)}</div>
      <div class="lv"><div><small>Entry</small>${fmt(x.entry)}</div><div><small>Stop</small>${fmt(x.sl)}</div><div><small>Target (${x.tpR}R)</small>${fmt(tp)}</div></div>
      <div class="row"><span data-live="${x.id}" class="mut">waiting for live price…</span>
      <span class="mut">${q ? `OOS ${q.trades} trades · ${(q.winRate * 100).toFixed(0)}% win · ${R(q.expR)}` : ''}</span></div></div>`;
    }).join('') : '<div class="card empty">No open signals. A signal appears only when a qualified strategy fires on a just-closed candle AND the live quote is still within 0.25R of the signal price.</div>';

    const sk = [...skipped.values()].sort((a, b) => b.at - a.at).slice(0, 6);
    if (sk.length) $('open').innerHTML += `<div class="card" style="grid-column:1/-1"><small class="mut">REFUSED (not entered, not counted): ` + sk.map(s => `${s.symbol} ${s.tf} ${s.side} — ${s.reason}`).join(' · ') + '</small></div>';

    const sorted = pools.slice().sort((a, b) => (b.pool.qualified - a.pool.qualified) || (b.pool.oos.expR - a.pool.oos.expR));
    const rows = showAll ? sorted : sorted.slice(0, 20);
    $('toggle').textContent = showAll ? 'Show top 20' : `Show all ${sorted.length}`;
    $('board').innerHTML = '<tr><th>TF</th><th>Strategy</th><th>OOS trades</th><th>Win</th><th>Avg R</th><th>PF</th><th>Earlier avg R</th><th>Coins profitable</th><th>Status</th></tr>' +
      rows.map(({ tf, key, pool }) => { const o = pool.oos, p = paused.has(key);
        const status = p ? '<span class="dn">paused (live losing)</span>' : pool.qualified ? '<span class="up">● qualified</span>' : `<span class="mut" title="${pool.fails.join('; ')}">not qualified</span>`;
        return `<tr style="${pool.qualified ? '' : 'opacity:.55'}"><td>${tf}</td><td>${E.STRATEGIES[key].name}</td><td>${o.trades}</td><td>${(o.winRate * 100).toFixed(0)}%</td><td class="${o.expR >= 0 ? 'up' : 'dn'}">${R(o.expR)}</td><td>${o.pf.toFixed(2)}</td><td>${R(pool.is.expR)}</td><td>${Math.round(pool.coinShare * 100)}% of ${pool.coins}</td><td>${status}</td></tr>`; }).join('');

    const hist = ledger.slice().sort((a, b) => b.t - a.t).slice(0, 60);
    $('ledger').innerHTML = hist.length ? '<tr><th>Filled</th><th>Market</th><th>Strategy</th><th>Side</th><th>Entry</th><th>Result</th></tr>' + hist.map(x =>
      `<tr><td>${hms(x.fillT || x.t)}</td><td>${x.symbol} ${x.tf}</td><td>${E.STRATEGIES[x.key].name}</td><td class="${x.side === 'long' ? 'up' : 'dn'}">${x.side}</td><td>${fmt(x.entry)}</td>
      <td>${x.status === 'open' ? '<span class="amb">open</span>' : `<b class="${x.R >= 0 ? 'up' : 'dn'}">${R(x.R)}</b> <span class="mut">${x.status}${x.byTick ? ' · tick' : ''}</span>`}</td></tr>`).join('') : '<tr><td class="empty">Nothing recorded yet. Every entry here was filled at a live quote; the record is saved in your browser.</td></tr>';
  }

  function paint() {
    requestAnimationFrame(paint); if (!dirty) return; dirty = false;
    for (const el of document.querySelectorAll('.tile[data-s]')) {
      const o = tk[el.dataset.s]; if (!o || o.price == null) continue;
      const p = el.querySelector('.p'); p.textContent = fmt(o.price); p.className = 'p ' + (o.dir > 0 ? 'flu' : o.dir < 0 ? 'fld' : '');
      el.querySelector('.bk').textContent = o.bid ? `bid ${fmt(o.bid)} · ask ${fmt(o.ask)}` : '';
      el.querySelector('.tr').textContent = `${o.sell ? 'sell' : 'buy'} ${o.qty} @ ${hms(o.time)}`;
    }
    for (const el of document.querySelectorAll('[data-live]')) {
      const x = openList.find(z => z.id === el.dataset.live), p = x && px(x.symbol); if (!p) continue;
      const dir = x.side === 'long' ? 1 : -1, cur = dir * (p - x.entry) / Math.abs(x.entry - x.sl);
      el.className = ''; el.innerHTML = `Now ${fmt(p)} <b class="${cur >= 0 ? 'up' : 'dn'}">${R(cur)}</b>`;
    }
    const now = performance.now();
    if (now - lastRate >= 1000) { $('tps').textContent = `${Math.round(tickCount * 1000 / (now - lastRate))} ticks/s · ${Math.round(latency)} ms behind`; tickCount = 0; lastRate = now; }
  }

  function startStream() {
    if (!window.WebSocket) return;
    B.streamTicks(WebSocket, cfg.symbols, onTrade, onBook, (ok, host) => { wsLive = ok; $('ws').textContent = ok ? 'ticks: live (' + host + ')' : 'ticks: reconnecting…'; render(); });
    requestAnimationFrame(paint);
  }

  // Once a second: when a candle has just closed on a timeframe, fetch it immediately (with retries); detect signals.
  let lastHealthOk = null; const doneBoundary = {};
  async function clock() {
    const now = serverNow();
    for (const tf of cfg.timeframes) {
      const b = Math.floor(now / TFMS[tf]) * TFMS[tf];
      if (doneBoundary[tf] !== b && now - b >= 1200) { doneBoundary[tf] = b; await refreshTf(tf, 6); resolveByCandles(); render(); }
    }
    detect();
    const ok = health().ok; if (ok !== lastHealthOk) { lastHealthOk = ok; render(); }
  }

  $('toggle').onclick = () => { showAll = !showAll; render(); };
  $('reset').onclick = () => { if (confirm('Clear the saved live record?')) { localStorage.removeItem(LS); skipped.clear(); render(); } };
  (async () => {
    try { cfg = await j('/api/config'); } catch { cfg = DEFAULT_CFG; staticMode = true; }
    await syncClock(); setInterval(syncClock, 300000);
    for (const tf of cfg.timeframes) { doneBoundary[tf] = Math.floor(serverNow() / TFMS[tf]) * TFMS[tf]; }
    await Promise.all(cfg.timeframes.map(tf => refreshTf(tf, 0)));
    resolveByCandles(); render(); startStream(); setInterval(clock, 1000);
  })();
})();
