(() => {
  const bar = document.createElement('div');
  bar.style.cssText = 'display:none;position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#8a2b12;color:#fff;padding:10px;overflow:hidden;white-space:nowrap;font-size:14px';
  const text = document.createElement('span');
  text.style.display = 'inline-block';
  bar.appendChild(text); document.body.appendChild(bar);
  let anim, last, timer;
  async function poll() {
    try {
      const { data: { session } } = await (typeof sb !== 'undefined' ? sb : client).auth.getSession();
      if (!session) return;
      const r = await fetch('/api/place-order?action=manual-list', { method: 'POST', headers: { Authorization: 'Bearer ' + session.access_token } });
      if (r.status === 403) return clearInterval(timer); // not an admin
      if (!r.ok) return;
      const msg = (await r.json()).data.map(t => `🔔 MTN mai bashi ${t.recipient} — ₦${t.amount} tana pending, ka yi manual (done ${t.code})`).join('     •     ');
      if (msg === last) return;
      last = msg; text.textContent = msg; bar.style.display = msg ? 'block' : 'none';
      if (anim) anim.cancel();
      if (msg) anim = text.animate([{ transform: `translateX(${innerWidth}px)` }, { transform: `translateX(-${text.offsetWidth}px)` }],
        { duration: (innerWidth + text.offsetWidth) * 12, iterations: Infinity });
    } catch (e) { console.error(e); }
  }
  timer = setInterval(poll, 30000); poll();
})();
