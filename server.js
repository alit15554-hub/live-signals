// Zero-dependency server: serves /public and proxies Binance spot candles (tries several Binance mirrors).
// Usage: node server.js   (PORT env optional). Real Binance data only; there is no demo/synthetic mode.
const http = require('http'), fs = require('fs'), path = require('path');
const TF = { '15m': { bin: '15m', ms: 9e5 }, '1h': { bin: '1h', ms: 36e5 }, '4h': { bin: '4h', ms: 144e5 }, '1d': { bin: '1d', ms: 864e5 } };
const SYMBOLS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX'];

const cache = new Map();
const Binance = require('./public/binance.js');
const fetchCandles = (symbol, tf) => Binance.fetchKlines(fetch, symbol, TF[tf].bin, 1000, 8000);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
function createServer() {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type || 'application/json', 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (u.pathname === '/api/config') return send(200, { symbols: SYMBOLS, timeframes: Object.keys(TF) });
    if (u.pathname === '/api/time') {
      try { const t0 = Date.now(), serverTime = await Binance.fetchServerTime(fetch); return send(200, { serverTime, rtt: Date.now() - t0 }); }
      catch (e) { return send(502, { error: e.message }); }
    }
    if (u.pathname === '/api/candles') {
      const symbol = (u.searchParams.get('symbol') || '').toUpperCase(), tf = u.searchParams.get('tf');
      if (!SYMBOLS.includes(symbol) || !TF[tf]) return send(400, { error: 'bad symbol/tf' });
      const key = symbol + tf, hit = cache.get(key);
      if (hit && Date.now() - hit.at < 1500) return send(200, hit.data);
      try { const data = await fetchCandles(symbol, tf); cache.set(key, { at: Date.now(), data }); return send(200, data); }
      catch (e) { return send(502, { error: e.message }); }
    }
    const file = path.join(__dirname, 'public', u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[\/\\])+/, ''));
    if (!file.startsWith(path.join(__dirname, 'public'))) return send(403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, buf) => err ? send(404, 'not found', 'text/plain') : send(200, buf, MIME[path.extname(file)] || 'application/octet-stream'));
  });
}
module.exports = { fetchCandles, createServer, SYMBOLS, TF };
if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer().listen(port, () => console.log('Live Signals (real Binance data only) on http://localhost:' + port));
}
