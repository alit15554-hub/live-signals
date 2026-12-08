const test = require('node:test');
const assert = require('node:assert');
const E = require('../public/engine.js');
const { synth } = require('./helpers.js');

const flat = (n, p = 100) => Array.from({ length: n }, (_, i) => ({ t: i * 3600000, o: p, h: p + 1, l: p - 1, c: p, v: 10 }));

test('simulate: stop is hit before target in the same candle', () => {
  const c = flat(5); c[2] = { t: 0, o: 100, h: 130, l: 90, c: 100, v: 1 };
  const r = E.simulate(c, 2, 100, 1, 95, 2, { fee: 0, slip: 0 });
  assert.equal(r.status, 'sl'); assert.ok(Math.abs(r.R + 1) < 1e-9);
});
test('simulate: target pays tpR minus costs', () => {
  const c = flat(5); c[2] = { t: 0, o: 100, h: 111, l: 99, c: 110, v: 1 };
  const r = E.simulate(c, 2, 100, 1, 95, 2, { fee: 0.001, slip: 0 });
  assert.equal(r.status, 'tp');
  assert.ok(Math.abs(r.R - (2 - 0.001 * 210 / 5)) < 1e-9);
});
test('simulate: short side mirrors long', () => {
  const c = flat(5); c[2] = { t: 0, o: 100, h: 101, l: 89, c: 90, v: 1 };
  const r = E.simulate(c, 2, 100, -1, 105, 2, { fee: 0, slip: 0 });
  assert.equal(r.status, 'tp'); assert.ok(Math.abs(r.R - 2) < 1e-9);
});
test('simulate: unfinished trade stays open', () => {
  assert.equal(E.simulate(flat(5), 2, 100, 1, 95, 2).status, 'open');
});
test('indicators are finite after warmup', () => {
  const c = synth('BTC', '1h', 400, 1), ind = E.indicators(c);
  for (const k of ['ema50', 'ema200', 'rsi', 'atr', 'vol']) assert.ok(isFinite(ind[k][399]), k);
  assert.ok(ind.rsi[399] >= 0 && ind.rsi[399] <= 100);
});
test('no look-ahead: signals on truncated data equal signals on full data', () => {
  const c = synth('ETH', '1h', 900, 7);
  for (const key of Object.keys(E.STRATEGIES)) {
    const full = E.STRATEGIES[key].run(c, E.indicators(c));
    const cut = c.slice(0, 700), part = E.STRATEGIES[key].run(cut, E.indicators(cut));
    for (let i = 0; i < 700; i++) assert.deepStrictEqual(part[i], full[i], key + ' bar ' + i);
  }
});
test('strategies produce signals and qualify() returns coherent stats', () => {
  const c = synth('SOL', '1h', 1000, 3);
  let total = 0;
  for (const key of Object.keys(E.STRATEGIES)) {
    const q = E.qualify(c, key); total += q.all.trades;
    assert.equal(q.qualified, q.fails.length === 0);
  }
  assert.ok(total > 0, 'expected some trades');
});
test('pure random walk should not systematically qualify', () => {
  let qualified = 0, tested = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const c = synth('X' + seed, '1h', 1000, seed, true); // driftless noise
    for (const key of Object.keys(E.STRATEGIES)) { tested++; if (E.qualify(c, key).qualified) qualified++; }
  }
  console.log('  noise false-positive rate: ' + qualified + '/' + tested);
  assert.ok(qualified / tested < 0.15);
});

test('server parses Binance klines and reports a clear error when unreachable', async () => {
  const { fetchCandles } = require('../server.js'), real = global.fetch;
  global.fetch = async url => ({ ok: true, json: async () => [[1700000000000, '10', '12', '9', '11', '100', 0], [1700003600000, '11', '13', '10', '12', '50', 0]], url });
  const r = await fetchCandles('BTC', '1h');
  assert.equal(r.source, 'Binance spot'); assert.deepStrictEqual(r.candles[1], { t: 1700003600000, o: 11, h: 13, l: 10, c: 12, v: 50 });
  global.fetch = async () => ({ ok: false, status: 451 });
  await assert.rejects(fetchCandles('BTC', '1h'), /HTTP 451/);
  global.fetch = real;
});

