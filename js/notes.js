// js/notes.js — Notes: a private cash book for the admin (accounts, Cash In / Cash Out, running balance).
// Only admins can open it: the page checks the role and the server checks it again on every request.

// ---------- small helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => { n = Number(n || 0); return n.toLocaleString('en-NG', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }); };
const sign = (n) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');

function toast(msg, type) {
  const t = document.createElement('div');
  t.className = 'toast ' + (type === 'err' ? 'err' : 'ok'); t.textContent = msg;
  $('#toast-wrap').appendChild(t); setTimeout(() => t.remove(), 3500);
}

// Typed amounts can be sums: 50000+20000, 370,000-1500, 12*3 ... (no eval, a tiny parser)
function evalExpr(src) {
  const s = String(src == null ? '' : src).replace(/,/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/\s+/g, '');
  if (!s || !/^[0-9+\-*/().]+$/.test(s)) return NaN;
  let i = 0;
  function num() {
    if (s[i] === '(') { i++; const v = expr(); if (s[i] !== ')') throw new Error('x'); i++; return v; }
    if (s[i] === '-') { i++; return -num(); }
    if (s[i] === '+') { i++; return num(); }
    const j = i; while (i < s.length && /[0-9.]/.test(s[i])) i++;
    if (i === j) throw new Error('x');
    const tok = s.slice(j, i); if (!/^(\d+\.?\d*|\.\d+)$/.test(tok)) throw new Error('x');   // one dot at most
    const v = parseFloat(tok); if (!Number.isFinite(v)) throw new Error('x'); return v;
  }
  function term() { let v = num(); while (s[i] === '*' || s[i] === '/') { const o = s[i++]; const r = num(); v = o === '*' ? v * r : v / r; } return v; }
  function expr() { let v = term(); while (s[i] === '+' || s[i] === '-') { const o = s[i++]; const r = term(); v = o === '+' ? v + r : v - r; } return v; }
  try { const v = expr(); if (i !== s.length || !Number.isFinite(v)) return NaN; return Math.round(v * 100) / 100; } catch (e) { return NaN; }
}

function periodRange(p) {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth(), d = n.getDate();
  let from = null, to = null;
  if (p === 'daily') { from = new Date(y, m, d); to = new Date(y, m, d + 1); }
  else if (p === 'weekly') { const k = (n.getDay() + 6) % 7; from = new Date(y, m, d - k); to = new Date(y, m, d - k + 7); }   // week starts Monday
  else if (p === 'monthly') { from = new Date(y, m, 1); to = new Date(y, m + 1, 1); }
  else if (p === 'yearly') { from = new Date(y, 0, 1); to = new Date(y + 1, 0, 1); }
  return { from: from ? from.toISOString() : null, to: to ? to.toISOString() : null };
}
const PERIOD_LABEL = { all: 'All', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };

if (typeof module !== 'undefined') module.exports = { evalExpr, periodRange, drawStatement, drawAccountsReport, pdfText };

// ---------- state ----------
let session = null, accounts = [], allTotals = null, current = null, period = 'all', entrySearch = '', view = null, editing = null, kind = 'in';

async function api(action, body) {
  const { data } = await client.auth.getSession();
  const tok = data && data.session && data.session.access_token;
  if (!tok) { location.href = 'index.html'; throw new Error('Please log in again'); }
  const r = await fetch('/api/admin?action=' + encodeURIComponent(action), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify(body || {})
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) throw new Error((j.error && j.error.message) || ('Request failed (' + r.status + ')'));
  return j.data;
}

// ---------- accounts screen ----------
function showAccounts() {
  current = null; view = null;
  $('#v-account').hidden = true; $('#v-accounts').hidden = false;
  renderAccounts();
}

async function loadAccounts() {
  try {
    const d = await api('ledger-accounts');
    accounts = d.accounts; allTotals = d.totals;
  } catch (e) { toast(e.message, 'err'); }
  renderAccounts();
}

