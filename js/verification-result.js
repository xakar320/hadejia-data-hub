let rec = null;

async function init() {
  try {
    if (!(await idSession())) return;
    const id = new URLSearchParams(location.search).get('id');
    if (!id) { $('#box').textContent = 'No record selected.'; return; }
    rec = (await idApi('id-get', { id: id })).data;
    render();
    // a submitted request (IPE clearance, NIN modification): look for the answer as soon as the page opens
    if (rec.status === 'pending' && rec.can_check) await checkNow(true);
  } catch (e) {
    $('#box').innerHTML = esc(e.message) + '<div class="btn-col"><a class="btn btn-primary" style="text-align:center;text-decoration:none;" href="verification-history.html">Back to History</a></div>';
  }
}

async function checkNow(quiet) {
  const b = $('#b-check');
  if (b) { b.disabled = true; b.textContent = 'Checking…'; }
  try {
    const c = await idApi('id-check', { id: rec.id });
    rec = (await idApi('id-get', { id: rec.id })).data;
    render();
    if (!quiet || rec.status !== 'pending') toast(rec.status === 'pending' ? 'Still processing. Please check again in a few minutes.' : c.message);
  } catch (e) {
    if (!quiet) toast(e.message, 'err');
    if (b) { b.disabled = false; b.textContent = '🔄 Check status'; }
  }
}

function render() {
  const ok = rec.status === 'success', pend = rec.status === 'pending';
  const req = !!rec.async;
  const fields = (rec.result && rec.result.fields) || [];
  const isNin = ['nin', 'nin_slip', 'nin_phone', 'nin_tracking', 'nin_demography', 'vnin'].includes(rec.service_code);
  const kv = function (k, v) { return '<div class="kv"><span class="k">' + esc(k) + '</span><span class="v">' + esc(v) + '</span></div>'; };
  $('#box').innerHTML =
    '<div class="result-head"><div class="big">' + (ok ? '✅' : pend ? '⏳' : '❌') + '</div>' +
    '<h2>' + (req ? (ok ? 'Request Completed' : pend ? 'Request Processing' : 'Request Failed') : (ok ? 'Verification Successful' : pend ? 'Verification Processing' : 'Verification Failed')) + '</h2></div>' +
    (rec.photo_data_url ? '<img class="photo" src="' + esc(rec.photo_data_url) + '" alt="Photo">' : '') +
    kv('Customer Name', rec.customer_name) +
    (ok && rec.subject_name ? kv('Verified Person', rec.subject_name) : '') +
    kv('Report ID', rec.report_id) +
    kv('Verification Type', rec.service_name) +
    kv('Date and Time', fmtDate(rec.created_at)) +
    kv(req ? 'Request status' : 'Verified status', req ? (ok ? 'COMPLETED' : pend ? 'PROCESSING' : 'FAILED') : (ok ? 'VERIFIED' : pend ? 'PENDING' : 'NOT VERIFIED')) +
    kv('Amount', '₦' + money(rec.amount) + (rec.refunded ? ' (refunded)' : '')) +
    (!ok && rec.error ? kv('Reason', rec.error) : '') +
    (ok && fields.length ? '<h3 style="margin:16px 0 4px;font-size:15px;">Details</h3>' + fields.map(function (f) { return kv(f.label, f.value); }).join('') : '') +
    (pend && rec.can_check ? '<p class="disclaimer">Your request has been sent. Press Check status to see the result. If it is not successful, your money is refunded automatically.</p>' : '') +
    '<div class="btn-col no-print">' +
      (pend && rec.can_check ? '<button class="btn btn-primary" id="b-check">🔄 Check status</button>' : '') +
      (ok && isNin ? '<button class="btn btn-green" id="b-prem-pdf" style="background:#008751;color:#fff;font-weight:bold;">🪪 Download Premium Card (PDF)</button>' : '') +
      (ok && isNin ? '<button class="btn btn-green" id="b-prem-jpg" style="background:#006B3F;color:#fff;">🖼 Download Premium Card (JPG)</button>' : '') +
      (ok && isNin ? '<button class="btn btn-primary" id="b-imp-pdf" style="background:#1B2540;color:#C6F135;font-weight:bold;">📄 Download Improved NIN Slip (PDF)</button>' : '') +
      (ok && isNin ? '<button class="btn btn-primary" id="b-imp-jpg">🖼 Download Improved NIN Slip (JPG)</button>' : '') +
      (ok ? '<button class="btn btn-ghost" id="b-pdf">⬇ Verification Report (PDF)</button>' : '') +
      (ok ? '<button class="btn btn-ghost" id="b-jpg">🖼 Verification Report (JPG)</button>' : '') +
      (ok ? '<button class="btn btn-ghost" id="b-print">🖨 Print</button>' : '') +
      '<a class="btn btn-ghost" style="text-align:center;text-decoration:none;" href="verification-history.html">Back to History</a>' +
    '</div>';
  const on = function (id, fn) {
    const b = $(id);
    if (b) b.onclick = async function () { b.disabled = true; try { await fn(); } catch (e) { toast(e.message, 'err'); } b.disabled = false; };
  };
  const cb = $('#b-check'); if (cb) cb.onclick = function () { checkNow(false); };
  on('#b-prem-pdf', function () { return window.HDHDoc.toPremiumPdf(rec); });
  on('#b-prem-jpg', function () { return window.HDHDoc.toPremiumJpg(rec); });
  on('#b-imp-pdf', function () { return window.HDHDoc.toImprovedSlipPdf(rec); });
  on('#b-imp-jpg', function () { return window.HDHDoc.toImprovedSlipJpg(rec); });
  on('#b-pdf', function () { return window.HDHDoc.toPdf(rec); });
  on('#b-jpg', function () { return window.HDHDoc.toJpg(rec); });
  on('#b-print', async function () { return window.HDHDoc.print(rec); });
}

init();
