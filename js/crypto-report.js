// js/crypto-report.js — PDF report of the trading bot (with the company logo).
// Works for demo and live accounts. Amounts are shown in the currency the customer picked.

function hdhPdfText(s) {          // the PDF's built-in font only knows basic Latin letters
  const map = { 'ɗ': 'd', 'Ɗ': 'D', 'ƙ': 'k', 'Ƙ': 'K', 'ɓ': 'b', 'Ɓ': 'B', 'ƴ': 'y', 'Ƴ': 'Y', '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...' };
  return String(s == null ? '' : s).normalize('NFC').replace(/[ɗƊƙƘɓƁƴƳ’‘“”–—…]/g, (c) => map[c]).replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

function hdhMoneyPdf(usd, currency, rate) {
  const n = Number(usd || 0), sg = n < 0 ? '-' : '', a = Math.abs(n);
  if (currency === 'NGN') return sg + 'NGN ' + (a * Number(rate || 0)).toLocaleString('en-NG', { maximumFractionDigits: 0 });
  if (currency === 'USD') return sg + '$' + a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return sg + a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' USDT';
}

const HDH_PX = (n) => { n = Number(n); return !Number.isFinite(n) ? '-' : n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toPrecision(5); };

/** Turns the overview + history from the server into the numbers and rows of the report. */
function hdhCryptoReportData(OV, H) {
  const cur = OV.account.display_currency, rate = OV.settings.usd_ngn_rate, m = (x) => hdhMoneyPdf(x, cur, rate);
  const n = OV.numbers, demo = OV.account.mode === 'demo';
  const closed = (H.trades || []).filter(t => t.status === 'closed' && t.realized_pnl != null)
    .sort((x, y) => new Date(y.closed_at || y.opened_at) - new Date(x.closed_at || x.opened_at));
  const pnls = closed.map(t => Number(t.realized_pnl));
  const wins = pnls.filter(x => x > 0), losses = pnls.filter(x => x <= 0);
  const gw = wins.reduce((a, b) => a + b, 0), gl = -losses.reduce((a, b) => a + b, 0);
  const winRate = closed.length ? wins.length / closed.length * 100 : 0;
  const reasons = {};
  closed.forEach(t => { const k = String(t.close_reason || 'other').replace(/_/g, ' '); reasons[k] = reasons[k] || { n: 0, pnl: 0 }; reasons[k].n++; reasons[k].pnl += Number(t.realized_pnl); });
  return {
    title: 'Trading bot report', modeLabel: demo ? 'DEMO - virtual money' : 'LIVE - real money', demo,
    generated: new Date().toLocaleString('en-NG', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    currencyLabel: cur,
    summary: [
      { label: 'Total investment', value: m(n.total_investment_usd) },
      { label: 'Portfolio value', value: m(n.portfolio_value_usd) },
      { label: 'Realized profit / loss', value: m(n.realized_pnl_usd), sign: Math.sign(n.realized_pnl_usd) },
      { label: 'Completed trades', value: String(n.completed_trades) },
      { label: 'Win rate (shown trades)', value: closed.length ? winRate.toFixed(1) + '%' : '-' },
      { label: 'Trading fees', value: m(n.fees_usd) },
      { label: 'Company share (' + OV.settings.platform_share_pct + '% of net profit)', value: m(n.commission_usd) },
      { label: 'Profit factor', value: closed.length ? (gl > 0 ? (gw / gl).toFixed(2) : (gw > 0 ? 'no losses' : '0')) : '-' }
    ],
    reasons: Object.keys(reasons).map(k => ({ reason: k, n: reasons[k].n, pnl: m(reasons[k].pnl), sign: Math.sign(reasons[k].pnl) })),
    closed: closed.map(t => ({
      date: new Date(t.closed_at || t.opened_at), symbol: t.symbol, reason: String(t.close_reason || '-').replace(/_/g, ' '),
      prices: HDH_PX(t.entry_price) + ' > ' + HDH_PX(t.exit_price), cost: m(t.cost_usdt), pnl: m(t.realized_pnl), sign: Math.sign(Number(t.realized_pnl))
    })),
    open: (OV.open_positions || []).map(p => ({ symbol: p.symbol, entry: HDH_PX(p.entry_price), now: p.price ? HDH_PX(p.price) : '-', pnl: p.pnl_usd == null ? '-' : m(p.pnl_usd), sign: Math.sign(Number(p.pnl_usd || 0)) })),
    notes: (demo ? ['DEMO MODE: all money in this report is virtual. Demo profit is not real money and cannot be withdrawn.'] : [])
      .concat(['Hadejia Data Hub does not promise or guarantee any profit. Past results do not predict future results.',
        'Trading fees and slippage are already included in the results. The company share is taken only from net realized profit, never when you are at a loss.',
        closed.length >= (H.trades || []).length && (H.trades || []).length >= 300 ? 'Only the latest 300 trades are listed.' : ''].filter(Boolean))
  };
}

const HC = { navy: [27, 37, 64], lime: [198, 241, 53], gray: [100, 116, 139], ink: [15, 23, 42], green: [46, 125, 50], red: [211, 47, 47], soft: [241, 245, 249] };
const hcColor = (sg) => (sg > 0 ? HC.green : sg < 0 ? HC.red : HC.ink);

function hdhDrawCryptoReport(doc, logo, d) {
  doc.setFillColor(...HC.navy); doc.rect(0, 0, 595, 70, 'F'); doc.setFillColor(...HC.lime); doc.rect(0, 70, 595, 3, 'F');
  if (logo) doc.addImage(logo, 'PNG', 36, 14, 42, 42);
  const hx = logo ? 90 : 36;
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.text('Hadejia Data Hub', hx, 36);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(...HC.lime); doc.text(hdhPdfText(d.title + ' - ' + d.modeLabel), hx, 54);

  doc.setFontSize(9); doc.setTextColor(...HC.gray);
  doc.text('Created: ' + hdhPdfText(d.generated), 559, 96, { align: 'right' });
  doc.text('Amounts in ' + hdhPdfText(d.currencyLabel), 559, 109, { align: 'right' });

  // summary boxes, 4 per row
  let y = 118;
  const w = (523 - 30) / 4;
  d.summary.forEach((it, i) => {
    const x = 36 + (i % 4) * (w + 10), yy = y + Math.floor(i / 4) * 52;
    doc.setFillColor(...HC.soft); doc.rect(x, yy, w, 44, 'F');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(...HC.gray);
    doc.text(doc.splitTextToSize(hdhPdfText(it.label), w - 12), x + 6, yy + 12);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(...(it.sign !== undefined ? hcColor(it.sign) : HC.ink));
    doc.text(hdhPdfText(it.value), x + 6, yy + 36);
  });
  y += Math.ceil(d.summary.length / 4) * 52 + 8;

  const section = (title) => { doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(...HC.ink); doc.text(title, 36, y); y += 8; };
  const head = (cols) => {
    doc.setFillColor(...HC.navy); doc.rect(36, y, 523, 18, 'F'); doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(255, 255, 255);
    cols.forEach(c => doc.text(c.t, c.x, y + 12, c.r ? { align: 'right' } : undefined)); y += 18;
  };
  const room = (h, redo) => { if (y + h > 800) { doc.addPage(); y = 50; if (redo) redo(); } };

  if (d.reasons.length) {
    section('How the trades ended');
    head([{ t: 'Reason', x: 42 }, { t: 'Trades', x: 330, r: true }, { t: 'Profit / loss', x: 553, r: true }]);
    d.reasons.forEach((r, i) => {
      room(16);
      if (i % 2) { doc.setFillColor(...HC.soft); doc.rect(36, y, 523, 16, 'F'); }
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...HC.ink); doc.text(hdhPdfText(r.reason), 42, y + 11);
      doc.text(String(r.n), 330, y + 11, { align: 'right' });
      doc.setFont('helvetica', 'bold'); doc.setTextColor(...hcColor(r.sign)); doc.text(hdhPdfText(r.pnl), 553, y + 11, { align: 'right' }); y += 16;
    });
    y += 14;
  }

  if (d.open.length) {
    room(60); section('Open trades now');
    head([{ t: 'Pair', x: 42 }, { t: 'Entry price', x: 250, r: true }, { t: 'Price now', x: 360, r: true }, { t: 'Profit / loss', x: 553, r: true }]);
    d.open.forEach((p, i) => {
      room(16);
      if (i % 2) { doc.setFillColor(...HC.soft); doc.rect(36, y, 523, 16, 'F'); }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(...HC.ink); doc.text(hdhPdfText(p.symbol), 42, y + 11);
      doc.setFont('helvetica', 'normal'); doc.text(p.entry, 250, y + 11, { align: 'right' }); doc.text(p.now, 360, y + 11, { align: 'right' });
      doc.setFont('helvetica', 'bold'); doc.setTextColor(...hcColor(p.sign)); doc.text(hdhPdfText(p.pnl), 553, y + 11, { align: 'right' }); y += 16;
    });
    y += 14;
  }

  room(60); section('Completed trades (newest first)');
  const cols = [{ t: 'Closed', x: 42 }, { t: 'Pair', x: 112 }, { t: 'Why it ended', x: 176 }, { t: 'Entry > exit price', x: 262 }, { t: 'Amount used', x: 440, r: true }, { t: 'Profit / loss', x: 553, r: true }];
  head(cols);
  if (!d.closed.length) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...HC.gray); doc.text('No completed trades yet.', 42, y + 14); y += 24; }
  d.closed.forEach((t, i) => {
    room(16, () => head(cols));
    if (i % 2) { doc.setFillColor(...HC.soft); doc.rect(36, y, 523, 16, 'F'); }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...HC.ink);
    doc.text(hdhPdfText(t.date.toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: '2-digit' })), 42, y + 11);
    doc.setFont('helvetica', 'bold'); doc.text(hdhPdfText(t.symbol), 112, y + 11); doc.setFont('helvetica', 'normal');
    doc.text(hdhPdfText(t.reason), 176, y + 11); doc.text(hdhPdfText(t.prices), 262, y + 11);
    doc.text(hdhPdfText(t.cost), 440, y + 11, { align: 'right' });
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...hcColor(t.sign)); doc.text(hdhPdfText(t.pnl), 553, y + 11, { align: 'right' }); y += 16;
  });

  y += 16; room(70);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...HC.gray);
  d.notes.forEach((nt) => { const lines = doc.splitTextToSize(hdhPdfText(nt), 523); room(lines.length * 11 + 4); doc.text(lines, 36, y); y += lines.length * 11 + 4; });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...HC.gray); doc.text('Hadejia Data Hub - trading bot report', 36, 826); doc.text('Page ' + i + ' of ' + pages, 559, 826, { align: 'right' }); }
}

