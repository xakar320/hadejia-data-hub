'use strict';

/**
 * lib/cryptoBacktest.js — replays the demo bot on past market data (Admin only).
 *
 * It uses the bot's OWN scoring function (engine.analyse) and the same trade rules
 * (risk-based size, stop-loss, break-even, partial profit, trailing stop, take-profit,
 * reversal exit, cooldown, daily loss limit, loss-streak breaker, fees, slippage),
 * so the answer to "would this have made money?" is about the real bot, not a copy.
 *
 * Honest limits (also returned in the result):
 *  - 15-minute candles only: inside one candle the order of high and low is unknown, so
 *    when both could have happened the STOP is assumed to hit first (pessimistic).
 *  - A good result in the past does not promise a good result in the future.
 *  - Trying many variants on the same data can fool you; use the two halves as a check.
 */

const axios = require('axios');
const engine = require('./cryptoEngine');

const BASE = 'https://api.bitget.com';
const MIN_TRADE_USD = engine.MIN_TRADE_USD || 5;
const COOLDOWN_MS = 30 * 60000;
const REVERSAL_MIN_AGE_MS = 15 * 60000;
const BE_MARGIN = 0.0025;
const H = 3600000, D = 86400000;
const num = (x) => Number(x || 0);
const r2 = (x) => Math.round(x * 100) / 100;

let fetcher = null;                       // test hook: async (symbol, gran, want) => candles
function _setFetcher(f) { fetcher = f; }

// ------------------------------------------------------------------ market data (public endpoints, no keys)
function parseCandles(rows) {
  const seen = new Set();
  return rows.map(x => ({ t: Number(x[0]), o: Number(x[1]), h: Number(x[2]), l: Number(x[3]), c: Number(x[4]), v: Number(x[5]) }))
    .filter(x => Number.isFinite(x.t) && Number.isFinite(x.c) && Number.isFinite(x.h) && Number.isFinite(x.l) && Number.isFinite(x.o) && !seen.has(x.t) && seen.add(x.t))
    .sort((a, b) => a.t - b.t);
}

async function pageBack(symbol, gran, want, deadline, errors, endShift) {
  if (fetcher) return fetcher(symbol, gran, want, endShift || 0);
  const out = new Map();
  let endTime = Date.now() - (endShift || 0), useHistory = false;
  for (let guard = 0; guard < 60 && out.size < want && Date.now() < deadline; guard++) {
    const path = useHistory ? '/api/v2/spot/market/history-candles' : '/api/v2/spot/market/candles';
    const limit = useHistory ? 200 : 1000;
    let r;
    try {
      r = await axios.get(BASE + path, { params: { symbol, granularity: gran, endTime: String(endTime), limit: String(limit) }, timeout: 8000, validateStatus: () => true });
    } catch (e) { errors.push(`${symbol} ${gran}: ${e.code || e.message}`); break; }
    const ok = r.status === 200 && r.data && String(r.data.code) === '00000' && Array.isArray(r.data.data);
    if (!ok) {
      if (!useHistory) { useHistory = true; continue; }
      errors.push(`${symbol} ${gran}: HTTP ${r.status} ${r.data && r.data.msg ? r.data.msg : ''}`.trim());
      break;
    }
    const rows = parseCandles(r.data.data);
    if (!rows.length) { if (!useHistory) { useHistory = true; continue; } break; }
    let added = 0;
    rows.forEach((c) => { if (!out.has(c.t)) { out.set(c.t, c); added++; } });
    const oldest = rows[0].t;
    if (!added || oldest >= endTime) { if (!useHistory) { useHistory = true; continue; } break; }
    endTime = oldest - 1;
    if (!useHistory && rows.length < Math.min(limit, 100)) useHistory = true;
  }
  return Array.from(out.values()).sort((a, b) => a.t - b.t);
}

async function fetchAll(symbols, days, deadline, errors, endShift) {
  const want1 = days * 24 + 230, want15 = days * 96 + 110;
  const data = {};
  await Promise.all(symbols.map(async (sym) => {
    const [c1, c15] = await Promise.all([pageBack(sym, '1h', want1, deadline, errors, endShift), pageBack(sym, '15min', want15, deadline, errors, endShift)]);
    data[sym] = { c1, c15 };
  }));
  return data;
}

// ------------------------------------------------------------------ helpers
function upperBound(arr, t) {            // number of items with .t <= t
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t <= t) lo = m + 1; else hi = m; }
  return lo;
}

