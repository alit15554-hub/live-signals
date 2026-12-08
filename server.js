// Zero-dependency server: serves /public and proxies live candles (Binance -> Crypto.com fallback).
// Usage: node server.js [--demo]   (PORT env optional). --demo serves SYNTHETIC data for UI testing only.
const http = require('http'), fs = require('fs'), path = require('path');
const TF = { '15m': { bin: '15m', cdc: '15m', ms: 9e5 }, '1h': { bin: '1h', cdc: '1h', ms: 36e5 },
  '4h': { bin: '4h', cdc: '4h', ms: 144e5 }, '1d': { bin: '1d', cdc: '1D', ms: 864e5 } };
const SYMBOLS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX'];

// ---- seeded synthetic candles (demo + tests only) ----
function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function synth(symbol, tf, n, seed, noiseOnly) {
  let h = 0; for (const ch of symbol + tf) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const r = rng((seed || 1) * 7919 + h), ms = (TF[tf] || TF['1h']).ms, now = Math.floor(Date.now() / ms) * ms;
  let p = 50 + r() * 500, trend = 0; const out = [];
  for (let i = 0; i < n; i++) {
    if (i % 120 === 0) trend = noiseOnly ? 0 : (r() - 0.5) * 0.0016;
    const vol = 0.006 * (0.6 + r()), o = p, c = o * (1 + trend + (r() - 0.5) * 2 * vol);
    const hi = Math.max(o, c) * (1 + r() * vol * 0.8), lo = Math.min(o, c) * (1 - r() * vol * 0.8);
    out.push({ t: now - (n - i) * ms, o, h: hi, l: lo, c, v: 100 * (0.5 + r()) * (r() > 0.92 ? 3 : 1) });
    p = c;
  }
  return out;
}

const cache = new Map();
async function getJSON(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(url.split('?')[0] + ' -> HTTP ' + res.status);
  return res.json();
}
async function fetchCandles(symbol, tf) {
  const cfg = TF[tf];
  const errors = [];
  for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
    try {
      const k = await getJSON(`${host}/api/v3/klines?symbol=${symbol}USDT&interval=${cfg.bin}&limit=1000`);
      return { source: 'Binance', candles: k.map(x => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] })) };
    } catch (e) { errors.push(e.message); }
  }
  try {
    const j = await getJSON(`https://api.crypto.com/exchange/v1/public/get-candlestick?instrument_name=${symbol}_USDT&timeframe=${cfg.cdc}&count=300`);
    const rows = (j.result && j.result.data) || j.data || [];
    const candles = rows.map(x => ({ t: x.t || Date.parse(x.timestamp), o: +(x.o || x.open), h: +(x.h || x.high), l: +(x.l || x.low), c: +(x.c || x.close), v: +(x.v || x.volume) }))
      .sort((a, b) => a.t - b.t);
    if (candles.length) return { source: 'Crypto.com', candles };
  } catch (e) { errors.push(e.message); }
  throw new Error(errors.join(' | '));
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
function createServer(demo) {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type || 'application/json', 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (u.pathname === '/api/config') return send(200, { symbols: SYMBOLS, timeframes: Object.keys(TF), demo });
    if (u.pathname === '/api/candles') {
      const symbol = (u.searchParams.get('symbol') || '').toUpperCase(), tf = u.searchParams.get('tf');
      if (!SYMBOLS.includes(symbol) || !TF[tf]) return send(400, { error: 'bad symbol/tf' });
      if (demo) return send(200, { source: 'DEMO (synthetic)', candles: synth(symbol, tf, 1000, 1) });
      const key = symbol + tf, hit = cache.get(key);
      if (hit && Date.now() - hit.at < 20000) return send(200, hit.data);
      try { const data = await fetchCandles(symbol, tf); cache.set(key, { at: Date.now(), data }); return send(200, data); }
      catch (e) { return send(502, { error: e.message }); }
    }
    const file = path.join(__dirname, 'public', u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[\/\\])+/, ''));
    if (!file.startsWith(path.join(__dirname, 'public'))) return send(403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, buf) => err ? send(404, 'not found', 'text/plain') : send(200, buf, MIME[path.extname(file)] || 'application/octet-stream'));
  });
}
module.exports = { synth, createServer, SYMBOLS, TF };
if (require.main === module) {
  const demo = process.argv.includes('--demo'), port = process.env.PORT || 3000;
  createServer(demo).listen(port, () => console.log(`Live Signals on http://localhost:${port}` + (demo ? '  [DEMO: synthetic data]' : '')));
}