test('binance.js: rotates mirrors, remembers the working one, reports all errors', async () => {
  const B = require('../public/binance.js'), seen = [];
  const rows = [[1, '1', '2', '0.5', '1.5', '9']];
  const ok = host => async url => { seen.push(new URL(url).origin); return url.startsWith(host) ? { ok: true, json: async () => rows } : { ok: false, status: 451 }; };
  const r = await B.fetchKlines(ok('https://api2.binance.com'), 'ETH', '1h');
  assert.equal(r.host, 'api2.binance.com'); assert.equal(r.candles[0].c, 1.5);
  seen.length = 0; await B.fetchKlines(ok('https://api2.binance.com'), 'ETH', '1h');
  assert.equal(seen[0], 'https://api2.binance.com', 'starts from last working host');
  await assert.rejects(B.fetchKlines(async () => ({ ok: false, status: 451 }), 'ETH', '1h'), e => (e.message.match(/HTTP 451/g) || []).length === B.REST_HOSTS.length);
});
test('binance.js: tick stream subscribes to trade+bookTicker, parses ms trades, rotates host on failure', async () => {
  const B = require('../public/binance.js'), urls = [];
  class FakeWS { constructor(u) { urls.push(u); setTimeout(() => this.onclose && this.onclose(), 0); } close() {} }
  const h = B.streamTicks(FakeWS, ['BTC', 'ETH'], () => {}, () => {});
  await new Promise(r => setTimeout(r, 3200)); h.close();
  assert.ok(urls.length >= 2 && urls[0] !== urls[1]);
  assert.ok(urls[0].includes('btcusdt@trade/btcusdt@bookTicker/ethusdt@trade/ethusdt@bookTicker'));
  const ws = [], trades = [], books = []; class W2 { constructor() { ws.push(this); } close() {} }
  const h2 = B.streamTicks(W2, ['BTC'], t => trades.push(t), b => books.push(b));
  ws[0].onmessage({ data: JSON.stringify({ stream: 'btcusdt@trade', data: { e: 'trade', E: 1700000000123, s: 'BTCUSDT', t: 1, p: '47000.50', q: '0.012', T: 1700000000120, m: true } }) });
  ws[0].onmessage({ data: JSON.stringify({ stream: 'btcusdt@bookTicker', data: { u: 5, s: 'BTCUSDT', b: '47000.4', B: '1', a: '47000.6', A: '2' } }) });
  h2.close();
  assert.ok(trades[0].at > 0); delete trades[0].at; assert.deepStrictEqual(trades[0], { symbol: 'BTC', price: 47000.5, qty: 0.012, time: 1700000000120, sell: true });
  assert.ok(books[0].at > 0); delete books[0].at; assert.deepStrictEqual(books[0], { symbol: 'BTC', bid: 47000.4, ask: 47000.6 });
});
test('rMultiple matches simulate() accounting', () => {
  assert.ok(Math.abs(E.rMultiple(100, 110, 1, 95, 0) - 2) < 1e-9);
  assert.ok(Math.abs(E.rMultiple(100, 90, -1, 105, 0) - 2) < 1e-9);
  assert.ok(Math.abs(E.rMultiple(100, 95, 1, 95, 0.001) - (-1 - 0.195 / 5)) < 1e-9);
});

test('live.js: late signals, stale feeds, vanished entries are refused', () => {
  const L = require('../public/live.js'), H = 36e5, now = 10 * H + 20000, book = { bid: 100, ask: 100.1, at: 1000 };
  const base = { sig: { side: 'long', sl: 98, tpR: 2 }, sigPx: 100, barClose: 10 * H, now, book, localNow: 2000, tfMs: H };
  assert.equal(L.decide(base).action, 'enter'); assert.equal(L.decide(base).fill, 100.1);
  assert.match(L.decide({ ...base, now: 10 * H + 400000 }).reason, /late/);
  assert.equal(L.decide({ ...base, localNow: 9000 }).action, 'wait');          // quote 8s old
  assert.match(L.decide({ ...base, book: { bid: 101, ask: 101, at: 1000 } }).reason, /moved/);   // 1R away on 2 risk? 0.5R
  assert.match(L.decide({ ...base, book: { bid: 97, ask: 97.1, at: 1000 } }).reason, /stop/);
  const short = { ...base, sig: { side: 'short', sl: 102, tpR: 2 } };
  assert.equal(L.decide(short).fill, 100);                                       // short fills at the bid
  assert.equal(L.signalMaxAge(9e5), 90000); assert.equal(L.signalMaxAge(864e5), 300000);
});
test('live.js: candle freshness uses exchange time and a 3s publish grace', () => {
  const L = require('../public/live.js'), H = 36e5, mk = t => [{ t }];
  assert.equal(L.candlesFresh(mk(9 * H), 10 * H + 5000, H).fresh, true);         // newest closed bar present
  assert.equal(L.candlesFresh(mk(8 * H), 10 * H + 1000, H).fresh, true);         // just closed, in grace
  assert.equal(L.candlesFresh(mk(8 * H), 10 * H + 8000, H).fresh, false);        // missing past grace = late feed
  assert.equal(L.candlesFresh(mk(5 * H), 10 * H + 8000, H).fresh, false);
});

test('pooled gate: noise coins do not qualify; sigsList lines up with series', () => {
  const series = Array.from({ length: 8 }, (_, i) => synth('N' + i, '1h', 1000, 500 + i, true)); let passes = 0;
  for (const k of Object.keys(E.STRATEGIES)) { const q = E.qualifyPooled(series, k); assert.equal(q.sigsList.length, 8); assert.equal(q.sigsList[0].length, 1000); assert.equal(q.qualified, q.fails.length === 0); if (q.qualified) passes++; }
  assert.equal(passes, 0);
});
test('pooled gate rejects a strategy that works on one coin only', () => {
  const series = [synth('A', '1h', 1000, 1)]; // a single coin can never satisfy minCoins
  assert.ok(E.qualifyPooled(series, 'breakout').fails.some(f => /coins/.test(f)));
});

test('binance.js: deep history pages backwards with endTime and merges oldest->newest', async () => {
  const B = require('../public/binance.js'), calls = [];
  const page = (from, n) => Array.from({ length: n }, (_, i) => [from + i, '1', '1', '1', '1', '1']);
  const fetchImpl = async url => { const u = new URL(url), end = u.searchParams.get('endTime'); calls.push(end);
    const hi = end ? +end : 5000, rows = page(hi - 999, 1000); return { ok: true, json: async () => rows }; };
  const r = await B.fetchKlinesDeep(fetchImpl, 'BTC', '15m', 3);
  assert.equal(r.candles.length, 3000); assert.equal(calls[0], undefined); assert.equal(calls[1], String(5000 - 999 - 1));
  for (let i = 1; i < r.candles.length; i++) assert.ok(r.candles[i].t > r.candles[i - 1].t);
});