/** What the bot would have seen at time t: completed 1h candles + the 1h candle still forming (built from 15m candles). */
function windowAt(sd, t) {
  const i15 = upperBound(sd.c15, t) - 1;
  if (i15 < 0) return null;
  const hourStart = t - (t % H);
  const n1 = upperBound(sd.c1, hourStart - 1);                  // completed: t < hourStart
  const done = sd.c1.slice(Math.max(0, n1 - 199), n1);
  let j = i15, part = null;
  while (j >= 0 && sd.c15[j].t >= hourStart) {
    const c = sd.c15[j];
    if (!part) part = { t: hourStart, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v };
    else { part.o = c.o; part.h = Math.max(part.h, c.h); part.l = Math.min(part.l, c.l); part.v += c.v; }
    j--;
  }
  const c1w = part ? done.concat([part]) : done;
  const last24 = done.slice(-24);
  const usdtVol = last24.reduce((x, c) => x + c.c * c.v, 0) * (24 / Math.max(last24.length, 1));
  return { c1w, c15w: sd.c15.slice(Math.max(0, i15 - 99), i15 + 1), cd: sd.c15[i15], usdtVol, i15 };
}

// ------------------------------------------------------------------ step 1: score every pair at every 15 minutes (once)
function precompute(data, symbols, fromT, toT) {
  const stepSet = new Set();
  const cache = {};                      // symbol -> Map(t -> { cd, a })
  const btcSd = data.BTCUSDT;
  const btcAt = new Map();
  const s0 = { min_confidence: 0 };
  const regime = { up: 0, strong: 0, total: 0 };
  symbols.forEach((sym) => {
    const sd = data[sym]; cache[sym] = new Map();
    if (!sd || sd.c1.length < 60 || sd.c15.length < 40) return;
    sd.c15.forEach((c) => {
      if (c.t < fromT || c.t > toT) return;
      const w = windowAt(sd, c.t);
      if (!w || w.cd.t !== c.t) return;
      let btc = btcAt.get(c.t);
      if (!btc) {
        const bw = btcSd ? windowAt(btcSd, c.t) : null;
        btc = bw ? engine._ind.btcContext(bw.c1w) : { ok: false, trendUp: false, roc4: 0 };
        // "strong" = EMA20 above EMA50 AND the price above its 200-hour average
        btc.strong = false;
        if (bw && btc.ok && bw.c1w.length >= 200) {
          const cl = bw.c1w.map(x => x.c);
          btc.strong = !!btc.trendUp && cl[cl.length - 1] > engine._ind.ema(cl, 200)[cl.length - 1];
        }
        btcAt.set(c.t, btc);
        regime.total++; if (btc.trendUp) regime.up++; if (btc.strong) regime.strong++;
      }
      const tick = { price: c.c, bid: 0, ask: 0, usdtVol: w.usdtVol };
      const out = engine.analyse(sym, w.c1w, w.c15w, btc, tick, s0);
      const pts = (k) => { const x = out.signals.find(y => y.k === k); return x ? x.pts : 0; };
      cache[sym].set(c.t, { cd: c, a: { score: out.score, vetoes: out.vetoes.length, tp: pts('trend'), mp: pts('macd'), cp: pts('m15'), atr: out.atr_pct || 0, rev: !!out.reversal, btcUp: !!btc.trendUp, btcStrong: !!btc.strong } });
      stepSet.add(c.t);
    });
  });
  return { steps: Array.from(stepSet).sort((a, b) => a - b), cache, regime };
}

