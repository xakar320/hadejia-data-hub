// js/identity-doc.js — builds PDF / JPG / print copies of an ALREADY STORED result.
// It only uses data the server already saved (id-get). No provider call, no charge.
// The report is a Hadejia Data Hub verification report — NOT an official NIMC/NIBSS document.
const HDHDoc = (function () {
  const NOTE = 'Hadejia Data Hub verification report. Generated from the provider response. This is not an official NIMC / NIBSS document.';

  function rows(r) {
    const base = [
      ['Report ID', r.report_id], ['Verification Type', r.service_name], ['Customer Name', r.customer_name],
      ['Status', r.status === 'success' ? 'VERIFIED' : String(r.status).toUpperCase()], ['Date', new Date(r.created_at).toLocaleString('en-NG')]
    ];
    const res = (r.result && r.result.fields) || [];
    return { base, res, name: (r.result && r.result.name) || r.subject_name || '' };
  }

  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  function loadImg(src) {
    return new Promise((ok) => { if (!src) return ok(null); const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
  }

  async function toJpg(r) {
    const { base, res, name } = rows(r);
    const photo = await loadImg(r.photo_data_url);
    const W = 900, pad = 40, lh = 40;
    const all = base.concat(res.map(f => [f.label, f.value]));
    const H = 260 + (name ? 60 : 0) + all.length * lh + 120;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1B2540'; g.fillRect(0, 0, W, 120);
    g.fillStyle = '#C6F135'; g.fillRect(0, 120, W, 8);
    g.fillStyle = '#fff'; g.font = 'bold 34px sans-serif'; g.fillText('Hadejia Data Hub', pad, 58);
    g.font = '22px sans-serif'; g.fillText('Verification Report — ' + (r.status === 'success' ? 'Successful' : r.status), pad, 94);
    let y = 170;
    if (photo) { g.drawImage(photo, W - pad - 150, 150, 150, 180); }
    if (name) { g.fillStyle = '#14201C'; g.font = 'bold 30px sans-serif'; g.fillText(name, pad, y); y += 50; }
    g.font = '22px sans-serif';
    all.forEach(([k, v]) => {
      g.fillStyle = '#6a746d'; g.fillText(String(k), pad, y);
      g.fillStyle = '#14201C'; g.font = 'bold 22px sans-serif';
      const val = String(v == null ? '' : v); const lim = photo && y < 340 ? 22 : 36;
      g.fillText(val.length > lim ? val.slice(0, lim - 1) + '…' : val, 330, y);
      g.font = '22px sans-serif'; y += lh;
    });
    g.fillStyle = '#6a746d'; g.font = '16px sans-serif';
    const words = NOTE.split(' '); let line = '', ly = H - 70;
    words.forEach(w => { if (g.measureText(line + w).width > W - 2 * pad) { g.fillText(line, pad, ly); line = ''; ly += 22; } line += w + ' '; });
    g.fillText(line, pad, ly);
    return new Promise((ok) => c.toBlob(b => { save(b, r.report_id + '.jpg'); ok(); }, 'image/jpeg', 0.92));
  }

  async function toPdf(r) {
    if (!window.jspdf) throw new Error('PDF tool could not load. Check your connection and try again.');
    const { base, res, name } = rows(r);
    const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    const pw = 595; const m = 40; let y = 0;
    doc.setFillColor(27, 37, 64); doc.rect(0, 0, pw, 80, 'F');
    doc.setFillColor(198, 241, 53); doc.rect(0, 80, pw, 5, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(22); doc.text('Hadejia Data Hub', m, 40);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(12); doc.text('Verification Report - ' + (r.status === 'success' ? 'Successful' : r.status), m, 62);
    y = 120; doc.setTextColor(20, 32, 28);
    if (r.photo_data_url) { try { doc.addImage(r.photo_data_url, 'JPEG', pw - m - 90, 105, 90, 110); } catch (e) { /* skip photo */ } }
    if (name) { doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text(name, m, y); y += 28; }
    doc.setFontSize(11);
    base.concat(res.map(f => [f.label, f.value])).forEach(([k, v]) => {
      if (y > 780) { doc.addPage(); y = 50; }
      doc.setFont('helvetica', 'normal'); doc.setTextColor(106, 116, 109); doc.text(String(k), m, y);
      doc.setFont('helvetica', 'bold'); doc.setTextColor(20, 32, 28);
      const lines = doc.splitTextToSize(String(v == null ? '' : v), 260);
      doc.text(lines, 200, y); y += 18 * Math.max(lines.length, 1);
    });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(106, 116, 109);
    doc.text(doc.splitTextToSize(NOTE, pw - 2 * m), m, 810);
    save(doc.output('blob'), r.report_id + '.pdf');
  }

  function print(r) {
    const { base, res, name } = rows(r);
    const all = base.concat(res.map(f => [f.label, f.value]));
    const e = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const w = window.open('', '_blank');
    if (!w) { alert('Allow pop-ups to print, or use Download PDF.'); return; }
    w.document.write(`<!doctype html><title>${e(r.report_id)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
      <body style="font-family:Arial,sans-serif;max-width:640px;margin:20px auto;padding:0 14px;color:#14201C">
      <div style="background:#1B2540;color:#fff;padding:18px;border-bottom:6px solid #C6F135"><b style="font-size:22px">Hadejia Data Hub</b><br>Verification Report</div>
      ${r.photo_data_url ? `<img src="${r.photo_data_url}" style="float:right;width:90px;margin:14px 0 0 10px;border:1px solid #ccc">` : ''}
      ${name ? `<h2>${e(name)}</h2>` : ''}
      ${all.map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:12px;border-bottom:1px dashed #ccc;padding:7px 0"><span style="color:#666">${e(k)}</span><b style="text-align:right">${e(v)}</b></div>`).join('')}
      <p style="font-size:11px;color:#666;margin-top:18px">${e(NOTE)}</p>
      <script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body>`);
    w.document.close();
  }

  return { toJpg, toPdf, print };
})();
