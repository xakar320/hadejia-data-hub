// js/receipt.js — downloads a transaction receipt as a JPG picture (with the company logo).

function hdhReceiptModel(tx) {
  const money = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const when = tx.created_at ? new Date(tx.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : '-';
  const type = String(tx.type || 'Transaction').replace(/_/g, ' ');
  const status = String(tx.status || '').toLowerCase();
  const details = [tx.network, tx.recipient].filter(Boolean).join(' · ');
  const rows = [['Type', type.charAt(0).toUpperCase() + type.slice(1)]];
  if (details) rows.push(['Details', details]);
  rows.push(['Reference', String(tx.provider_reference || tx.id || '-'), true]);     // true = long text, may wrap anywhere
  rows.push(['Date', when]);
  return { amount: money(tx.amount), status: status || 'unknown', rows, fileTag: String(tx.provider_reference || tx.id || 'tx').replace(/[^A-Za-z0-9]/g, '').slice(-10) };
}

const HDH_RC = { navy: '#1B2540', lime: '#C6F135', gray: '#64748B', ink: '#0F172A', line: '#E2E8F0', ok: '#2e7d32', bad: '#d32f2f', wait: '#b7791f', off: '#64748B' };

function hdhWrap(g, text, maxW, anywhere) {
  const out = [];
  if (anywhere) {                                       // references have no spaces: break by letters
    let cur = '';
    for (const ch of String(text)) { if (g.measureText(cur + ch).width > maxW && cur) { out.push(cur); cur = ch; } else cur += ch; }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  }
  let line = '';
  String(text).split(/\s+/).forEach((w) => { const t = line ? line + ' ' + w : w; if (g.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t; });
  if (line) out.push(line);
  return out.length ? out : [''];
}

/** Draws the receipt. Pass draw=false to only measure the height. */
function hdhDrawReceipt(g, logo, m, draw) {
  const W = 360, pad = 24;
  let y = 0;
  if (draw) {
    g.fillStyle = HDH_RC.navy; g.fillRect(0, 0, W, 76);
    g.fillStyle = HDH_RC.lime; g.fillRect(0, 76, W, 4);
    if (logo) { g.save(); g.beginPath(); g.arc(46, 38, 22, 0, Math.PI * 2); g.closePath(); g.clip(); g.drawImage(logo, 24, 16, 44, 44); g.restore(); g.beginPath(); g.arc(46, 38, 22, 0, Math.PI * 2); g.strokeStyle = HDH_RC.lime; g.lineWidth = 1.5; g.stroke(); }
    g.textAlign = 'left'; g.fillStyle = '#fff'; g.font = 'bold 17px Arial'; g.fillText('Hadejia Data Hub', logo ? 80 : pad, 36);
    g.fillStyle = HDH_RC.lime; g.font = '12px Arial'; g.fillText('Transaction receipt', logo ? 80 : pad, 56);
  }
  y = 112;
  const color = m.status === 'success' ? HDH_RC.ok : m.status === 'failed' ? HDH_RC.bad : m.status === 'pending' ? HDH_RC.wait : HDH_RC.off;
  const label = m.status === 'success' ? '✓ SUCCESSFUL' : m.status === 'failed' ? '✕ FAILED' : m.status === 'pending' ? '⏳ PENDING' : m.status.toUpperCase();
  if (draw) {
    g.textAlign = 'center'; g.fillStyle = color; g.font = 'bold 14px Arial'; g.fillText(label, W / 2, y);
    g.fillStyle = HDH_RC.ink; g.font = 'bold 30px "Courier New", monospace'; g.fillText(m.amount, W / 2, y + 40);
  }
  y += 64;
  if (draw) { g.strokeStyle = HDH_RC.line; g.lineWidth = 1; g.beginPath(); g.moveTo(pad, y); g.lineTo(W - pad, y); g.stroke(); }
  y += 24;
  m.rows.forEach((r) => {
    g.font = r[2] ? '12px "Courier New", monospace' : 'bold 13px Arial';
    const lines = hdhWrap(g, r[1], 200, !!r[2]);
    if (draw) {
      g.textAlign = 'left'; g.fillStyle = HDH_RC.gray; g.font = '12px Arial'; g.fillText(r[0], pad, y);
      g.textAlign = 'right'; g.fillStyle = HDH_RC.ink; g.font = r[2] ? 'bold 12px "Courier New", monospace' : 'bold 13px Arial';
      lines.forEach((ln, i) => g.fillText(ln, W - pad, y + i * 16));
    }
    y += Math.max(lines.length, 1) * 16 + 14;
    if (draw) { g.strokeStyle = HDH_RC.line; g.beginPath(); g.moveTo(pad, y - 8); g.lineTo(W - pad, y - 8); g.stroke(); }
  });
  y += 10;
  if (draw) {
    g.textAlign = 'center'; g.fillStyle = HDH_RC.ink; g.font = 'bold 12px Arial'; g.fillText('Thank you for choosing Hadejia Data Hub', W / 2, y);
    g.fillStyle = HDH_RC.gray; g.font = '11px Arial';
    g.fillText('Keep this receipt as proof of your transaction.', W / 2, y + 18);
    g.fillText('Generated ' + new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }), W / 2, y + 34);
  }
  return y + 56;
}

function hdhLoadReceiptLogo() {
  return new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = 'icons/icon-192.png'; });
}

async function hdhReceiptJpg(tx) {
  const m = hdhReceiptModel(tx), logo = await hdhLoadReceiptLogo(), S = 3;
  const probe = document.createElement('canvas').getContext('2d');
  const H = Math.ceil(hdhDrawReceipt(probe, logo, m, false));
  const c = document.createElement('canvas'); c.width = 360 * S; c.height = H * S;
  const g = c.getContext('2d'); g.scale(S, S);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 360, H);
  hdhDrawReceipt(g, logo, m, true);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.95));
  if (!blob) throw new Error('Could not make the picture');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'HDH-receipt-' + m.fileTag + '.jpg';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

if (typeof module !== 'undefined') module.exports = { hdhReceiptModel, hdhDrawReceipt, hdhWrap };