function renderAccounts() {
  if (!allTotals) { $('#acc-list').innerHTML = '<div class="empty">Loading…</div>'; return; }
  const q = $('#acc-search').value.trim().toLowerCase();
  const list = accounts.filter(a => !q || a.name.toLowerCase().includes(q));
  $('#acc-sum').innerHTML = `<div><span>Total Cash In</span><b class="pos">${fmt(allTotals.total_in)}</b></div>
    <div><span>Total Cash Out</span><b class="neg">${fmt(allTotals.total_out)}</b></div>
    <div><span>Balance</span><b class="${sign(allTotals.balance)}">${fmt(allTotals.balance)}</b></div>`;
  $('#acc-list').innerHTML = list.length ? list.map(a => `<button class="acc" data-id="${esc(a.id)}">
      <span class="nm">${esc(a.name)}</span><span class="bal ${sign(a.balance)}">${fmt(a.balance)}</span></button>`).join('')
    : `<div class="empty">${accounts.length ? 'No account matches your search' : 'No account yet. Tap “Add account”.'}</div>`;
  document.querySelectorAll('#acc-list .acc').forEach(b => b.onclick = () => openAccount(b.dataset.id));
}

function askName(title, initial, onSave) {
  $('#name-title').textContent = title;
  const inp = $('#name-input'); inp.value = initial || '';
  $('#sheet-name').hidden = false; setTimeout(() => inp.focus(), 50);
  $('#name-save').onclick = async () => {
    const btn = $('#name-save'); btn.disabled = true;
    try { await onSave(inp.value); $('#sheet-name').hidden = true; } catch (e) { toast(e.message, 'err'); }
    finally { btn.disabled = false; }
  };
}

// ---------- one account ----------
async function openAccount(id) {
  const a = accounts.find(x => x.id === id);
  current = { id, name: a ? a.name : '' }; period = 'all'; entrySearch = ''; $('#ent-search').value = '';
  $('#v-accounts').hidden = true; $('#v-account').hidden = false;
  await loadEntries();
}

async function loadEntries() {
  try {
    const r = periodRange(period);
    view = await api('ledger-entries', { account_id: current.id, from: r.from, to: r.to });
    current.name = view.account.name;
  } catch (e) { toast(e.message, 'err'); }
  renderAccount();
}

