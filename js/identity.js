// js/identity.js — services dashboard + verify form. Price shown is for display;
// the server re-reads the price from the database before charging.
let services = [];
let busy = false;

async function init() {
  const s = await idSession(); if (!s) return;
  const { data: p } = await client.from('users').select('wallet_balance').eq('id', s.user.id).maybeSingle();
  if (p) $('#wallet-balance').textContent = '₦' + money(p.wallet_balance);
  try {
    services = (await idApi('id-services')).data;
    render();
  } catch (e) {
    $('#svc-box').innerHTML = '<div class="card" style="grid-column:1/-1;">' + esc(e.message) + '</div>';
  }
}

function render() {
  const isMod = (s) => s.category === 'nin_modification' || /^nin_mod_/.test(s.code);
  const normal = services.filter(s => !isMod(s));
  const mods = services.filter(isMod);
  let html = normal.map(s => {
    const tag = s.state === 'available' ? '<span class="tag ok">AVAILABLE</span>'
      : s.state === 'not_configured' ? '<span class="tag nc">NOT CONFIGURED</span>'
      : '<span class="tag dis">UNAVAILABLE</span>';
    const price = s.price > 0 ? '₦' + money(s.price) : 'Price not set';
    return `<div class="svc ${s.state === 'available' ? '' : 'off'}" data-code="${esc(s.code)}">
      <div class="ic">${esc(s.icon || '🪪')}</div><div class="nm">${esc(s.name)}</div>
      <div class="pr">${price}</div>${tag}</div>`;
  }).join('');
  if (mods.length) {
    // all NIN modification services live on their own page
    const open = mods.filter(s => s.state === 'available');
    const prices = open.map(s => s.price).filter(p => p > 0);
    const from = prices.length ? 'From ₦' + money(Math.min.apply(null, prices)) : 'Price not set';
    html += `<div class="svc ${open.length ? '' : 'off'}" data-link="nin-modification.html">
      <div class="ic">✏️</div><div class="nm">NIN Modification</div>
      <div class="pr">${from}</div>${open.length ? '<span class="tag ok">AVAILABLE</span>' : '<span class="tag dis">UNAVAILABLE</span>'}</div>`;
  }
  $('#svc-box').innerHTML = html;
  document.querySelectorAll('.svc').forEach(el => el.addEventListener('click', () => {
    if (el.dataset.link) {
      if (el.classList.contains('off')) toast('NIN Modification is currently unavailable', 'err');
      else location.href = el.dataset.link;
      return;
    }
    const s = services.find(x => x.code === el.dataset.code);
    if (s.state === 'available') openSheet(s);
    else toast(s.state === 'not_configured' ? s.name + ' is not configured yet' : s.name + ' is currently unavailable', 'err');
  }));
}

function closeSheet() { $('#sheet-bd').classList.remove('open'); }
$('#sheet-bd').addEventListener('click', (e) => { if (e.target.id === 'sheet-bd') closeSheet(); });

function openSheet(s) {
  const reqRef = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('r' + Date.now() + Math.random().toString(36).slice(2, 10));
  $('#sheet').innerHTML = `
    <h3>${esc(s.icon)} ${esc(s.name)}</h3>
    <div class="sub">${esc(s.description || '')}</div>
    ${(s.input_fields || []).map(f => (Array.isArray(f.options) && f.options.length)
      ? `<div class="field"><label>${esc(f.label || f.key)}</label>
      <select data-key="${esc(f.key)}">${f.options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select></div>`
      : `<div class="field"><label>${esc(f.label || f.key)}</label>
      <input data-key="${esc(f.key)}" inputmode="${/^\^\[0-9\]/.test(f.pattern || '') ? 'numeric' : 'text'}" autocomplete="off" placeholder="${esc(f.hint || '')}"></div>`).join('')}
    <div class="cost"><span>Price</span><strong class="mono">₦${money(s.price)}</strong></div>
    <button class="btn btn-primary" id="go-btn">Verify now</button>
    <button class="btn btn-ghost" id="cancel-btn" style="margin-top:8px;">Cancel</button>
    <p class="note">You will be charged ₦${money(s.price)} once, only for this verification.</p>`;
  $('#sheet-bd').classList.add('open');
  $('#cancel-btn').onclick = closeSheet;
  $('#go-btn').onclick = () => submit(s, reqRef);
  const first = $('#sheet input'); if (first) first.focus();
}

async function submit(s, reqRef) {
  if (busy) return;
  const fields = {};
  document.querySelectorAll('#sheet [data-key]').forEach(i => { fields[i.dataset.key] = i.value.trim(); });
  for (const f of (s.input_fields || [])) {
    if (f.pattern && !new RegExp(f.pattern).test(fields[f.key] || '')) { toast((f.label || f.key) + ' is not valid' + (f.hint ? ' (' + f.hint + ')' : ''), 'err'); return; }
  }
  const pin = await hdhRequestPin();
  if (!pin) return;
  busy = true;
  const btn = $('#go-btn'); btn.disabled = true; btn.textContent = 'Verifying… please wait';
  try {
    const { data, message } = await idApi('id-verify', { service: s.code, fields, pin, request_ref: reqRef });
    closeSheet();
    if (data.status === 'pending') { toast(message); setTimeout(() => location.href = 'verification-result.html?id=' + encodeURIComponent(data.id), 1500); }
    else location.href = 'verification-result.html?id=' + encodeURIComponent(data.id);
  } catch (e) {
    toast(e.message, 'err'); btn.disabled = false; btn.textContent = 'Verify now';
  } finally { busy = false; }
}

init();
