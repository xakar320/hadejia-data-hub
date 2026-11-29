// js/verification-history.js — permanent history. GET / PDF / JPG / PRINT re-read the stored
// result (id-get): the provider is never called again and the wallet is never touched.
const PAGE = 20;
let offset = 0, rowsCache = {}, timer = null;

async function init() {
  if (!(await idSession())) return;
  try {
    const svcs = (await idApi('id-services')).data;
    $('#f-svc').innerHTML = '<option value="">All types</option>' + svcs.map(s => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join('');
  } catch (e) { /* filter just stays empty */ }
  $('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(true), 350); });
  $('#f-status').onchange = $('#f-svc').onchange = () => load(true);
  $('#more').onclick = () => load(false);
  load(true);
}

async function load(reset) {
  if (reset) { offset = 0; $('#list').innerHTML = '<div class="card">Loading…</div>'; }
  try {
    const { data } = await idApi('id-history', { search: $('#q').value, status: $('#f-status').value, service: $('#f-svc').value, limit: PAGE, offset });
    if (reset) $('#list').innerHTML = '';
    if (reset && !data.rows.length) { $('#list').innerHTML = '<div class="card">No verification records found.</div>'; $('#more').style.display = 'none'; return; }
    data.rows.forEach(r => { rowsCache[r.id] = r; $('#list').appendChild(card(r)); });
    offset += data.rows.length;
    $('#more').style.display = offset < data.total ? 'block' : 'none';
  } catch (e) { $('#list').innerHTML = '<div class="card">' + esc(e.message) + '</div>'; }
}

function card(r) {
  const d = document.createElement('div'); d.className = 'hrow';
  const ok = r.status === 'success';
  d.innerHTML = `
    <div class="top">
      <div><div class="who">${esc(r.subject_name || r.service_name)}</div>
        <div class="meta">${esc(r.service_name)}${r.id_masked ? ' · ' + esc(r.id_masked) : ''}</div>
        <div class="meta">${esc(r.report_id)}</div><div class="meta">${esc(fmtDate(r.created_at))}</div></div>
      <div style="text-align:right;"><div class="amt">₦${money(r.amount)}</div>${stBadge(r.status)}${r.refunded ? '<div class="meta">refunded</div>' : ''}</div>
    </div>
    ${!ok && r.error ? `<div class="meta" style="margin-top:6px;">${esc(r.error)}</div>` : ''}
    <div class="row-actions">
      <button class="btn btn-primary sm" data-a="get">GET / VIEW</button>
      ${ok ? '<button class="btn btn-ghost sm" data-a="pdf">PDF</button><button class="btn btn-ghost sm" data-a="jpg">JPG</button><button class="btn btn-ghost sm" data-a="print">PRINT</button>' : ''}
    </div>`;
  d.querySelectorAll('button').forEach(b => b.onclick = () => act(r, b));
  return d;
}

async function act(r, btn) {
  if (btn.dataset.a === 'get') { location.href = 'verification-result.html?id=' + encodeURIComponent(r.id); return; }
  const old = btn.textContent; btn.disabled = true; btn.textContent = '…';
  try {
    const rec = (await idApi('id-get', { id: r.id })).data;     // free: reads the saved result
    if (btn.dataset.a === 'pdf') await HDHDoc.toPdf(rec);
    else if (btn.dataset.a === 'jpg') await HDHDoc.toJpg(rec);
    else HDHDoc.print(rec);
  } catch (e) { toast(e.message, 'err'); }
  btn.disabled = false; btn.textContent = old;
}

init();