// ------------------------------------------------------------------ step 2: trade the scores with the bot's rules
function simulate(pre, s, o) {
  const budget = o.budget, slip = num(s.demo_slippage_pct) / 100, feeRate = num(s.demo_fee_pct) / 100;
  let bal = budget;
  const open = new Map(), trades = [], lastClose = new Map();

  const sell = (pos, rawPx, frac, reason, t) => {
    const full = frac >= 1;
    const qty = full ? pos.qty : pos.qty * frac;
    const fill = rawPx * (1 - slip);
    const gross = qty * fill, fee = gross * feeRate, net = gross - fee;
    pos.proceeds += net; pos.fees += fee; bal += net;
    if (!full) { pos.qty -= qty; pos.cost *= (1 - frac); pos.partial = true; return; }
    const pnl = pos.proceeds - pos.origCost - pos.entryFee;
    trades.push({ symbol: pos.symbol, openT: pos.openT, closeT: t, reason, pnl, pct: pnl / pos.origCost * 100, size: pos.origCost, fees: pos.fees + pos.entryFee });
    open.delete(pos.symbol); lastClose.set(pos.symbol, t);
  };

  const stepPos = (pos, cd, a, t) => {
    const be = pos.entry * (1 + BE_MARGIN);
    const stopReason = pos.kind === 'trailing' ? 'trailing_stop' : pos.kind === 'break_even' ? 'break_even' : 'stop_loss';
    // 1. stop first (pessimistic when the candle touched both)
    if (cd.l <= pos.stop) { sell(pos, Math.min(cd.o, pos.stop), 1, stopReason, t); return; }
    // 2. partial profit half way to the target, then the final target
    const half = pos.entry * (1 + pos.tpPct / 200);
    if (!pos.partial && cd.h >= half) {
      sell(pos, half, 0.5, 'partial_profit', t);
      if (be > pos.stop) { pos.stop = be; pos.kind = 'break_even'; }
    }
    if (cd.h >= pos.tp) { sell(pos, pos.tp, 1, 'take_profit', t); return; }
    // 3. reversal signal at the close of the candle
    if (!o.noReversal && a.rev && (t - pos.openT) >= REVERSAL_MIN_AGE_MS) { sell(pos, cd.c, 1, 'reversal', t); return; }
    // 4. move the stop for the next candle
    pos.peak = Math.max(pos.peak, cd.h);
    if (((cd.h / pos.entry - 1) * 100) >= pos.stopPct && pos.stop < be) { pos.stop = be; pos.kind = 'break_even'; }
    if (((pos.peak / pos.entry - 1) * 100) >= num(s.trailing_pct)) {
      const trail = pos.peak * (1 - num(s.trailing_pct) / 100);
      if (trail > pos.stop) { pos.stop = trail; pos.kind = 'trailing'; }
    }
  };

  const symbols = Object.keys(pre.cache);
  pre.steps.forEach((t) => {
    // manage what is open
    open.forEach((pos) => {
      const c = pre.cache[pos.symbol].get(t);
      if (c && pos.openT < t) stepPos(pos, c.cd, c.a, t);
    });
    // look for new entries
    const dayStart = t - (t % D);
    const todayPnl = trades.filter(x => x.closeT >= dayStart).reduce((x, y) => x + y.pnl, 0);
    if (todayPnl <= -(budget * num(s.daily_max_loss_pct) / 100)) return;
    const recent = trades.slice(-3);
    if (recent.length === 3 && recent.every(x => x.pnl < 0) && t - recent[2].closeT < 2 * H) return;
    if (open.size >= s.max_trades) return;
    const minConf = num(s.min_confidence);
    const cands = [];
    symbols.forEach((sym) => {
      const c = pre.cache[sym].get(t); if (!c) return;
      const a = c.a;
      if (o.regime === 'up' && !a.btcUp) return;
      if (o.regime === 'strong' && !a.btcStrong) return;
      if (a.vetoes === 0 && a.score >= minConf && a.tp >= 18 && a.mp >= 8 && a.cp >= 5 && !open.has(sym) && !(t - (lastClose.get(sym) || 0) < COOLDOWN_MS)) cands.push({ sym, c });
    });
    cands.sort((x, y) => y.c.a.score - x.c.a.score);
    for (const { sym, c } of cands) {
      if (open.size >= s.max_trades) break;
      const used = Array.from(open.values()).reduce((x, p) => x + p.cost, 0);
      const stopPct = Math.max(num(s.stop_loss_pct), 1.2 * c.a.atr);
      const tpPct = Math.max(num(s.take_profit_pct), 1.5 * stopPct);
      let size = (budget * num(s.risk_per_trade_pct) / 100) / (stopPct / 100);
      size = Math.min(size, budget / s.max_trades, budget - used, bal / (1 + feeRate));
      if (size < MIN_TRADE_USD) continue;
      const fill = c.cd.c * (1 + slip), fee = size * feeRate;
      bal -= size + fee;
      open.set(sym, { symbol: sym, openT: t, entry: fill, qty: size / fill, cost: size, origCost: size, entryFee: fee,
        stop: fill * (1 - stopPct / 100), tp: fill * (1 + tpPct / 100), stopPct, tpPct, peak: fill, kind: 'stop_loss', partial: false, proceeds: 0, fees: 0 });
    }
  });
  // anything still open is closed at the last price so its result is counted
  const lastT = pre.steps[pre.steps.length - 1];
  Array.from(open.values()).forEach((pos) => {
    const m = pre.cache[pos.symbol]; let px = pos.entry;
    for (let i = pre.steps.length - 1; i >= 0; i--) { const c = m.get(pre.steps[i]); if (c) { px = c.cd.c; break; } }
    sell(pos, px, 1, 'end_of_test', lastT);
  });
  return trades;
}