function dayLabel(iso) { return new Date(iso).toLocaleDateString('en-NG', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }); }
function timeLabel(iso) { return new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' }); }

function renderAccount() {
  $('#acc-name').textContent = current.name;
  document.querySelectorAll('#chips .chip').forEach(c => c.classList.toggle('on', c.dataset.p === period));
  if (!view) { $('#ent-list').innerHTML = '<div class="empty">Loading…</div>'; return; }
  const q = entrySearch.trim().toLowerCase();
  const rows = view.entries.filter(e => !q || (e.note || '').toLowerCase().includes(q) || String(e.amount).includes(q));
  let html = '', last = '';
  rows.forEach((e) => {
    const d = dayLabel(e.occurred_at);
    if (d !== last) { html += `<div class="day">${esc(d)}</div>`; last = d; }
    html += `<button class="ent" data-id="${esc(e.id)}">
      <div class="l"><div class="note">${esc(e.note || '')}</div><div class="time">${esc(timeLabel(e.occurred_at))}</div></div>
      <div class="r"><div class="amt ${e.kind === 'in' ? 'pos' : 'neg'}">${fmt(e.amount)}</div><div class="rb">Balance ${fmt(e.balance)}</div></div></button>`;
  });
  $('#ent-list').innerHTML = html || '<div class="empty">No entries here yet</div>';
  document.querySelectorAll('#ent-list .ent').forEach(b => b.onclick = () => openEntry(view.entries.find(x => x.id === b.dataset.id)));
  const t = view.totals;
  $('#ent-tot').innerHTML = `<div><span>Total Cash In</span><b class="pos">${fmt(t.total_in)}</b></div>
    <div><span>Total Cash Out</span><b class="neg">${fmt(t.total_out)}</b></div>
    <div><span>Balance${period === 'all' ? '' : ' (' + PERIOD_LABEL[period] + ')'}</span><b class="${sign(t.balance)}">${fmt(t.balance)}</b></div>`;
  $('#ent-overall').textContent = period === 'all' ? '' : 'Account balance (all time): ' + fmt(view.overall.balance);
}

// ---------- entry form ----------
function pad(n) { return String(n).padStart(2, '0'); }
function setWhen(d) { $('#e-date').value = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); $('#e-time').value = pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function setKind(k) { kind = k; $('#k-in').classList.toggle('on', k === 'in'); $('#k-out').classList.toggle('on', k === 'out'); $('#sheet-entry').dataset.kind = k; }

function openEntry(e) {
  editing = e || null;
  $('#entry-title').textContent = e ? 'Edit entry' : 'New entry';
  setKind(e ? e.kind : 'in');
  setWhen(e ? new Date(e.occurred_at) : new Date());
  $('#e-amount').value = e ? String(e.amount) : ''; $('#e-note').value = e ? e.note : '';
  $('#e-calc').textContent = '';
  $('#e-del').hidden = !e; $('#e-continue').hidden = !!e;
  $('#sheet-entry').hidden = false;
  if (!e) setTimeout(() => $('#e-amount').focus(), 50);
}

function readAmount() {
  const v = evalExpr($('#e-amount').value);
  if (!Number.isFinite(v) || v <= 0) { toast('Enter an amount (you can type sums like 50000+20000)', 'err'); return null; }
  return v;
}

async function saveEntry(andContinue) {
  const amount = readAmount(); if (amount === null) return;
  const when = new Date($('#e-date').value + 'T' + ($('#e-time').value || '00:00'));
  if (Number.isNaN(when.getTime())) { toast('The date or time is not valid', 'err'); return; }
  const body = { kind, amount, note: $('#e-note').value, occurred_at: when.toISOString() };
  if (editing) body.id = editing.id; else body.account_id = current.id;
  const btns = [$('#e-exit'), $('#e-continue')]; btns.forEach(b => b.disabled = true);
  try {
    await api('ledger-entry-save', body);
    toast('Saved');
    if (andContinue && !editing) { $('#e-amount').value = ''; $('#e-note').value = ''; $('#e-calc').textContent = ''; $('#e-amount').focus(); }
    else $('#sheet-entry').hidden = true;
    await loadEntries(); loadAccountsQuiet();
  } catch (e) { toast(e.message, 'err'); }
  finally { btns.forEach(b => b.disabled = false); }
}

async function loadAccountsQuiet() { try { const d = await api('ledger-accounts'); accounts = d.accounts; allTotals = d.totals; } catch (e) { /* shown on next open */ } }

async function deleteEntry() {
  if (!editing || !confirm('Delete this entry? The balance will change.')) return;
  try { await api('ledger-entry-delete', { id: editing.id }); toast('Deleted'); $('#sheet-entry').hidden = true; await loadEntries(); loadAccountsQuiet(); }
  catch (e) { toast(e.message, 'err'); }
}

// ---------- statement (share on WhatsApp / copy) ----------
function statementText() {
  const t = view.totals, lines = [];
  lines.push('Account: ' + current.name);
  lines.push('Period: ' + PERIOD_LABEL[period] + '  (' + new Date().toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' }) + ')');
  lines.push('');
  view.entries.slice().reverse().forEach((e) => {
    lines.push(new Date(e.occurred_at).toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' }) + ' | ' + (e.kind === 'in' ? 'IN ' : 'OUT') + ' ' + fmt(e.amount) + ' | ' + (e.note || '-') + ' | Bal ' + fmt(e.balance));
  });
  lines.push('');
  lines.push('Total Cash In: ' + fmt(t.total_in)); lines.push('Total Cash Out: ' + fmt(t.total_out)); lines.push('Balance: ' + fmt(t.balance));
  return lines.join('\n');
}
async function shareStatement() {
  if (!view) return;
  const text = statementText();
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Statement copied. Paste it in WhatsApp.'); }
  catch (e) { window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank'); }
}

// ---------- PDF report with the company logo ----------
const PDFC = { navy: [27, 37, 64], lime: [198, 241, 53], gray: [100, 116, 139], ink: [15, 23, 42], green: [46, 125, 50], red: [211, 47, 47], line: [226, 232, 240], soft: [241, 245, 249] };

// The PDF's built-in font only knows basic Latin letters, so Hausa hooked letters are written as plain letters.
function pdfText(s) {
  const map = { 'ɗ': 'd', 'Ɗ': 'D', 'ƙ': 'k', 'Ƙ': 'K', 'ɓ': 'b', 'Ɓ': 'B', 'ƴ': 'y', 'Ƴ': 'Y', '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...' };
  return String(s == null ? '' : s).normalize('NFC').replace(/[ɗƊƙƘɓƁƴƳ’‘“”–—…]/g, (c) => map[c]).replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

function pdfHeader(doc, logo, subtitle) {
  doc.setFillColor(...PDFC.navy); doc.rect(0, 0, 595, 70, 'F');
  doc.setFillColor(...PDFC.lime); doc.rect(0, 70, 595, 3, 'F');
  if (logo) doc.addImage(logo, 'PNG', 36, 14, 42, 42);
  const x = logo ? 90 : 36;
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.text('Hadejia Data Hub', x, 36);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(...PDFC.lime); doc.text(pdfText(subtitle), x, 54);
}

function pdfFooters(doc) {
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...PDFC.gray);
    doc.text('Hadejia Data Hub - private statement', 36, 826);
    doc.text('Page ' + i + ' of ' + n, 559, 826, { align: 'right' });
  }
}

function pdfBox(doc, y, items) {                       // a row of "label / value" boxes
  const w = (523 - 10 * (items.length - 1)) / items.length;
  items.forEach((it, i) => {
    const x = 36 + i * (w + 10);
    doc.setFillColor(...PDFC.soft); doc.rect(x, y, w, 44, 'F');
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...PDFC.gray); doc.text(pdfText(it.label), x + 8, y + 15);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...(it.color || PDFC.ink)); doc.text(pdfText(it.value), x + 8, y + 34);
  });
  return y + 56;
}
const balColor = (n) => (n > 0 ? PDFC.green : n < 0 ? PDFC.red : PDFC.ink);