function hdhLoadLogo() {
  return new Promise((ok) => {
    const i = new Image();
    i.onload = () => { try { const c = document.createElement('canvas'); c.width = 120; c.height = 120; const g = c.getContext('2d'); g.beginPath(); g.arc(60, 60, 60, 0, Math.PI * 2); g.closePath(); g.clip(); g.drawImage(i, 0, 0, 120, 120); ok(c.toDataURL('image/png')); } catch (e) { ok(null); } };
    i.onerror = () => ok(null); i.src = 'icons/icon-192.png';
  });
}

/** Builds and downloads the PDF. OV = crypto-overview, H = crypto-history. */
async function hdhCryptoReport(OV, H) {
  if (!(window.jspdf && window.jspdf.jsPDF)) throw new Error('The PDF tool did not load. Check your internet and try again.');
  const logo = await hdhLoadLogo();
  const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
  hdhDrawCryptoReport(doc, logo, hdhCryptoReportData(OV, H));
  const t = new Date();
  doc.save('HDH-trading-report-' + t.getFullYear() + String(t.getMonth() + 1).padStart(2, '0') + String(t.getDate()).padStart(2, '0') + '.pdf');
}

if (typeof module !== 'undefined') module.exports = { hdhCryptoReportData, hdhDrawCryptoReport, hdhPdfText, hdhMoneyPdf };
