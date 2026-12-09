// js/nin-modification.js — NIN Modification request form.
// Every field code is its own service in the database (own price, own ON/OFF switch).
// The price shown here is for display only; the server re-reads it before charging.
let modServices = [];
let current = null;
let busy = false;
let balance = 0;
let reqRef = newRef();

function newRef() {
  return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('r' + Date.now() + Math.random().toString(36).slice(2, 10));
}

async function init() {
  const s = await idSession(); if (!s) return;
  try {
    const { data: p } = await client.from('users').select('wallet_balance').eq('id', s.user.id).maybeSingle();
    if (p) { balance = Number(p.wallet_balance || 0); $('#wallet-balance').textContent = '₦' + money(balance); }
  } catch (e) { /* balance is only for display */ }
  try {
    const all = (await idApi('id-services')).data;
    modServices = all.filter(x => x.category === 'nin_modification' || /^nin_mod_/.test(x.code));
    if (!modServices.length) { $('#form-card').textContent = 'NIN Modification is not available yet.'; return; }
    renderForm();
  } catch (e) {
    $('#form-card').textContent = e.message;
  }
}

function optionalField(f) {
  try { return !!(f.pattern && new RegExp(f.pattern).test('')); } catch (e) { return false; }
}

function renderForm() {
  const opts = modServices.map(s => {
    const ok = s.state === 'available';
    return `<option value="${esc(s.code)}" ${ok ? '' : 'disabled'}>${esc(s.name)} (${s.price > 0 ? '₦' + money(s.price) : 'price not set'})${ok ? '' : ' - unavailable'}</option>`;
  }).join('');
  $('#form-card').innerHTML = `
    <h2>✏️ NIN Modification Request</h2>
    <div class="sub">Submit your request below. Make sure every detail is correct before you submit.</div>
    <div class="field"><label>Select modification field <span class="req">*</span></label>
      <select id="mod-svc"><option value="">-- Select field --</option>${opts}</select></div>
    <div id="dyn"></div>
    <div id="after" style="display:none;">
      <div class="cost"><span>Service fee</span><strong class="mono" id="fee">₦0</strong></div>
      <details><summary>Guide</summary><ul>
        <li>The NIN must be 11 digits.</li>
        <li>Type every name exactly the way you want it to appear.</li>
        <li>Give a clear reason for the change.</li>
        <li>Processing can take some time. Open the request from "My requests" and press Check status.</li>
        <li>If the request is not successful, the money is refunded automatically.</li>
      </ul></details>
      <label class="agree"><input type="checkbox" id="agree"><span>I confirm that the information I provided is accurate and I agree to the NIN policy.</span></label>
      <button class="btn btn-primary" id="go-btn" disabled>Submit request</button>
    </div>`;
  $('#mod-svc').onchange = onPick;
}

function fieldHtml(f) {
  const star = optionalField(f) ? '' : ' <span class="req">*</span>';
  const label = `<label>${esc(f.label || f.key)}${star}</label>`;
  const hint = esc(f.hint || '');
  if (Array.isArray(f.options) && f.options.length) {
    return `<div class="field">${label}<select data-key="${esc(f.key)}"><option value="">-- Select --</option>${f.options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select></div>`;
  }
  if (f.type === 'textarea' || f.key === 'reason') {
    return `<div class="field">${label}<textarea data-key="${esc(f.key)}" placeholder="${hint || 'Why are you making this change?'}"></textarea></div>`;
  }
  const numeric = /^\^\[0-9\]/.test(f.pattern || '');
  return `<div class="field">${label}<input data-key="${esc(f.key)}" inputmode="${numeric ? 'numeric' : 'text'}" autocomplete="off" placeholder="${hint}"></div>`;
}

function onPick() {
  const code = $('#mod-svc').value;
  current = modServices.find(s => s.code === code) || null;
  if (!current) { $('#dyn').innerHTML = ''; $('#after').style.display = 'none'; return; }
  const fields = current.input_fields || [];
  // NIN first, the reason last, everything else in between
  const ordered = fields.filter(f => f.key === 'nin')
    .concat(fields.filter(f => f.key !== 'nin' && f.key !== 'reason'))
    .concat(fields.filter(f => f.key === 'reason'));
  $('#dyn').innerHTML = ordered.map(fieldHtml).join('');
  $('#fee').textContent = '₦' + money(current.price);
  $('#after').style.display = 'block';
  const agree = $('#agree'); agree.checked = false;
  const go = $('#go-btn'); go.disabled = true;
  agree.onchange = () => { go.disabled = !agree.checked; };
  go.onclick = submit;
}

async function submit() {
  if (busy || !current) return;
  const fields = {};
  document.querySelectorAll('#dyn [data-key]').forEach(i => { fields[i.dataset.key] = String(i.value || '').trim(); });
  for (const f of (current.input_fields || [])) {
    const v = fields[f.key] || '';
    if (!v && optionalField(f)) continue;
    if (!v) { toast((f.label || f.key) + ' is required', 'err'); return; }
    if (f.pattern && !new RegExp(f.pattern).test(v)) { toast((f.label || f.key) + ' is not valid' + (f.hint ? ' (' + f.hint + ')' : ''), 'err'); return; }
  }
  if (balance && current.price > balance) { toast('Your wallet balance is not enough. Please fund your wallet.', 'err'); return; }
  const pin = await hdhRequestPin();
  if (!pin) return;
  busy = true;
  const btn = $('#go-btn'); btn.disabled = true; btn.textContent = 'Submitting… please wait';
  try {
    const { data, message } = await idApi('id-verify', { service: current.code, fields: fields, pin: pin, request_ref: reqRef });
    reqRef = newRef();
    toast(message || 'Request submitted');
    setTimeout(() => { location.href = 'verification-result.html?id=' + encodeURIComponent(data.id); }, 900);
  } catch (e) {
    toast(e.message, 'err'); btn.disabled = false; btn.textContent = 'Submit request';
  } finally { busy = false; }
}

init();