/** Statement of one account. info = { name, periodLabel, generated, rows (oldest first), totals, overall, showOverall } */
function drawStatement(doc, logo, info) {
  pdfHeader(doc, logo, 'Account statement');
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...PDFC.gray); doc.text('Account', 36, 100);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(...PDFC.ink); doc.text(pdfText(info.name), 36, 118);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...PDFC.gray);
  doc.text('Period: ' + pdfText(info.periodLabel), 559, 100, { align: 'right' });
  doc.text('Created: ' + pdfText(info.generated), 559, 114, { align: 'right' });

  const COL = { date: 36, note: 118, in: 375, out: 455, bal: 559 };
  const head = (y) => {
    doc.setFillColor(...PDFC.navy); doc.rect(36, y, 523, 20, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(255, 255, 255);
    doc.text('Date', COL.date + 6, y + 13); doc.text('Note', COL.note, y + 13);
    doc.text('Cash In', COL.in, y + 13, { align: 'right' }); doc.text('Cash Out', COL.out, y + 13, { align: 'right' }); doc.text('Balance', COL.bal - 6, y + 13, { align: 'right' });
    return y + 20;
  };
  let y = head(136);
  info.rows.forEach((e, i) => {
    const noteLines = doc.splitTextToSize(pdfText(e.note || '-'), 190);
    const h = Math.max(noteLines.length, 1) * 11 + 8;
    if (y + h > 790) { doc.addPage(); doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...PDFC.gray); doc.text(pdfText(info.name) + ' (continued)', 36, 44); y = head(54); }
    if (i % 2) { doc.setFillColor(...PDFC.soft); doc.rect(36, y, 523, h, 'F'); }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...PDFC.ink);
    doc.text(pdfText(new Date(e.occurred_at).toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' })), COL.date + 6, y + 13);
    doc.setTextColor(...PDFC.gray); doc.setFontSize(7.5);
    doc.text(pdfText(new Date(e.occurred_at).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })), COL.date + 6, y + 23);
    doc.setFontSize(8.5); doc.setTextColor(...PDFC.ink); doc.text(noteLines, COL.note, y + 13);
    doc.setFont('helvetica', 'bold');
    if (e.kind === 'in') { doc.setTextColor(...PDFC.green); doc.text(fmt(e.amount), COL.in, y + 13, { align: 'right' }); }
    else { doc.setTextColor(...PDFC.red); doc.text(fmt(e.amount), COL.out, y + 13, { align: 'right' }); }
    doc.setTextColor(...PDFC.ink); doc.text(fmt(e.balance), COL.bal - 6, y + 13, { align: 'right' });
    y += Math.max(h, 26);
  });
  if (!info.rows.length) { doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(...PDFC.gray); doc.text('No entries in this period.', 36, y + 18); y += 30; }

  if (y > 730) { doc.addPage(); y = 54; }
  y += 14;
  const t = info.totals;
  y = pdfBox(doc, y, [
    { label: 'Total Cash In', value: fmt(t.total_in), color: PDFC.green },
    { label: 'Total Cash Out', value: fmt(t.total_out), color: PDFC.red },
    { label: 'Balance' + (info.showOverall ? ' (' + info.periodLabel + ')' : ''), value: fmt(t.balance), color: balColor(t.balance) }
  ]);
  if (info.showOverall) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...PDFC.gray);
    doc.text('Account balance (all time): ' + fmt(info.overall.balance), 36, y + 2);
  }
  pdfFooters(doc);
}

