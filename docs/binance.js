/* Binance SPOT public market data, several routes. Works in Node (server) and the browser.
 * REST klines: tries each mirror in turn (remembers the last one that worked).
 * WebSocket trade + bookTicker streams: tick-by-tick, also tries mirrors. No API key needed. */
(function (root) {
  'use strict';
  const REST_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api-gcp.binance.com',
    'https://api1.binance.com', 'https://api2.binance.com', 'https://api3.binance.com', 'https://api4.binance.com'];
  const WS_HOSTS = ['wss://data-stream.binance.vision', 'wss://stream.binance.com:9443', 'wss://stream.binance.com:443'];
  let preferred = 0;

  const parseKlines = rows => rows.map(x => ({ t: +x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] }));

  // fetchImpl(url) must resolve like fetch. Returns {source, host, candles}; throws with every host's error.
  async function fetchKlines(fetchImpl, symbol, interval, limit, timeoutMs, endTime) {
    const errors = [], n = REST_HOSTS.length;
    for (let k = 0; k < n; k++) {
      const host = REST_HOSTS[(preferred + k) % n];
      try {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctl && setTimeout(() => ctl.abort(), timeoutMs || 6000);
        const res = await fetchImpl(`${host}/api/v3/klines?symbol=${symbol}USDT&interval=${interval}&limit=${limit || 1000}${endTime ? '&endTime=' + endTime : ''}`, ctl ? { signal: ctl.signal } : undefined);
        if (timer) clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const rows = await res.json();
        if (!Array.isArray(rows) || !rows.length) throw new Error('empty response');
        preferred = (preferred + k) % n;
        return { source: 'Binance spot', host: host.replace('https://', ''), candles: parseKlines(rows) };
      } catch (e) { errors.push(host.replace('https://', '') + ': ' + (e.name === 'AbortError' ? 'timeout' : e.message)); }
    }
    throw new Error(errors.join(' | '));
  }

  // Several pages of 1000 candles, newest first, merged oldest -> newest (e.g. 6 pages of 15m = ~62 days).
  async function fetchKlinesDeep(fetchImpl, symbol, interval, pages, timeoutMs) {
    let all = [], end, host, source;
    for (let i = 0; i < (pages || 1); i++) {
      const r = await fetchKlines(fetchImpl, symbol, interval, 1000, timeoutMs, end);
      host = r.host; source = r.source; all = r.candles.concat(all); end = r.candles[0].t - 1;
      if (r.candles.length < 1000) break;
    }
    return { source, host, candles: all };
  }

  // Binance server clock in ms (used to detect a drifting local clock and late data).
  async function fetchServerTime(fetchImpl) {
    const errors = [];
    for (const host of REST_HOSTS) {
      try { const res = await fetchImpl(host + '/api/v3/time'); if (!res.ok) throw new Error('HTTP ' + res.status); return (await res.json()).serverTime; }
      catch (e) { errors.push(host.replace('https://', '') + ': ' + e.message); }
    }
    throw new Error(errors.join(' | '));
  }

  // Tick-by-tick: every individual trade (@trade, millisecond timestamps) plus best bid/ask (@bookTicker).
  // onTrade({symbol, price, qty, time (trade time, ms), sell (true if aggressor sold)})
  // onBook({symbol, bid, ask}). Reconnects and rotates hosts on failure. Returns {close()}.
  function streamTicks(WS, symbols, onTrade, onBook, onStatus) {
    let i = 0, ws = null, closed = false, timer = null;
    const streams = symbols.flatMap(s => [s.toLowerCase() + 'usdt@trade', s.toLowerCase() + 'usdt@bookTicker']).join('/');
    function open() {
      if (closed) return;
      const host = WS_HOSTS[i % WS_HOSTS.length];
      ws = new WS(`${host}/stream?streams=${streams}`);
      ws.onopen = () => onStatus && onStatus(true, host.replace('wss://', ''));
      ws.onmessage = ev => {
        try {
          const d = JSON.parse(ev.data).data; if (!d || !d.s) return;
          const symbol = d.s.replace(/USDT$/, '');
          if (d.e === 'trade') onTrade({ symbol, price: +d.p, qty: +d.q, time: d.T, sell: !!d.m, at: Date.now() });
          else if (d.b !== undefined && d.a !== undefined && onBook) onBook({ symbol, bid: +d.b, ask: +d.a, at: Date.now() });
        } catch (e) {}
      };
      const retry = () => { if (closed) return; onStatus && onStatus(false); i++; clearTimeout(timer); timer = setTimeout(open, 3000); };
      ws.onclose = retry; ws.onerror = () => { try { ws.close(); } catch (e) {} };
    }
    open();
    return { close() { closed = true; clearTimeout(timer); try { ws && ws.close(); } catch (e) {} } };
  }

  const B = { fetchKlinesDeep, fetchServerTime, REST_HOSTS, WS_HOSTS, parseKlines, fetchKlines, streamTicks };
  if (typeof module !== 'undefined' && module.exports) module.exports = B; else root.Binance = B;
})(typeof self !== 'undefined' ? self : this);
