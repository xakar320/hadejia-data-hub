'use strict';
// API for the phone app that dials MTN voice USSD. An order is handed out once only.
const crypto = require('crypto');
const { supabaseAdmin: db } = require('./supabaseAdmin');
const manual = require('./manualVoice');
const tx = require('./transactions');

module.exports = async (req, res) => {
  const want = process.env.DEVICE_TOKEN || '', got = String(req.headers['x-device-token'] || '');
  if (want.length < 20 || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
    return res.status(401).json({ error: 'bad token' });
  }
  const set = (t, state) => db.from('transactions').update({ request_payload: { ...t.request_payload, manual: state } })
    .eq('id', t.id).eq('status', 'pending').eq('request_payload->>manual', t.request_payload.manual).select().maybeSingle();

  if (req.query.action === 'device-next') {
    const since = Date.now() - 30 * 60000;
    const t = (await manual.list()).find(x => x.request_payload.manual === 'yes' && x.request_payload.auto === 'yes' && Date.parse(x.created_at) > since);
    if (!t || !(await set(t, 'device')).data) return res.json({});
    return res.json({ id: t.id, phone: t.recipient, amount: Math.round(Number(t.amount)) });
  }

  const b = req.body || {};
  const t = (await manual.list()).find(x => x.id === b.id);
  if (!t || t.request_payload.manual !== 'device') return res.json({ ok: false });
  if (b.success === true) {
    await tx.markSuccessful({ transactionId: t.id, providerReference: 'DEVICE-' + t.code, responsePayload: { device: String(b.text).slice(0, 500) } });
    await manual.alertAdmin(`✅ App sent ${t.recipient} ₦${t.amount}\n${String(b.text).slice(0, 300)}`);
  } else { // never retry or refund automatically
    await set(t, 'check');
    await manual.alertAdmin(`⚠️ Check ${t.recipient} ₦${t.amount}\nPhone said: ${String(b.text).slice(0, 300)}\n\nReply done ${t.code} or cancel ${t.code}`);
  }
  res.json({ ok: true });
};
