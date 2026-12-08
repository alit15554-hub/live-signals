/* "Real, live, not late" rules. Pure functions so they can be unit-tested. */
(function (root) {
  'use strict';
  const L = {
    TICK_MAX_AGE: 5000,         // quote older than this = feed not live
    MAX_DEVIATION_R: 0.25,      // live price must be within 0.25R of the signal price, else the entry is gone
    // How long after the candle close a signal may still be entered.
    signalMaxAge: tfMs => Math.min(300000, Math.max(60000, tfMs * 0.1)),
    // Newest candle that must exist as "closed" at time `now` (exchange time).
    expectedLastClosedOpen: (now, tfMs) => Math.floor(now / tfMs) * tfMs - tfMs,
    // Is the candle list up to date? Gives Binance 3s after a close to publish it.
    candlesFresh(c, now, tfMs, grace) {
      const exp = L.expectedLastClosedOpen(now, tfMs), last = c.length ? c[c.length - 1].t : 0;
      if (last >= exp) return { fresh: true, expected: exp };
      return { fresh: now - (exp + tfMs) < (grace == null ? 3000 : grace) && last >= exp - tfMs, expected: exp, waiting: true };
    },
    bookLive: (book, localNow, maxAge) => !!(book && book.ask > 0 && book.bid > 0 && localNow - (book.at || 0) <= (maxAge || L.TICK_MAX_AGE)),
    // Decide what to do with a fresh signal on the last closed candle.
    decide({ sig, sigPx, barClose, now, book, localNow, tfMs }) {
      const age = now - barClose;
      if (age > L.signalMaxAge(tfMs)) return { action: 'skip', reason: 'late (' + Math.round(age / 1000) + 's after close)' };
      if (!L.bookLive(book, localNow)) return { action: 'wait', reason: 'no live quote' };
      const dir = sig.side === 'long' ? 1 : -1, fill = dir > 0 ? book.ask : book.bid, risk = Math.abs(sigPx - sig.sl);
      if (!(dir * (fill - sig.sl) > 0)) return { action: 'skip', reason: 'price already through the stop' };
      if (Math.abs(fill - sigPx) > L.MAX_DEVIATION_R * risk) return { action: 'skip', reason: 'price moved ' + (Math.abs(fill - sigPx) / risk).toFixed(2) + 'R away' };
      return { action: 'enter', fill, age };
    },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = L; else root.Live = L;
})(typeof self !== 'undefined' ? self : this);
