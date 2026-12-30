async function epApi(action, body) {
  const { data: { session } } = await client.auth.getSession();
  if (!session) { location.href = 'index.html'; throw new Error('Login'); }
  const r = await fetch('/api/place-order?action=epins-' + action, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token }, body: JSON.stringify(body || {}) });
  const j = await r.json();
  if (!r.ok || j.success === false) throw new Error(j.message || (j.error && j.error.message) || 'Error');
  return j.data;
}
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';');
