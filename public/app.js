(() => {
  const E = window.Engine, $ = id => document.getElementById(id);
  const LS = 'live-signals-ledger-v1', PAUSE_AFTER = 8; // pause a strategy after 8 closed live trades with expectancy < 0
  const TFMS = { '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
  const fmt = p => p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(3) : p.toFixed(5);
  const R = x => (x >= 0 ? '+' : '') + x.toFixed(2) + 'R';
  const load = () => { try { return JSON.parse(localStorage.getItem(LS)) || []; } catch { return []; } };
  const save = l => localStorage.setItem(LS, JSON.stringify(l));
  let cfg, results = [], sources = new Set(), failures = [], showAll = false;

  // Candles: ask our server first; if it can't reach Binance, fetch straight from Binance in this browser.
  async function candles(sym, tf) {
    try { return await j(`/api/candles?symbol=${sym}&tf=${tf}`); }
    catch (serverErr) {
      if (cfg.demo) throw serverErr;
      try { const d = await window.Binance.fetchKlines((u, o) => fetch(u, o), sym, tf, 1000, 6000); d.source += ' (browser direct)'; return d; }
      catch (e) { throw new Error('server: ' + serverErr.message + ' / browser: ' + e.message); }
    }
  }
  const prices = {}; let renderTimer = null;
  function startStream() {
    if (cfg.demo || !window.WebSocket) return;
    window.Binance.streamPrices(WebSocket, cfg.symbols, (s, p) => { prices[s] = p; if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = null; render(); }, 1000); },
      (ok, host) => { $('ws').textContent = ok ? 'price stream: live (' + host + ')' : 'price stream: reconnecting…'; });
  }
  async function j(url) { const r = await fetch(url); const b = await r.json(); if (!r.ok) throw new Error(b.error || r.status); return b; }

  async function refresh() {
    failures = []; sources = new Set(); const out = [];
    const jobs = [];
    for (const s of cfg.symbols) for (const tf of cfg.timeframes) jobs.push((async () => {
      try {
        const d = await candles(s, tf); sources.add(d.source);
        const now = Date.now(), c = d.candles.filter(x => x.t + TFMS[tf] <= now); // closed candles only
        if (c.length < 300) throw new Error('only ' + c.length + ' candles');
        const ind = E.indicators(c);
        for (const key of Object.keys(E.STRATEGIES)) out.push({ symbol: s, tf, key, c, q: E.qualify(c, key, ind) });
      } catch (e) { failures.push(`${s} ${tf}: ${e.message}`); }
    })());
    await Promise.all(jobs);
    results = out; reconcile(); render();
  }

  // Add fresh signals of qualified, non-paused strategies to the ledger; resolve open ones.
  function reconcile() {
    const ledger = load(), have = new Set(ledger.map(x => x.id)), paused = pausedSet(ledger);
    for (const r of results) {
      if (!r.q.qualified || paused.has(r.key)) continue;
      const n = r.c.length;
      for (let i = n - 1; i >= n - 3; i--) { // signals from the last 3 closed candles
        const s = r.q.sigs[i]; if (!s) continue;
        const id = [r.symbol, r.tf, r.key, r.c[i].t].join('|');
        if (!have.has(id)) { have.add(id); ledger.push({ id, symbol: r.symbol, tf: r.tf, key: r.key, side: s.side, entry: r.c[i].c, sl: s.sl, tpR: s.tpR, t: r.c[i].t, status: 'open' }); }
        break;
      }
    }
    for (const x of ledger) {
      if (x.status !== 'open') continue;
      const r = results.find(y => y.symbol === x.symbol && y.tf === x.tf && y.key === x.key); if (!r) continue;
      const i = r.c.findIndex(b => b.t === x.t); if (i < 0) continue;
      const dir = x.side === 'long' ? 1 : -1, entry = x.entry * (1 + dir * E.COSTS.slip);
      const res = E.simulate(r.c, i + 1, entry, dir, x.sl, x.tpR);
      if (res.status !== 'open' && res.status !== 'invalid') { x.status = res.status; x.R = res.R; x.exit = res.exit; x.exitT = r.c[res.exitIdx].t; }
    }
    save(ledger);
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
    const ledger = load(), paused = pausedSet(ledger);
    $('src').textContent = 'data: ' + ([...sources].join(', ') || 'none');
    $('upd').textContent = 'updated ' + new Date().toLocaleTimeString();
    $('banner').innerHTML = (cfg.demo ? '<div class="banner">DEMO MODE — synthetic random data for UI testing. These are NOT real market signals.</div>' : '') +
      (failures.length ? `<div class="err">Could not load ${failures.length} feed(s): ${failures.slice(0, 3).join(' · ')}${failures.length > 3 ? ' …' : ''}</div>` : '');

    const done = ledger.filter(x => x.status !== 'open'), st = E.stats(done.map(x => ({ R: x.R })));
    $('kpis').innerHTML = [['Closed signals', st.trades], ['Win rate', done.length ? (st.winRate * 100).toFixed(0) + '%' : '–'],
      ['Avg per trade', done.length ? R(st.expR) : '–'], ['Total', done.length ? R(st.totalR) : '–'], ['Profit factor', done.length ? st.pf.toFixed(2) : '–'],
      ['Open', ledger.length - done.length]].map(([k, v]) => `<div class="kpi"><small>${k}</small><b>${v}</b></div>`).join('');

    const open = ledger.filter(x => x.status === 'open').sort((a, b) => b.t - a.t);
    $('open').innerHTML = open.length ? open.map(x => {
      const r = results.find(y => y.symbol === x.symbol && y.tf === x.tf && y.key === x.key), last = prices[x.symbol] || (r ? r.c[r.c.length - 1].c : x.entry);
      const dir = x.side === 'long' ? 1 : -1, risk = Math.abs(x.entry - x.sl), tp = x.entry + dir * risk * x.tpR, cur = dir * (last - x.entry) / risk;
      const q = r && r.q.oos;
      return `<div class="card ${x.side}"><div class="row"><span class="big">${x.symbol}/USDT <span class="${x.side === 'long' ? 'up' : 'dn'}">${x.side.toUpperCase()}</span></span><span class="mut">${x.tf}</span></div>
      <div class="mut">${E.STRATEGIES[x.key].name} · signal ${new Date(x.t + TFMS[x.tf]).toLocaleString()}</div>
      <div class="lv"><div><small>Entry</small>${fmt(x.entry)}</div><div><small>Stop</small>${fmt(x.sl)}</div><div><small>Target (${x.tpR}R)</small>${fmt(tp)}</div></div>
      <div class="row"><span>Now ${fmt(last)} <b class="${cur >= 0 ? 'up' : 'dn'}">${R(cur)}</b></span>
      <span class="mut">${q ? `OOS ${q.trades} trades · ${(q.winRate * 100).toFixed(0)}% win · ${R(q.expR)}` : ''}</span></div></div>`;
    }).join('') : '<div class="card empty">No open signals right now. Signals appear only when a qualified strategy fires on a freshly closed candle.</div>';

    const sorted = results.slice().sort((a, b) => (b.q.qualified - a.q.qualified) || (b.q.oos.expR - a.q.oos.expR));
    const rows = showAll ? sorted : sorted.slice(0, 20);
    $('toggle').textContent = showAll ? 'Show top 20' : `Show all ${sorted.length}`;
    $('board').innerHTML = '<tr><th>Market</th><th>TF</th><th>Strategy</th><th>OOS trades</th><th>Win</th><th>Avg R</th><th>PF</th><th>Max DD</th><th>Status</th></tr>' +
      rows.map(r => { const o = r.q.oos, p = paused.has(r.key);
        const status = p ? '<span class="dn">paused (live losing)</span>' : r.q.qualified ? '<span class="up">● qualified</span>' : `<span class="mut" title="${r.q.fails.join('; ')}">not qualified</span>`;
        return `<tr style="${r.q.qualified ? '' : 'opacity:.55'}"><td>${r.symbol}</td><td>${r.tf}</td><td>${E.STRATEGIES[r.key].name}</td><td>${o.trades}</td><td>${(o.winRate * 100).toFixed(0)}%</td><td class="${o.expR >= 0 ? 'up' : 'dn'}">${R(o.expR)}</td><td>${o.pf.toFixed(2)}</td><td>${r.q.all.maxDD.toFixed(1)}R</td><td>${status}</td></tr>`; }).join('');

    const hist = ledger.slice().sort((a, b) => b.t - a.t).slice(0, 60);
    $('ledger').innerHTML = hist.length ? '<tr><th>Signal time</th><th>Market</th><th>Strategy</th><th>Side</th><th>Entry</th><th>Result</th></tr>' + hist.map(x =>
      `<tr><td>${new Date(x.t + TFMS[x.tf]).toLocaleString()}</td><td>${x.symbol} ${x.tf}</td><td>${E.STRATEGIES[x.key].name}</td><td class="${x.side === 'long' ? 'up' : 'dn'}">${x.side}</td><td>${fmt(x.entry)}</td>
      <td>${x.status === 'open' ? '<span class="amb">open</span>' : `<b class="${x.R >= 0 ? 'up' : 'dn'}">${R(x.R)}</b> <span class="mut">${x.status}</span>`}</td></tr>`).join('') : '<tr><td class="empty">Nothing recorded yet. This record is saved in your browser and fills in as live signals fire and resolve.</td></tr>';
  }

  $('toggle').onclick = () => { showAll = !showAll; render(); };
  $('reset').onclick = () => { if (confirm('Clear the saved live record?')) { localStorage.removeItem(LS); reconcile(); render(); } };
  (async () => { cfg = await j('/api/config'); await refresh(); startStream(); setInterval(refresh, 60000); })();
})();
