// js/api-users.js — Admin page: who may use the API, and at what price. Only admins can open it.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
function toast(msg, err) { const t = document.createElement('div'); t.className = 'toast ' + (err ? 'err' : 'ok'); t.textContent = msg; $('#toast-wrap').appendChild(t); setTimeout(() => t.remove(), 4000); }

async function api(action, body) {
  const { data } = await client.auth.getSession();
  const tok = data && data.session && data.session.access_token;
  if (!tok) { location.href = 'index.html'; throw new Error('Please log in again'); }
  const r = await fetch('/api/admin?action=' + encodeURIComponent(action), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) throw new Error((j.error && j.error.message) || 'Request failed (' + r.status + ')');
  return j.data;
}

let clients = [];

function clientCard(c) {
  const st = c.enabled ? '<span class="pill on">ENABLED</span>' : c.requested_at ? '<span class="pill ask">ASKED FOR ACCESS</span>' : '<span class="pill off">OFF</span>';
  return `<div class="card" data-uid="${esc(c.user_id)}">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
      <div><b>${esc(c.name || 'No name')}</b><div class="sub">${esc(c.email)} · ${esc(c.phone)}</div>
        <div class="sub">Callback: ${c.callback_url ? esc(c.callback_url) + (c.callback_last ? ' (' + esc(c.callback_last) + ')' : '') : 'not set'}</div>
        <div class="sub">Wallet ${money(c.wallet_balance)} · keys ${c.keys_active} active / ${c.keys_total}${c.enabled ? ' · today ' + money(c.spent_today) + (c.daily_limit ? ' of ' + money(c.daily_limit) : '') : ''}</div></div>
      ${st}</div>
    <div class="grid2">
      <div><label>Access</label><select data-f="enabled"><option value="0" ${c.enabled ? '' : 'selected'}>Off</option><option value="1" ${c.enabled ? 'selected' : ''}>Enabled</option></select></div>
      <div><label>His price is based on</label><select data-f="price_mode"><option value="normal" ${c.price_mode === 'normal' ? 'selected' : ''}>Normal price</option><option value="reseller" ${c.price_mode === 'reseller' ? 'selected' : ''}>Reseller price</option></select></div>
      <div><label>Extra discount % (0 to 50)</label><input data-f="discount_pct" inputmode="decimal" value="${esc(c.discount_pct)}"></div>
      <div><label>Daily limit ₦ (0 = no limit)</label><input data-f="daily_limit" inputmode="numeric" value="${esc(c.daily_limit)}"></div>
    </div>
    <label>Allowed IP addresses (optional, separate with commas, empty = any)</label><input data-f="allowed_ips" value="${esc(c.allowed_ips)}" placeholder="e.g. 41.20.10.5">
    <label>Note (only you see it)</label><input data-f="note" maxlength="200" value="${esc(c.note)}">
    <div class="row">
      <button class="btn" data-act="save">Save</button>
      <button class="btn ghost" data-act="preview">See his prices</button>
      <button class="btn ghost" data-act="keys">Keys</button>
    </div>
    <div class="keys" hidden></div>
  </div>`;
}

function readForm(card) {
  const v = (f) => card.querySelector('[data-f="' + f + '"]').value;
  return { user_id: card.dataset.uid, enabled: v('enabled') === '1', price_mode: v('price_mode'), discount_pct: v('discount_pct'), daily_limit: v('daily_limit'), allowed_ips: v('allowed_ips'), note: v('note') };
}

async function showPreview(form, title) {
  $('#preview-card').hidden = false; $('#preview-title').textContent = 'Loading…'; $('#preview').innerHTML = '';
  $('#preview-card').scrollIntoView({ behavior: 'smooth' });
  try {
    const p = await api('api-admin-prices', { price_mode: form.price_mode, discount_pct: form.discount_pct });
    $('#preview-title').textContent = `${title}: ${p.mode === 'reseller' ? 'reseller price' : 'normal price'} minus ${p.discount_pct}%. Plans where he would pay exactly your cost are marked ⚠️ (no profit).`;
    $('#preview').innerHTML = `<table><tr><th>Network</th><th>Plan</th><th>Your cost</th><th>Normal</th><th>Reseller</th><th>He pays</th><th>You earn</th></tr>${p.data.map(d =>
      `<tr><td>${esc(d.network)}</td><td>${esc(d.name)}<br><span class="sub">${esc(d.validity)}</span></td><td>${money(d.cost)}</td><td>${money(d.normal)}</td><td>${d.reseller == null ? '—' : money(d.reseller)}</td><td><b>${money(d.api_price)}</b>${d.at_cost ? ' ⚠️' : ''}</td><td class="${d.profit > 0 ? 'pos' : d.profit < 0 ? 'neg' : ''}">${money(d.profit)}</td></tr>`).join('')}</table>
      <h3 style="margin-top:14px;font-size:15px;">Voice plans</h3>${(p.voice || []).length ? `<table><tr><th>Network</th><th>Plan</th><th>Your cost</th><th>Normal</th><th>Reseller</th><th>He pays</th><th>You earn</th></tr>${p.voice.map(d =>
      `<tr><td>${esc(d.network)}</td><td>${esc(d.name)}<br><span class="sub">${esc(d.validity)}</span></td><td>${money(d.cost)}</td><td>${money(d.normal)}</td><td>${d.reseller == null ? '—' : money(d.reseller)}</td><td><b>${money(d.api_price)}</b>${d.at_cost ? ' ⚠️' : ''}</td><td class="${d.profit > 0 ? 'pos' : d.profit < 0 ? 'neg' : ''}">${money(d.profit)}</td></tr>`).join('')}</table>` : '<div class="sub">No voice plan.</div>'}
      <h3 style="margin-top:14px;font-size:15px;">Airtime</h3><table><tr><th>Network</th><th>Network gives you</th><th>He gets</th><th>You keep</th></tr>${p.airtime.map(a =>
      `<tr><td>${esc(a.network)}</td><td>${a.provider_discount}%</td><td>${a.customer_discount}%</td><td class="${a.your_profit_percent > 0 ? 'pos' : ''}">${a.your_profit_percent}%</td></tr>`).join('')}</table>`;
  } catch (e) { $('#preview-title').textContent = e.message; }
}

