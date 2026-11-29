// js/identity-common.js — shared helpers for the Identity Verification pages.
// Needs the global `client` (js/supabase.js). Secrets never live here: every call
// goes to our own /api/place-order, which runs the provider on the server.
let session = null;
const $ = (s) => document.querySelector(s);
const money = (n) => Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => d ? new Date(d).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : '';

function toast(msg, type) {
  const w = $('#toast-wrap'); if (!w) return alert(msg);
  const t = document.createElement('div');
  t.className = 'toast ' + (type === 'err' ? 'err' : 'ok');
  t.textContent = msg; w.appendChild(t); setTimeout(() => t.remove(), 4500);
}

async function idSession() {
  const { data: { session: s } } = await client.auth.getSession();
  if (!s) { location.href = 'index.html'; return null; }
  session = s; return s;
}

async function idApi(action, payload) {
  const { data: { session: s } } = await client.auth.getSession();
  if (!s) { location.href = 'index.html'; throw new Error('Please log in'); }
  const res = await fetch('/api/place-order?action=' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token },
    body: JSON.stringify(payload || {})
  });
  let j = null; try { j = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || !j || j.success === false) throw new Error((j && j.error && j.error.message) || 'Something went wrong. Please try again.');
  return { data: j.data, message: j.message };
}

const stLabel = { success: 'Successful', failed: 'Failed', pending: 'Processing' };
function stBadge(s) { return `<span class="st ${esc(s)}">${esc(stLabel[s] || s)}</span>`; }
