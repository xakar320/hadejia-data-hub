// js/verification-result.js — shows a stored result. Reading is free: no provider call, no debit.
let rec = null;

async function init() {
  if (!(await idSession())) return;
  const id = new URLSearchParams(location.search).get('id');
  if (!id) { $('#box').textContent = 'No record selected.'; return; }
  try {
    rec = (await idApi('id-get', { id })).data;
    render();
  } catch (e) { $('#box').innerHTML = esc(e.message) + '<div class="btn-col"><a class="btn btn-primary" style="text-align:center;text-decoration:none;" href="verification-history.html">Back to History</a></div>'; }
}

function render() {
  const ok = rec.status === 'success', pend = rec.status === 'pending';
  const fields = (rec.result && rec.result.fields) || [];
  const kv = (k, v) => `<div class="kv"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`;
  $('#box').innerHTML = `
    <div class="result-head">
      <div class="big">${ok ? '✅' : pend ? '⏳' : '❌'}</div>
      <h2>${ok ? 'Verification Successful' : pend ? 'Verification Processing' : 'Verification Failed'}</h2>
    </div>
    ${rec.photo_data_url ? `<img class="photo" src="${esc(rec.photo_data_url)}" alt="Photo">` : ''}
    ${kv('Customer Name', rec.customer_name)}
    ${ok && rec.subject_name ? kv('Verified Person', rec.subject_name) : ''}
    ${kv('Report ID', rec.report_id)}
    ${kv('Verification Type', rec.service_name)}
    ${kv('Slip Type', rec.has_slip ? 'Provider slip (PDF)' : 'Verification report')}
    ${kv('Date and Time', fmtDate(rec.created_at))}
    ${kv('Verified status', ok ? 'VERIFIED' : pend ? 'PENDING' : 'NOT VERIFIED')}
    ${kv('Amount', '₦' + money(rec.amount) + (rec.refunded ? ' (refunded)' : ''))}
    ${!ok && rec.error ? kv('Reason', rec.error) : ''}
    ${ok && fields.length ? '<h3 style="margin:16px 0 4px;font-size:15px;">Details</h3>' + fields.map(f => kv(f.label, f.value)).join('') : ''}
    ${pend ? '<p class="disclaimer">We are still confirming this with the provider. You will not be charged twice.</p>' : ''}
    <div class="btn-col no-print">
      ${ok && rec.has_slip ? '<button class="btn btn-green" id="b-slip">⬇ Download Slip</button>' : ''}
      ${ok ? '<button class="btn btn-primary" id="b-pdf">⬇ Download PDF</button>' : ''}
      ${ok ? '<button class="btn btn-primary" id="b-jpg">🖼 Download JPG</button>' : ''}
      ${ok && rec.has_photo ? '<button class="btn btn-ghost" id="b-photo">⬇ Download Photo</button>' : ''}
      ${ok ? '<button class="btn btn-ghost" id="b-print">🖨 Print</button>' : ''}
      <a class="btn btn-ghost" style="text-align:center;text-decoration:none;" href="verification-history.html">Back to History</a>
    </div>
    <p class="disclaimer">Downloading again is free — no new charge and no new request to the provider.</p>`;
  const on = (id, fn) => { const b = $(id); if (b) b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { toast(e.message, 'err'); } b.disabled = false; }; };
  on('#b-pdf', () => HDHDoc.toPdf(rec));
  on('#b-jpg', () => HDHDoc.toJpg(rec));
  on('#b-print', async () => HDHDoc.print(rec));
  on('#b-slip', () => stored('slip'));
  on('#b-photo', () => stored('photo'));
}

async function stored(kind) {
  const { data } = await idApi('id-doc', { id: rec.id, kind });
  const a = document.createElement('a'); a.href = data.url; a.download = data.filename; document.body.appendChild(a); a.click(); a.remove();
}

init();
