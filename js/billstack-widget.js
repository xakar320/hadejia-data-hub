// js/billstack-widget.js — BillStack automatic funding accounts (dashboard + fund-wallet page).
// Add AFTER js/supabase.js. Shows every bank the admin enabled; the customer chooses.
// When the admin switch is OFF, nothing is shown (money already sent is still credited).
(function () {
  const CSS = `#hdh-bs-card{background:#26355C;color:#fff;border-radius:10px;padding:18px;margin:0 0 16px;font-family:'IBM Plex Sans',sans-serif;}
  #hdh-bs-card .t{font-size:12px;text-transform:uppercase;letter-spacing:.04em;opacity:.85;margin-bottom:8px}
  #hdh-bs-card .acc{background:rgba(255,255,255,.1);border-radius:8px;padding:12px;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;gap:10px}
  #hdh-bs-card .bk{font-size:12px;opacity:.85}
  #hdh-bs-card .n{font-family:'IBM Plex Mono',monospace;font-size:20px;font-weight:600;margin:2px 0}
  #hdh-bs-card .nm{font-size:12px;opacity:.85}
  #hdh-bs-card .cp{background:rgba(255,255,255,.2);color:#fff;border:none;border-radius:8px;padding:8px 12px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
  #hdh-bs-card .add{width:100%;background:rgba(255,255,255,.14);color:#fff;border:1px dashed rgba(255,255,255,.5);border-radius:8px;padding:11px;font-size:13px;font-weight:600;margin-bottom:8px;cursor:pointer}
  #hdh-bs-card .h{font-size:11px;opacity:.8;margin-top:6px;line-height:1.5}
  #hdh-bs-card a.man{display:block;text-align:center;color:#fff;font-size:13px;font-weight:600;margin-top:10px;text-decoration:underline}`;
  async function api(action, token, body) {
    const r = await fetch('/api/place-order?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error((j.error && j.error.message) || 'Request failed');
    return j.data;
  }
  function mount(card) {
    const manual = document.getElementById('opay-account-card');            // fund-wallet page: above the manual form
    if (manual && manual.parentNode) { manual.parentNode.insertBefore(card, manual); return; }
    const m = document.getElementById('hdh-sa-card') || document.getElementById('wallet-balance-card') || document.querySelector('.walletCard') || document.body.firstElementChild;
    if (m && m.parentNode) m.parentNode.insertBefore(card, m.nextSibling); else document.body.prepend(card);
  }
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function render(d, token) {
    const old = document.getElementById('hdh-bs-card'); if (old) old.remove();
    if (!d.enabled || !d.configured) return;
    const accounts = d.accounts || [];
    const avail = d.available_banks || [];
    if (!accounts.length && !avail.length) return;
    const card = document.createElement('div'); card.id = 'hdh-bs-card';
    const lim = d.limit ? ' Limit: ₦' + Number(d.limit).toLocaleString('en-NG') + ' (verify your identity to raise it).' : '';
    let html = '<div class="t">Automated Funding</div>';
    accounts.forEach((a, i) => {
      html += `<div class="acc"><div><div class="bk">${esc(a.bankName || a.bank)}</div><div class="n">${esc(a.accountNumber)}</div><div class="nm">${esc(a.accountName)}</div></div><button class="cp" data-i="${i}">Copy</button></div>`;
    });
    avail.forEach((b) => { html += `<button class="add" data-bank="${esc(b)}">+ Get a ${esc(b)} account</button>`; });
    html += `<div class="h">Send money to any account above and your wallet is credited automatically. A ₦${d.fee} fee is deducted from each deposit.${lim} If your bank app shows a warning on one account, use another bank's account or manual funding.</div>`;
    card.innerHTML = html;
    card.querySelectorAll('.cp').forEach(btn => btn.onclick = () => { const a = accounts[+btn.dataset.i]; try { navigator.clipboard.writeText(a.accountNumber); btn.textContent = 'Copied'; setTimeout(() => btn.textContent = 'Copy', 1500); } catch (e) {} });
    card.querySelectorAll('.add').forEach(btn => btn.onclick = async () => {
      const label = btn.textContent; btn.disabled = true; btn.textContent = 'Creating…';
      try { render(await api('bs-create', token, { bank: btn.dataset.bank }), token); }
      catch (err) { btn.disabled = false; btn.textContent = label; alert(err.message); }
    });
    mount(card);
  }
  window.addEventListener('load', async function () {
    // Only on the Fund Wallet page (above the manual form). Nothing is shown on the dashboard.
    if (!document.getElementById('opay-account-card')) return;
    try {
      const { data: { session } } = await client.auth.getSession(); if (!session) return;
      const d = await api('bs-account', session.access_token);
      const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
      render(d, session.access_token);
    } catch (e) { console.error('[billstack-widget]', e.message); }
  });
})();
