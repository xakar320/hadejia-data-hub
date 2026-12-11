// js/trade-feed.js — live feed of the bot's buys and sells (your own account only). Refreshes by itself.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(msg, err) { const w = $('#toast-wrap'); const t = document.createElement('div'); t.className = 'toast ' + (err ? 'err' : 'ok'); t.textContent = msg; w.appendChild(t); setTimeout(() => t.remove(), 4500); }

// ---- pure helpers (also used by the tests) ----
function px(n) { n = Number(n); return !Number.isFinite(n) ? '-' : n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toPrecision(5); }
function qtyText(n) { n = Number(n); return !Number.isFinite(n) ? '-' : n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toPrecision(4); }
function timeAgo(iso, now) {
  const s = Math.max(0, Math.round(((now || Date.now()) - new Date(iso).getTime()) / 1000));
  if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago';
}
/** The ledger also holds "add demo money" / "reset" lines. Only buys and sells belong in the feed. */
function buildEvents(H) {
  return (H && H.demo_ledger || []).filter(l => l.type === 'buy' || l.type === 'sell').map((l) => {
    const m = l.meta || {};
    return { side: l.type, usd: Math.abs(Number(l.amount_usdt)), at: l.created_at, symbol: m.symbol || '', qty: m.qty, price: m.price, fee: m.fee, reason: m.reason ? String(m.reason).replace(/_/g, ' ') : '' };
  }).sort((a, b) => new Date(b.at) - new Date(a.at));
}
function feedStats(events) {
  const buys = events.filter(e => e.side === 'buy').length, sells = events.filter(e => e.side === 'sell').length;
  return { trades: events.length, buys, sells, volume: events.reduce((x, e) => x + e.usd, 0) };
}
if (typeof module !== 'undefined') module.exports = { buildEvents, feedStats, timeAgo, px, qtyText };

// ---- page ----
let OV = null, H = null, filter = 'all', paused = false, busy = false, lastOk = 0, events = [];

async function api(action, payload) {
  const { data: { session } } = await client.auth.getSession();
  if (!session) { location.href = 'index.html'; throw new Error('Please log in'); }
  const r = await fetch('/api/place-order?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token }, body: JSON.stringify(payload || {}) });
  let j = null; try { j = await r.json(); } catch (e) { /* ignore */ }
  if (!r.ok || !j || j.success === false) throw new Error((j && j.error && j.error.message) || 'Something went wrong. Please try again.');
  return j.data;
}
function money(usd) {
  const c = OV.account.display_currency, rate = OV.settings.usd_ngn_rate, n = Number(usd || 0), sg = n < 0 ? '-' : '', a = Math.abs(n);
  if (c === 'NGN') return sg + '₦' + (a * rate).toLocaleString('en-NG', { maximumFractionDigits: 0 });
  if (c === 'USD') return sg + '$' + a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sg + a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' USDT';
}
const cls = (n) => n > 0 ? 'pos' : n < 0 ? 'neg' : '';

async function refresh(manual) {
  if (busy || (paused && !manual)) return;
  busy = true;
  try {
    const [o, h] = await Promise.all([api('crypto-overview'), api('crypto-history', { limit: 150 })]);
    OV = o; H = h; events = buildEvents(H); lastOk = Date.now(); render();
  } catch (e) { if (!OV) $('#feed').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; else $('#meta').textContent = 'Could not update: ' + e.message; }
  busy = false;
}

function render() {
  if (!OV) return;
  const demo = OV.account.mode === 'demo', st = feedStats(events), pnl = OV.numbers.realized_pnl_usd;
  $('#mode').innerHTML = demo ? '<div class="banner warn">🧪 DEMO MODE — virtual money only. Demo profit is not real money and cannot be withdrawn.</div>' : '<div class="banner warn">🔴 LIVE MODE — real money on your own Bitget account.</div>';
  $('#stats').innerHTML = `
    <div class="tile"><div class="k">Trades (in feed)</div><div class="v">${st.trades}</div></div>
    <div class="tile"><div class="k">↗ Buys</div><div class="v pos">${st.buys}</div></div>
    <div class="tile"><div class="k">↘ Sells</div><div class="v neg">${st.sells}</div></div>
    <div class="tile"><div class="k">Volume</div><div class="v">${money(st.volume)}</div></div>
    <div class="tile"><div class="k">Realized profit / loss</div><div class="v ${cls(pnl)}">${money(pnl)}</div></div>
    <div class="tile"><div class="k">Trading fees</div><div class="v">${money(OV.numbers.fees_usd)}</div></div>`;
  const open = OV.open_positions || [];
  $('#open-box').hidden = !open.length;
  $('#open').innerHTML = open.map(p => `<div class="trow"><div><b>${esc(p.symbol)}</b><small>Entry ${px(p.entry_price)} · now ${p.price ? px(p.price) : '—'}<br>Stop ${px(p.stop_price)} · Target ${px(p.take_profit)}${p.partial_done ? ' · partial profit taken' : ''}</small></div><div class="${cls(p.pnl_usd)}">${p.pnl_usd == null ? '—' : money(p.pnl_usd)}</div></div>`).join('');
  document.querySelectorAll('#chips button').forEach(b => b.classList.toggle('on', b.dataset.f === filter));
  renderFeed();
}

function renderFeed() {
  const list = events.filter(e => filter === 'all' || e.side === filter);
  const now = Date.now();
  $('#feed').innerHTML = list.length ? list.map(e => `<div class="fr ${e.side}">
      <div class="ic">${e.side === 'buy' ? '↗' : '↘'}</div>
      <div class="mid"><div class="t"><b>${e.side === 'buy' ? 'Buy' : 'Sell'} ${esc(e.symbol || '')}</b>${e.reason ? ` <span class="tag">${esc(e.reason)}</span>` : ''}</div>
        <div class="s">${e.qty != null ? qtyText(e.qty) + ' @ ' + px(e.price) : ''}${e.fee != null ? ' · fee ' + money(e.fee) : ''}</div></div>
      <div class="rt"><div class="a">${money(e.usd)}</div><div class="ago">${timeAgo(e.at, now)}</div></div></div>`).join('')
    : '<div class="empty">No trades yet. The bot only trades when the setup is strong, so waiting is normal.</div>';
  $('#meta').textContent = (paused ? '⏸ Paused. ' : '● Live. ') + (lastOk ? 'Updated ' + timeAgo(new Date(lastOk).toISOString(), now) + '.' : '');
}

function init() {
  document.querySelectorAll('#chips button').forEach(b => b.onclick = () => { filter = b.dataset.f; render(); });
  $('#b-pause').onclick = () => { paused = !paused; $('#b-pause').textContent = paused ? '▶ Resume' : '⏸ Pause'; if (!paused) refresh(true); else renderFeed(); };
  $('#b-refresh').onclick = () => refresh(true);
  $('#b-pdf').onclick = async () => {
    const b = $('#b-pdf'); b.disabled = true;
    try { const h = await api('crypto-history', { limit: 300 }); await hdhCryptoReport(OV || await api('crypto-overview'), h); toast('Report downloaded'); }
    catch (e) { toast(e.message, true); } finally { b.disabled = false; }
  };
  refresh(true);
  setInterval(() => { if (!document.hidden) refresh(false); }, 30000);          // new trades
  setInterval(() => { if (OV) renderFeed(); }, 10000);                           // "2m ago" labels
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(false); });
}
if (typeof document !== 'undefined' && typeof module === 'undefined') window.addEventListener('load', init);
