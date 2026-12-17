// js/api-access.js — "API Access" page of a customer: ask for access, make keys, read the instructions.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(msg, err) { const t = document.createElement('div'); t.className = 'toast ' + (err ? 'err' : 'ok'); t.textContent = msg; $('#toast-wrap').appendChild(t); setTimeout(() => t.remove(), 4500); }
const BASE = location.origin + '/api/v1';

async function api(action, payload) {
  const { data: { session } } = await client.auth.getSession();
  if (!session) { location.href = 'index.html'; throw new Error('Please log in'); }
  const r = await fetch('/api/place-order?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token }, body: JSON.stringify(payload || {}) });
  let j = null; try { j = await r.json(); } catch (e) { /* ignore */ }
  if (!r.ok || !j || j.success === false) throw new Error((j && j.error && j.error.message) || 'Something went wrong. Please try again.');
  return j.data;
}
function copy(text) { (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Copied'), () => toast('Could not copy. Press and hold to copy it.', true)); }
const money = (n) => '₦' + Number(n).toLocaleString('en-NG', { maximumFractionDigits: 2 });

let ST = null;

function renderStatus() {
  const box = $('#status');
  if (ST.state === 'none') {
    box.innerHTML = `<p>Use our API to sell airtime and data from your own website or app, at your own special prices.</p>
      <button class="btn btn-primary" id="b-req">Request API access</button>`;
    $('#b-req').onclick = async (ev) => { ev.target.disabled = true; try { await api('api-request'); toast('Request sent'); await load(); } catch (e) { toast(e.message, true); ev.target.disabled = false; } };
  } else if (ST.state === 'requested') {
    box.innerHTML = '<p>⏳ Your request has been sent. We will approve it soon. Then you can create your key here.</p>';
  } else {
    const active = ST.keys.filter(k => k.status === 'active').length;
    box.innerHTML = `<p>✅ API access is <b>enabled</b>.${ST.daily_limit ? ' Daily limit: <b>' + money(ST.daily_limit) + '</b>.' : ''}${ST.allowed_ips ? ' Allowed IPs: <b>' + esc(ST.allowed_ips) + '</b>.' : ''}</p>
      <div class="keybox" id="newkey" hidden></div>
      <div class="field"><label>Name for the new key (optional)</label><input id="k-label" maxlength="40" placeholder="e.g. My website"></div>
      <button class="btn btn-primary" id="b-key" ${active >= ST.max_keys ? 'disabled' : ''}>Create new API key</button>
      <h3 style="margin-top:18px;">Your keys</h3>
      <div id="keys">${ST.keys.length ? ST.keys.map(k => `<div class="krow ${k.status}"><div><b>${esc(k.label || 'Key')}</b><div class="sub">${esc(k.prefix)}… · ${k.status === 'active' ? 'active' : 'revoked'}<br>Made ${new Date(k.created_at).toLocaleDateString('en-NG')} · Last used ${k.last_used_at ? new Date(k.last_used_at).toLocaleString('en-NG') : 'never'}</div></div>${k.status === 'active' ? `<button class="btn btn-ghost" data-rev="${esc(k.id)}">Revoke</button>` : ''}</div>`).join('') : '<div class="sub">No key yet.</div>'}</div>`;
    $('#b-key').onclick = async (ev) => {
      ev.target.disabled = true;
      try {
        const k = await api('api-key-create', { label: $('#k-label').value });
        const nb = $('#newkey'); nb.hidden = false;
        nb.innerHTML = `<b>Your new API key</b><div class="keytext" id="keytext">${esc(k.key)}</div>
          <button class="btn btn-primary" id="b-copykey">Copy key</button>
          <p class="warn">⚠️ Copy it and keep it safe NOW. For your safety we cannot show it again. Never put it in a public web page or app.</p>`;
        $('#b-copykey').onclick = () => copy(k.key);
        toast('Key created'); ST = await api('api-status'); renderKeysOnly();
      } catch (e) { toast(e.message, true); ev.target.disabled = false; }
    };
    bindRevoke();
  }
  $('#docs').hidden = ST.state !== 'enabled';
  $('#callback-card').hidden = ST.state !== 'enabled';
  $('#prices-card').hidden = ST.state !== 'enabled';
}
function renderKeysOnly() {                    // keep the new key visible, refresh only the list
  const nb = $('#newkey'), keep = nb ? nb.innerHTML : '';
  renderStatus(); if (keep) { const n = $('#newkey'); n.hidden = false; n.innerHTML = keep; const m = keep.match(/id="keytext">([^<]+)</); const b = $('#b-copykey'); if (b && m) b.onclick = () => copy(m[1].replace(/&amp;/g, '&')); }
}
function bindRevoke() {
  document.querySelectorAll('[data-rev]').forEach(b => b.onclick = async () => {
    if (!confirm('Revoke this key? Anything that uses it will stop working.')) return;
    try { await api('api-key-revoke', { id: b.dataset.rev }); toast('Key revoked'); await load(); } catch (e) { toast(e.message, true); }
  });
}

function renderDocs() {
  const ex = (t) => `<pre>${esc(t)}</pre><button class="btn btn-ghost mini" data-copy="${esc(t)}">Copy</button>`;
  $('#docs-body').innerHTML = `
    <p><b>Base address:</b> <code>${esc(BASE)}</code></p>
    <p><b>Send your key in every request:</b> <code>Authorization: Bearer YOUR_API_KEY</code></p>
    <p class="sub">Always send JSON. Every purchase needs a <b>reference</b> that you make up (6 to 64 letters, numbers, - or _) and that is different for every order. If you send the same reference again, you are NOT charged twice. You get the first order back.</p>

    <h4>1. Your balance &nbsp; <code>GET /balance</code></h4>
    ${ex(`curl ${BASE}/balance -H "Authorization: Bearer YOUR_API_KEY"`)}

    <h4>2. Plans and YOUR prices &nbsp; <code>GET /plans</code></h4>
    <p class="sub">Gives the data plans (use the <code>plan_id</code>) and the airtime networks, with the prices you pay.</p>
    ${ex(`curl ${BASE}/plans -H "Authorization: Bearer YOUR_API_KEY"`)}

    <h4>3. Buy airtime &nbsp; <code>POST /airtime</code></h4>
    ${ex(`curl -X POST ${BASE}/airtime \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"network":"MTN","phone":"08031234567","amount":500,"reference":"order-10001"}'`)}

    <h4>4. Buy data &nbsp; <code>POST /data</code></h4>
    ${ex(`curl -X POST ${BASE}/data \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"plan_id":"PLAN_ID_FROM_/plans","phone":"08031234567","reference":"order-10002"}'`)}

    <h4>5. Buy a voice plan &nbsp; <code>POST /voice</code></h4>
    <p class="sub">Voice plans (call bundles such as TalkMore) are listed in <code>voice_plans</code> of <code>/plans</code>.</p>
    ${ex(`curl -X POST ${BASE}/voice \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"plan_id":"VOICE_PLAN_ID_FROM_/plans","phone":"08031234567","reference":"order-10003"}'`)}

    <h4>6. Check an order &nbsp; <code>GET /transaction?reference=...</code></h4>
    ${ex(`curl "${BASE}/transaction?reference=order-10002" -H "Authorization: Bearer YOUR_API_KEY"`)}

    <h4>The answer to a purchase</h4>
    ${ex(`{
  "success": true,
  "status": "success",        // success | pending | failed | reversed
  "reference": "order-10002",
  "transaction_id": "…",
  "network": "MTN",
  "recipient": "08031234567",
  "amount": 274.4,            // what was taken from your wallet
  "message": "Successful"
}`)}
    <p class="sub"><b>pending</b> means the network is still busy. Do NOT send it again: wait for your callback, or ask <code>/transaction</code> with the same reference after a minute. <b>failed</b> means nothing was taken (any money is returned to your wallet automatically).</p>

    <h4>Callback (webhook)</h4>
    <p class="sub">If you saved a callback address above, we send a <b>POST</b> with the same JSON as the purchase answer (plus <code>"event":"transaction.updated"</code>) when an order becomes <b>success</b>, <b>failed</b> or <b>reversed</b>. It is sent only for orders that were still pending, because for the others you already have the final answer. We do not repeat it, so answer with HTTP 200 quickly, and use <code>/transaction</code> any time you want to be sure.</p>
    <p class="sub"><b>Check that it is really from us:</b> the header <code>X-HDH-Signature</code> is <code>sha256=</code> followed by the HMAC-SHA256 of the raw body, made with your secret (shown in the callback box above).</p>
    ${ex(`<?php
$body = file_get_contents('php://input');
$expected = 'sha256=' . hash_hmac('sha256', $body, 'YOUR_CALLBACK_SECRET');
if (!hash_equals($expected, $_SERVER['HTTP_X_HDH_SIGNATURE'] ?? '')) { http_response_code(401); exit; }
$event = json_decode($body, true);
// $event['reference'], $event['status'] ...
http_response_code(200);`)}
    ${ex(`// Node (Express): use express.raw({type:'application/json'}) for this route
const crypto = require('crypto');
app.post('/hdh-callback', express.raw({ type: 'application/json' }), (req, res) => {
  const expected = 'sha256=' + crypto.createHmac('sha256', 'YOUR_CALLBACK_SECRET').update(req.body).digest('hex');
  if (req.get('X-HDH-Signature') !== expected) return res.sendStatus(401);
  const event = JSON.parse(req.body);   // event.reference, event.status ...
  res.sendStatus(200);
});`)}

    <h4>Example in PHP</h4>
    ${ex(`<?php
$ch = curl_init("${BASE}/airtime");
curl_setopt_array($ch, [
  CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ["Authorization: Bearer YOUR_API_KEY", "Content-Type: application/json"],
  CURLOPT_POSTFIELDS => json_encode(["network"=>"MTN","phone"=>"08031234567","amount"=>500,"reference"=>"order-".time()]),
]);
echo curl_exec($ch);`)}

    <h4>Example in JavaScript (Node)</h4>
    ${ex(`const r = await fetch("${BASE}/airtime", {
  method: "POST",
  headers: { Authorization: "Bearer YOUR_API_KEY", "Content-Type": "application/json" },
  body: JSON.stringify({ network: "MTN", phone: "08031234567", amount: 500, reference: "order-" + Date.now() })
});
console.log(await r.json());`)}

    <h4>Errors</h4>
    <p class="sub">401 wrong or revoked key · 403 API not enabled, or IP not allowed · 400 something in your request is wrong (the message says what) · 402 balance too low · 429 too many requests (max 60 per minute) or daily limit reached.</p>`;
  document.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copy(b.dataset.copy));
}

async function loadPrices() {
  const out = $('#prices');
  out.textContent = 'Loading…';
  try {
    const p = await api('api-prices');
    out.innerHTML = `<h4>Airtime</h4>` + (p.airtime.length ? `<table><tr><th>Network</th><th>Min</th><th>Max</th><th>You pay</th></tr>${p.airtime.map(a => `<tr><td>${esc(a.network)}</td><td>${money(a.min)}</td><td>${money(a.max)}</td><td>${a.you_pay_percent}% of the amount</td></tr>`).join('')}</table>` : '<div class="sub">None</div>')
      + `<h4>Voice plans</h4>` + ((p.voice || []).length ? `<table><tr><th>Network</th><th>Plan</th><th>Price</th><th>plan_id</th></tr>${p.voice.map(d => `<tr><td>${esc(d.network)}</td><td>${esc(d.name)}<br><span class="sub">${esc(d.validity)}</span></td><td>${money(d.price)}</td><td><code class="idc" data-copy="${esc(d.plan_id)}">${esc(d.plan_id.slice(0, 8))}… (tap)</code></td></tr>`).join('')}</table>` : '<div class="sub">None</div>')
      + `<h4>Data plans</h4>` + (p.data.length ? `<table><tr><th>Network</th><th>Plan</th><th>Price</th><th>plan_id</th></tr>${p.data.map(d => `<tr><td>${esc(d.network)}</td><td>${esc(d.name)}<br><span class="sub">${esc(d.validity)}</span></td><td>${money(d.price)}</td><td><code class="idc" data-copy="${esc(d.plan_id)}">${esc(d.plan_id.slice(0, 8))}… (tap)</code></td></tr>`).join('')}</table>` : '<div class="sub">None</div>');
    document.querySelectorAll('#prices [data-copy]').forEach(b => b.onclick = () => copy(b.dataset.copy));
  } catch (e) { out.textContent = e.message; }
}

function renderCallback() {
  if (!ST || ST.state !== 'enabled') return;
  $('#cb-url').value = ST.callback_url || '';
  const last = ST.callback_last ? `<div class="sub">Last delivery: <b>${esc(ST.callback_last.status)}</b>${ST.callback_last.at ? ' · ' + new Date(ST.callback_last.at).toLocaleString('en-NG') : ''}</div>` : '';
  $('#cb-info').innerHTML = (ST.callback_secret ? `<div class="sub">Your callback secret (keep it private):</div><div class="keytext" id="cb-secret">${esc(ST.callback_secret)}</div><button class="btn btn-ghost mini" id="cb-copy">Copy secret</button>` : '<div class="sub">The secret is made when you save an address.</div>') + last;
  const cp = $('#cb-copy'); if (cp) cp.onclick = () => copy(ST.callback_secret);
}
function bindCallback() {
  $('#cb-save').onclick = async (ev) => {
    ev.target.disabled = true;
    try { await api('api-callback-save', { url: $('#cb-url').value }); toast($('#cb-url').value.trim() ? 'Saved' : 'Switched off'); ST = await api('api-status'); renderCallback(); }
    catch (e) { toast(e.message, true); } finally { ev.target.disabled = false; }
  };
  $('#cb-test').onclick = async (ev) => {
    ev.target.disabled = true;
    try { const r = await api('api-callback-test'); toast(r.ok ? 'Your server answered OK (HTTP ' + r.status + ')' : 'Your server answered HTTP ' + r.status, !r.ok); ST = await api('api-status'); renderCallback(); }
    catch (e) { toast(e.message, true); } finally { ev.target.disabled = false; }
  };
}

async function load() {
  try { ST = await api('api-status'); renderStatus(); if (ST.state === 'enabled') { renderDocs(); loadPrices(); renderCallback(); } }
  catch (e) { $('#status').textContent = e.message; }
}
window.addEventListener('load', () => { bindCallback(); load(); });
