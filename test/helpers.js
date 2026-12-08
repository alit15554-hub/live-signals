// Synthetic candles for UNIT TESTS ONLY. The app never uses synthetic data.
const TF = { '15m': { ms: 9e5 }, '1h': { ms: 36e5 }, '4h': { ms: 144e5 }, '1d': { ms: 864e5 } };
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

module.exports = { synth };