/** Summary of all accounts. info = { accounts, totals, generated } */
function drawAccountsReport(doc, logo, info) {
  pdfHeader(doc, logo, 'All accounts summary');
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...PDFC.gray);
  doc.text('Created: ' + pdfText(info.generated), 559, 100, { align: 'right' });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...PDFC.ink); doc.text('Accounts (' + info.accounts.length + ')', 36, 100);
  const COL = { name: 42, in: 340, out: 450, bal: 553 };
  const head = (y) => {
    doc.setFillColor(...PDFC.navy); doc.rect(36, y, 523, 20, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(255, 255, 255);
    doc.text('Account', COL.name, y + 13); doc.text('Cash In', COL.in, y + 13, { align: 'right' }); doc.text('Cash Out', COL.out, y + 13, { align: 'right' }); doc.text('Balance', COL.bal, y + 13, { align: 'right' });
    return y + 20;
  };
  let y = head(112);
  info.accounts.forEach((a, i) => {
    const nameLines = doc.splitTextToSize(pdfText(a.name), 240);
    const h = Math.max(nameLines.length, 1) * 11 + 8;
    if (y + h > 790) { doc.addPage(); y = head(54); }
    if (i % 2) { doc.setFillColor(...PDFC.soft); doc.rect(36, y, 523, h, 'F'); }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...PDFC.ink); doc.text(nameLines, COL.name, y + 13);
    doc.setTextColor(...PDFC.green); doc.text(fmt(a.total_in), COL.in, y + 13, { align: 'right' });
    doc.setTextColor(...PDFC.red); doc.text(fmt(a.total_out), COL.out, y + 13, { align: 'right' });
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...balColor(a.balance)); doc.text(fmt(a.balance), COL.bal, y + 13, { align: 'right' });
    y += h;
  });
  if (y > 730) { doc.addPage(); y = 54; }
  y += 14;
  pdfBox(doc, y, [
    { label: 'Total Cash In', value: fmt(info.totals.total_in), color: PDFC.green },
    { label: 'Total Cash Out', value: fmt(info.totals.total_out), color: PDFC.red },
    { label: 'Balance of all accounts', value: fmt(info.totals.balance), color: balColor(info.totals.balance) }
  ]);
  pdfFooters(doc);
}

function loadLogo() {
  return new Promise((ok) => {
    const i = new Image();
    i.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = 120; c.height = 120; const g = c.getContext('2d');
        g.beginPath(); g.arc(60, 60, 60, 0, Math.PI * 2); g.closePath(); g.clip(); g.drawImage(i, 0, 0, 120, 120);
        ok(c.toDataURL('image/png'));
      } catch (e) { ok(null); }
    };
    i.onerror = () => ok(null);
    i.src = 'icons/icon-192.png';
  });
}

async function makePdf(draw, info, fileName, btn) {
  if (!(window.jspdf && window.jspdf.jsPDF)) { toast('The PDF tool did not load. Check your internet and try again.', 'err'); return; }
  if (btn) btn.disabled = true;
  try {
    const logo = await loadLogo();
    const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    draw(doc, logo, info);
    doc.save(fileName);
    toast('Report downloaded');
  } catch (e) { toast('Could not make the report: ' + e.message, 'err'); }
  finally { if (btn) btn.disabled = false; }
}
const nowText = () => new Date().toLocaleString('en-NG', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const stamp = () => { const d = new Date(); return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()); };
const slug = (t) => String(t).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'account';