// ------------------------------------------------------------------ results
function summarise(trades, budget, fromT, toT) {
  const wins = trades.filter(x => x.pnl > 0), losses = trades.filter(x => x.pnl <= 0);
  const sum = (a, k) => a.reduce((x, y) => x + y[k], 0);
  const grossWin = sum(wins, 'pnl'), grossLoss = -sum(losses, 'pnl');
  let cum = 0, peak = 0, dd = 0;
  trades.slice().sort((a, b) => a.closeT - b.closeT).forEach((x) => { cum += x.pnl; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); });
  const mid = (fromT + toT) / 2;
  const half = (f) => r2(trades.filter(f).reduce((x, y) => x + y.pnl, 0) / budget * 100);
  const by = (key) => {
    const m = {};
    trades.forEach((x) => { const k = x[key]; m[k] = m[k] || { trades: 0, pnl: 0 }; m[k].trades++; m[k].pnl += x.pnl; });
    Object.keys(m).forEach((k) => { m[k] = { trades: m[k].trades, pnl: r2(m[k].pnl), avg: r2(m[k].pnl / m[k].trades) }; });
    return m;
  };
  return {
    trades: trades.length,
    win_rate_pct: trades.length ? r2(wins.length / trades.length * 100) : 0,
    avg_win: wins.length ? r2(grossWin / wins.length) : 0,
    avg_loss: losses.length ? r2(-grossLoss / losses.length) : 0,
    expectancy_per_trade: trades.length ? r2(sum(trades, 'pnl') / trades.length) : 0,
    profit_factor: grossLoss > 0 ? r2(grossWin / grossLoss) : (grossWin > 0 ? null : 0),
    net_pnl: r2(sum(trades, 'pnl')),
    net_pct: r2(sum(trades, 'pnl') / budget * 100),
    fees_paid: r2(sum(trades, 'fees')),
    max_drawdown_pct: r2(dd / budget * 100),
    first_half_pct: half(x => x.closeT <= mid),
    second_half_pct: half(x => x.closeT > mid),
    by_reason: by('reason'),
    by_symbol: by('symbol')
  };
}

const SCENARIOS = [
  { id: 'current', label: 'Your current settings', over: {} },
  { id: 'conf85', label: 'Stricter entry (min confidence 85)', over: { min_confidence: 85 } },
  { id: 'no_reversal', label: 'Without the "reversal" exit', over: { noReversal: true } },
  { id: 'wide', label: 'Wider stop and target (3% / 6%, trailing 2.5%)', over: { stop_loss_pct: 3, take_profit_pct: 6, trailing_pct: 2.5 } },
  { id: 'btc_up', label: 'Only buy when BTC trend is up (EMA20 above EMA50)', over: { regime: 'up' } },
  { id: 'btc_strong', label: 'Only buy when BTC is in a strong uptrend (also above its 200-hour average)', over: { regime: 'strong' } },
  { id: 'btc_strong_conf85', label: 'Strong BTC uptrend + stricter entry (85)', over: { regime: 'strong', min_confidence: 85 } },
  { id: 'no_costs', label: 'Reference: if there were NO fees and NO slippage', over: { demo_fee_pct: 0, demo_slippage_pct: 0 } }
];

