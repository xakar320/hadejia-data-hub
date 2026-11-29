// js/billstack-widget.js — BillStack automatic account card on the dashboard.
// Add AFTER js/supabase.js on dashboard.html. Shows nothing if the admin switch is OFF.
(function () {
  const CSS = `#hdh-bs-card{background:#26355C;color:#fff;border-radius:10px;padding:18px;margin:0 0 16px;font-family:'IBM Plex Sans',sans-serif;}
  #hdh-bs-card .l{font-size:12px;text-transform:uppercase;letter-spacing:.04em;opacity:.85}
  #hdh-bs-card .n{font-family:'IBM Plex Mono',monospace;font-size:22px;font-weight:600;margin:6px 0 2px;cursor:pointer}
  #hdh-bs-card .b{font-size:13px;opacity:.9}#hdh-bs-card .h{font-size:11px;opacity:.8;margin-top:8px;line-height:1.5}
  #hdh-bs-btn{width:100%;background:rgba(255,255,255,.18);color:#fff;border:none;border-radius:8px;padding:12px;font-size:14px;font-weight:600;margin-top:8px;cursor:pointer}`;
  async function api(action, token) {
    const r = await fetch('/api/place-order?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: '{}' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error((j.error && j.error.message) || 'Request failed');
    return j.data;
  }
  function mount(card) {
    const m = document.getElementById('hdh-sa-card') || document.getElementById('wallet-balance-card') || document.querySelector('.walletCard') || document.body.firstElementChild;
    if (m && m.parentNode) m.parentNode.insertBefore(card, m.nextSibling); else document.body.prepend(card);
  }
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function render(d, token) {
    const old = document.getElementById('hdh-bs-card'); if (old) old.remove();
    const card = document.createElement('div'); card.id = 'hdh-bs-card';
    const lim = d.limit ? ' Limit: ₦' + Number(d.limit).toLocaleString('en-NG') + ' (verify your identity to raise it).' : '';
    if (d.account) {
      card.innerHTML = `<div class="l">Automatic Funding Account</div><div class="n">${esc(d.account.accountNumber)}</div><div class="b">${esc(d.account.bankName)}${d.account.accountName ? ' · ' + esc(d.account.accountName) : ''}</div><div class="h">Transfer to this account — it lands in your wallet automatically. A ₦${d.fee} fee is deducted from each deposit.${lim}</div>`;
      card.querySelector('.n').onclick = () => navigator.clipboard && navigator.clipboard.writeText(d.account.accountNumber);
    } else {
      card.innerHTML = `<div class="l">Fund by bank transfer</div><div class="b" style="margin-top:6px">Get your own permanent account number. A ₦${d.fee} fee is deducted from each deposit.${lim}</div><button id="hdh-bs-btn">Get my account</button>`;
      card.querySelector('#hdh-bs-btn').onclick = async (e) => {
        e.target.disabled = true; e.target.textContent = 'Creating…';
        try { render(await api('bs-create', token), token); } catch (err) { e.target.disabled = false; e.target.textContent = 'Get my account'; alert(err.message); }
      };
    }
    mount(card);
  }
  window.addEventListener('load', async function () {
    try {
      const { data: { session } } = await client.auth.getSession(); if (!session) return;
      const d = await api('bs-account', session.access_token);
      if (!d.enabled || !d.configured) { if (!d.account) return; }
      const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
      render(d, session.access_token);
    } catch (e) { console.error('[billstack-widget]', e.message); }
  });
})();
