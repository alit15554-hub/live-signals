const test = require('node:test');
const assert = require('node:assert');
const E = require('../public/engine.js');
const { synth } = require('../server.js');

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
  assert.equal(r.source, 'Binance'); assert.deepStrictEqual(r.candles[1], { t: 1700003600000, o: 11, h: 13, l: 10, c: 12, v: 50 });
  global.fetch = async () => ({ ok: false, status: 451 });
  await assert.rejects(fetchCandles('BTC', '1h'), /HTTP 451/);
  global.fetch = real;
});