function downloadStatement() {
  if (!view) { toast('Please wait for the entries to load', 'err'); return; }
  const showOverall = period !== 'all';
  makePdf(drawStatement, {
    name: current.name, periodLabel: PERIOD_LABEL[period], generated: nowText(),
    rows: view.entries.slice().reverse(), totals: view.totals, overall: view.overall, showOverall
  }, 'HDH-Notes-' + slug(current.name) + '-' + stamp() + '.pdf', $('#btn-pdf'));
}
function downloadAllAccounts() {
  if (!allTotals) { toast('Please wait for the accounts to load', 'err'); return; }
  makePdf(drawAccountsReport, { accounts: accounts, totals: allTotals, generated: nowText() }, 'HDH-Notes-all-accounts-' + stamp() + '.pdf', $('#btn-pdf-all'));
}

// ---------- start ----------
async function init() {
  const { data } = await client.auth.getSession();
  session = data && data.session;
  if (!session) { location.href = 'index.html'; return; }
  const { data: me } = await client.from('users').select('role').eq('id', session.user.id).maybeSingle();
  if (!me || !['admin', 'superadmin'].includes(me.role)) {
    document.body.innerHTML = '<div style="padding:40px;text-align:center;font-family:sans-serif;">This page is for admins only.<br><a href="dashboard.html">Back to dashboard</a></div>'; return;
  }
  $('#app').hidden = false;

  $('#acc-search').oninput = renderAccounts;
  $('#add-acc').onclick = () => askName('Add account', '', async (name) => { await api('ledger-account-create', { name }); toast('Account added'); await loadAccounts(); });
  $('#back-acc').onclick = showAccounts;
  $('#btn-pdf').onclick = downloadStatement; $('#btn-pdf-all').onclick = downloadAllAccounts;
  document.querySelectorAll('#chips .chip').forEach(c => c.onclick = () => { period = c.dataset.p; loadEntries(); });
  $('#ent-search').oninput = (ev) => { entrySearch = ev.target.value; renderAccount(); };
  $('#btn-in').onclick = () => { openEntry(null); setKind('in'); };
  $('#btn-out').onclick = () => { openEntry(null); setKind('out'); };
  $('#k-in').onclick = () => setKind('in'); $('#k-out').onclick = () => setKind('out');
  $('#e-amount').oninput = () => { const raw = $('#e-amount').value; const v = evalExpr(raw); $('#e-calc').textContent = (/[+\-*/×÷]/.test(raw.replace(/^-/, '')) && Number.isFinite(v)) ? '= ' + fmt(v) : ''; };
  $('#e-exit').onclick = () => saveEntry(false); $('#e-continue').onclick = () => saveEntry(true);
  $('#e-del').onclick = deleteEntry; $('#e-close').onclick = () => { $('#sheet-entry').hidden = true; };
  $('#name-close').onclick = () => { $('#sheet-name').hidden = true; };
  $('#menu-btn').onclick = () => { $('#menu').hidden = !$('#menu').hidden; };
  document.addEventListener('click', (ev) => { if (!ev.target.closest('#menu') && !ev.target.closest('#menu-btn')) $('#menu').hidden = true; });
  $('#m-rename').onclick = () => { $('#menu').hidden = true; askName('Rename account', current.name, async (name) => { await api('ledger-account-rename', { id: current.id, name }); toast('Name changed'); await loadAccountsQuiet(); await loadEntries(); }); };
  $('#m-share').onclick = () => { $('#menu').hidden = true; shareStatement(); };
  $('#m-delete').onclick = async () => {
    $('#menu').hidden = true;
    if (!confirm('Delete the account "' + current.name + '" and ALL its entries? This cannot be undone.')) return;
    try { await api('ledger-account-delete', { id: current.id }); toast('Account deleted'); await loadAccounts(); showAccounts(); } catch (e) { toast(e.message, 'err'); }
  };
  await loadAccounts();
}
if (typeof document !== 'undefined' && typeof module === 'undefined') window.addEventListener('load', init);