async function showKeys(card) {
  const box = card.querySelector('.keys'); box.hidden = !box.hidden; if (box.hidden) return;
  box.innerHTML = '<div class="sub">Loading…</div>';
  try {
    const ks = await api('api-admin-keys', { user_id: card.dataset.uid });
    box.innerHTML = ks.length ? ks.map(k => `<div class="hit"><div><b>${esc(k.label || 'Key')}</b> <span class="sub">${esc(k.prefix)}… · ${k.status}<br>Last used ${k.last_used_at ? new Date(k.last_used_at).toLocaleString('en-NG') : 'never'}</span></div>${k.status === 'active' ? `<button class="btn red" data-rev="${esc(k.id)}">Revoke</button>` : ''}</div>`).join('') : '<div class="sub">No keys yet.</div>';
    box.querySelectorAll('[data-rev]').forEach(b => b.onclick = async () => {
      if (!confirm('Revoke this key? His programs using it stop working.')) return;
      try { await api('api-admin-key-revoke', { id: b.dataset.rev }); toast('Key revoked'); box.hidden = true; showKeys(card); load(); } catch (e) { toast(e.message, true); }
    });
  } catch (e) { box.innerHTML = '<div class="sub">' + esc(e.message) + '</div>'; }
}

function bind() {
  document.querySelectorAll('#list .card').forEach((card) => {
    card.querySelector('[data-act="save"]').onclick = async (ev) => {
      ev.target.disabled = true;
      try { await api('api-admin-save', readForm(card)); toast('Saved'); await load(); } catch (e) { toast(e.message, true); ev.target.disabled = false; }
    };
    card.querySelector('[data-act="preview"]').onclick = () => showPreview(readForm(card), card.querySelector('b').textContent);
    card.querySelector('[data-act="keys"]').onclick = () => showKeys(card);
  });
}

async function load() {
  try {
    clients = await api('api-admin-clients');
    $('#list').innerHTML = clients.length ? clients.map(clientCard).join('') : '<div class="sub" style="margin:10px 0;">No API user yet. Search for a customer above and add him.</div>';
    bind();
  } catch (e) { $('#list').innerHTML = '<div class="sub">' + esc(e.message) + '</div>'; }
}

let tmr = null;
async function search() {
  const q = $('#q').value.trim(); const box = $('#hits');
  if (q.length < 2) { box.innerHTML = ''; return; }
  try {
    const rows = await api('api-admin-search', { q });
    box.innerHTML = rows.length ? rows.map(u => `<div class="hit"><div><b>${esc(u.name)}</b><div class="sub">${esc(u.email)} · ${esc(u.phone)}</div></div><button class="btn green" data-add="${esc(u.user_id)}">Add</button></div>`).join('') : '<div class="sub" style="margin-top:8px;">Nobody found.</div>';
    box.querySelectorAll('[data-add]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await api('api-admin-save', { user_id: b.dataset.add, enabled: true, price_mode: 'normal', discount_pct: 0, daily_limit: 100000, allowed_ips: '', note: '' }); toast('Added and enabled. Now choose his price below.'); $('#q').value = ''; box.innerHTML = ''; await load(); }
      catch (e) { toast(e.message, true); b.disabled = false; }
    });
  } catch (e) { box.innerHTML = '<div class="sub">' + esc(e.message) + '</div>'; }
}

async function init() {
  const { data } = await client.auth.getSession();
  if (!data || !data.session) { location.href = 'index.html'; return; }
  const { data: me } = await client.from('users').select('role').eq('id', data.session.user.id).maybeSingle();
  if (!me || !['admin', 'superadmin'].includes(me.role)) { document.body.innerHTML = '<div style="padding:40px;text-align:center;font-family:sans-serif;">This page is for admins only.<br><a href="dashboard.html">Back to dashboard</a></div>'; return; }
  $('#app').hidden = false;
  $('#q').oninput = () => { clearTimeout(tmr); tmr = setTimeout(search, 350); };
  await load();
}
window.addEventListener('load', init);
