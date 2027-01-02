'use strict';
// MTN voice on a line with debt: keep it pending, alert the admin, settle by WhatsApp reply.
const axios = require('axios');
const { supabaseAdmin: db } = require('./supabaseAdmin');
// Uses the same admin number as manual funding; accepts 080... or 234... form.
const admin = () => String(process.env.ADMIN_WHATSAPP || process.env.ADMIN_WHATSAPP_NUMBER || '').replace(/\D/g, '').replace(/^0/, '234');
const code = id => String(id).replace(/-/g, '').slice(-6).toUpperCase();

async function send(to, text) {
  if (!to) return;
  try {
    await axios.post(`https://graph.facebook.com/v21.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      { messaging_product: 'whatsapp', to, type: 'text', text: { body: text } },
      { headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}` }, timeout: 15000 });
  } catch (e) { console.error('[manualVoice] send failed', e.response ? JSON.stringify(e.response.data) : e.message); }
}

const list = async () => {
  const { data, error } = await db.from('transactions').select('id,recipient,amount,network,created_at,request_payload')
    .eq('status', 'pending').in('request_payload->>manual', ['yes', 'device', 'check']).order('created_at').limit(50);
  if (error) throw new Error(error.message);
  return data.map(t => ({ ...t, code: code(t.id) }));
};

// Called by markFailed. Returns the still-pending row if held, otherwise null.
async function hold(transactionId, reason, forced) {
  const { data: t } = await db.from('transactions').select('*').eq('id', transactionId).maybeSingle();
  if (!t || t.status !== 'pending') return null;
  if (t.request_payload && t.request_payload.manual) return t; // never auto-refund a held order
  if (t.type !== 'voice' || String(t.network).toUpperCase() !== 'MTN' || (!forced && !/on debt|currently unable to process your request/i.test(reason || ''))) return null;
  const { data } = await db.from('transactions').update({ request_payload: { ...t.request_payload, manual: 'yes', auto: forced || /on debt/i.test(reason || '') ? 'yes' : 'no' } })
    .eq('id', t.id).eq('status', 'pending').is('request_payload->>manual', null).select().maybeSingle();
  if (!data) return t;
  await send(admin(), `🔔 MTN voice needs manual processing\nNumber: ${t.recipient}\nAmount: ₦${t.amount}\nCode: ${code(t.id)}\n\nAfter sending it, reply:\ndone ${code(t.id)}\nIf it cannot be done:\ncancel ${code(t.id)}`);
  return data;
}

const manualMode = async () => {
  const { data } = await db.from('epin_settings').select('mtn_voice_manual').eq('id', 1).maybeSingle();
  return !!(data && data.mtn_voice_manual);
};

async function handleReply(from, text) {
  const sw = String(text || '').trim().match(/^manual(?:\s+(on|off))?$/i);
  if (sw && admin() && String(from).replace(/\D/g, '') === admin()) {
    if (sw[1]) {
      const { error } = await db.from('epin_settings').update({ mtn_voice_manual: sw[1].toLowerCase() === 'on' }).eq('id', 1);
      if (error) { await send(admin(), 'Could not change it: ' + error.message); return true; }
    }
    await send(admin(), (await manualMode())
      ? '🟠 MTN voice is MANUAL. New orders come to you here.\nSend "manual off" for automatic.'
      : '🟢 MTN voice is AUTOMATIC.\nSend "manual on" to process orders yourself.');
    return true;
  }
  const m = String(text || '').trim().match(/^(done|success|cancel)(?:\s+([0-9a-f]{6}))?$/i);
  if (!m || !admin() || String(from).replace(/\D/g, '') !== admin()) return false;
  const all = await list();
  const want = m[2] && m[2].toUpperCase();
  const hits = want ? all.filter(t => t.code === want) : all;
  if (!want && !all.length) return false;
  if (hits.length !== 1) {
    await send(admin(), hits.length ? 'More than one is pending, add the code:\n' + hits.map(t => `${t.code}  ${t.recipient}  ₦${t.amount}`).join('\n') : 'No pending order with that code.');
    return true;
  }
  const t = hits[0], tx = require('./transactions');
  const cancel = m[1].toLowerCase() === 'cancel';
  const row = cancel
    ? await tx.markFailed({ transactionId: t.id, reason: 'Manual order cancelled', force: true })
    : await tx.markSuccessful({ transactionId: t.id, providerReference: 'MANUAL-' + t.code, responsePayload: { manual: true } });
  await send(admin(), `${cancel ? '↩️ Cancelled and refunded' : '✅ Marked successful'}: ${t.recipient} ₦${t.amount} (${row.status})`);
  return true;
}
module.exports = { manualMode, hold, handleReply, list, alertAdmin: text => send(admin(), text) };