async function run(opts) {
  opts = opts || {};
  const t0 = Date.now();
  const settings = opts.settings || await require('./cryptoService').getSettings();
  const days = Math.min(Math.max(parseInt(opts.days, 10) || 21, 7), 45);
  const offsetDays = Math.min(Math.max(parseInt(opts.offset_days, 10) || 0, 0), 180);
  const budget = Math.min(Math.max(Number(opts.budget) || 1000, 20), 100000);
  const symbols = [...new Set([...(settings.allowed_pairs || []), 'BTCUSDT'])];
  const errors = [];
  const data = await fetchAll(symbols, days, t0 + 32000, errors, offsetDays * D);

  const have = symbols.filter(s => data[s] && data[s].c1.length >= 100 && data[s].c15.length >= 120);
  if (!have.length) {
    return { ok: false, error: 'Could not load enough market data from Bitget.', details: errors.slice(0, 6) };
  }
  const endT = Math.max.apply(null, have.map(s => data[s].c15[data[s].c15.length - 1].t));
  let startT = Math.max.apply(null, have.map(s => Math.max(data[s].c1[199] ? data[s].c1[199].t + H : 0, data[s].c15[100] ? data[s].c15[100].t : 0)));
  startT = Math.max(startT, endT - days * D);
  if (!(endT - startT >= 3 * D)) {
    return { ok: false, error: 'Not enough history to test (need at least 3 days after warm-up).', details: errors.slice(0, 6) };
  }
  const pre = precompute(data, have, startT, endT);

  const scenarios = SCENARIOS.map((sc) => {
    const s = Object.assign({}, settings, sc.over);
    const trades = simulate(pre, s, { budget, noReversal: !!sc.over.noReversal, regime: sc.over.regime || null });
    const m = summarise(trades, budget, startT, endT);
    return { id: sc.id, label: sc.label, ...m };
  });
  const base = scenarios[0];

  // what simply holding each coin would have done in the same period
  const hold = {};
  have.forEach((sym) => {
    const c = data[sym].c15.filter(x => x.t >= startT && x.t <= endT);
    if (c.length > 1) hold[sym] = r2((c[c.length - 1].c / c[0].c - 1) * 100);
  });

  const notes = [];
  const rg = pre.regime;
  if (rg && rg.total) notes.push(`During this period BTC was in an uptrend ${r2(rg.up / rg.total * 100)}% of the time (strong uptrend ${r2(rg.strong / rg.total * 100)}%). If that is low, this was a falling market and "no trades" was the right answer.`);
  if (base.trades < 30) notes.push(`Only ${base.trades} trades in this period: too few to say anything reliable.`);
  if (base.net_pnl < 0) notes.push('With your current settings the bot LOST money in this period, after fees and slippage.');
  const nc = scenarios.find(x => x.id === 'no_costs');
  if (nc && base.net_pnl < nc.net_pnl) notes.push(`Fees and slippage alone cost about $${r2(nc.net_pnl - base.net_pnl)} (${r2((nc.net_pnl - base.net_pnl) / budget * 100)}% of the budget).`);
  const good = scenarios.filter(x => x.id !== 'no_costs' && x.net_pnl > 0 && x.first_half_pct > 0 && x.second_half_pct > 0 && x.trades >= 30);
  if (!good.length) notes.push('No variant made money in BOTH halves of the period with at least 30 trades. Do not trust any of them yet.');
  else notes.push('Variants that were positive in both halves: ' + good.map(x => x.label).join('; ') + '. This is only a hint: test it on a different, later period before believing it.');
  notes.push('Candles are 15 minutes long; when a candle touched both the stop and the target, the stop is assumed to hit first. Real trading adds delays and order-book effects that this test cannot see.');

  return {
    ok: true,
    meta: { days_tested: r2((endT - startT) / D), offset_days: offsetDays, btc_up_pct: rg && rg.total ? r2(rg.up / rg.total * 100) : null, btc_strong_pct: rg && rg.total ? r2(rg.strong / rg.total * 100) : null, from: new Date(startT).toISOString(), to: new Date(endT).toISOString(), pairs: have, budget_usd: budget, seconds: r2((Date.now() - t0) / 1000), data_warnings: errors.slice(0, 6) },
    settings_used: { min_confidence: settings.min_confidence, stop_loss_pct: settings.stop_loss_pct, take_profit_pct: settings.take_profit_pct, trailing_pct: settings.trailing_pct, risk_per_trade_pct: settings.risk_per_trade_pct, max_trades: settings.max_trades, daily_max_loss_pct: settings.daily_max_loss_pct, demo_fee_pct: settings.demo_fee_pct, demo_slippage_pct: settings.demo_slippage_pct },
    hold_pct: hold,
    scenarios,
    notes
  };
}

module.exports = { run, _setFetcher, _internals: { simulate, precompute, summarise, windowAt } };
