'use strict';
const { supabaseAdmin: db } = require('./supabaseAdmin');
const { verifyPin, ADMIN_ROLES } = require('./auth');
const { sendSuccess } = require('./response');
const fail = (res, message, code = 400) => res.status(code).json({ success: false, message });
const NETS = ['MTN', 'AIRTEL', 'GLO', '9MOBILE'];
const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

async function save(net, amt, rows) {
  const list = rows.map(r => ({ network: net, amount: amt, pin: String(r.pin).replace(/\D/g, ''), serial: r.serial || null }))
    .filter(r => r.pin.length >= 10 && r.pin.length <= 20);
  if (!list.length) return 0;
  return ok(await db.from('epins').upsert(list, { onConflict: 'network,pin', ignoreDuplicates: true }).select('id')).length;
}

module.exports = async function epins(req, res) {
  const a = req.query.action.slice(6), b = req.body || {}, uid = req.user.id;
  const net = String(b.network || '').toUpperCase(), amt = parseInt(b.amount, 10);

  const isOn = async () => ok(await db.from('epin_settings').select('enabled').eq('id', 1).single()).enabled;

  if (a === 'list') {
    const prices = ok(await db.from('epin_prices').select('*').order('network').order('amount'));
    for (const p of prices) {
      const { count } = await db.from('epins').select('id', { count: 'exact', head: true })
        .eq('network', p.network).eq('amount', p.amount).is('sold_at', null);
      p.stock = count || 0;
    }
    const mine = ok(await db.from('epins').select('network,amount,pin,serial,order_ref,sold_at')
      .eq('sold_to', uid).order('sold_at', { ascending: false }).limit(200));
    return sendSuccess(res, { prices, mine, enabled: await isOn() });
  }
  if (a === 'buy') {
    if (!(await isOn())) return fail(res, 'ePIN sales are currently off');
    await verifyPin(uid, String(b.pin || ''));
    if (!b.ref) return fail(res, 'Missing ref');
    const { data, error } = await db.rpc('epin_buy', { p_user: uid, p_net: net, p_amt: amt, p_qty: parseInt(b.qty, 10) || 0, p_ref: String(b.ref) });
    if (error) {
      const m = error.message;
      return fail(res, m.includes('INSUFFICIENT') ? 'Insufficient wallet balance' : m.includes('NO_STOCK') ? 'Not enough PINs in stock' : 'Purchase failed: ' + m);
    }
    try { // warn the admin once when stock drops to 10 or below, and again at 0
      const { count } = await db.from('epins').select('id', { count: 'exact', head: true })
        .eq('network', net).eq('amount', amt).is('sold_at', null);
      const before = count + data.length;
      if ((count === 0 && before > 0) || (count <= 10 && before > 10)) {
        await require('./manualVoice').alertAdmin(count === 0 ? `⛔ ${net} N${amt} ePINs are OUT OF STOCK` : `⚠️ ${net} N${amt} ePINs are low: ${count} left`);
      }
    } catch (e) { console.error('[epins] stock alert', e.message); }
    return sendSuccess(res, data);
  }

  if (!ADMIN_ROLES.includes(req.user.role)) return fail(res, 'Admin only', 403);
  if (a === 'toggle') {
    ok(await db.from('epin_settings').update({ enabled: b.enabled === true }).eq('id', 1));
    return sendSuccess(res, { enabled: b.enabled === true });
  }
  if (!NETS.includes(net) || !(amt > 0)) return fail(res, 'Select a network and amount');
  if (b.price > 0) ok(await db.from('epin_prices').upsert({ network: net, amount: amt, price: Number(b.price) }));
  if (a === 'price') {
    if (!(b.price > 0)) return fail(res, 'Enter the new price');
    return sendSuccess(res, { price: Number(b.price) }); // saved above
  }
  if (a === 'take') { // admin takes unsold cards for own use
    const qty = parseInt(b.qty, 10);
    if (!(qty >= 1 && qty <= 100)) return fail(res, 'Quantity must be 1 to 100');
    const ids = ok(await db.from('epins').select('id').eq('network', net).eq('amount', amt).is('sold_at', null).order('id').limit(qty)).map(r => r.id);
    if (!ids.length) return fail(res, 'No cards left');
    const rows = ok(await db.from('epins').update({ sold_to: uid, sold_at: new Date().toISOString(), order_ref: 'EPIN-OUT-' + Date.now() })
      .in('id', ids).is('sold_at', null).select('id'));
    return sendSuccess(res, { taken: rows.length });
  }
  if (a === 'delete') { // unsold cards only; sales history is kept
    const rows = ok(await db.from('epins').delete().eq('network', net).eq('amount', amt).is('sold_at', null).select('id'));
    return sendSuccess(res, { deleted: rows.length });
  }
  if (a === 'upload') return sendSuccess(res, { added: await save(net, amt, b.rows || []) });
  if (a === 'xepins') {
    const r = await fetch('https://xepins.com/api/pins/purchase/', {
      method: 'POST',
      headers: { Authorization: 'Token ' + process.env.XEPINS_TOKEN, 'Content-Type': 'application/json', 'Idempotency-Key': String(b.ref) },
      body: JSON.stringify({ network: net, denomination: amt, quantity: parseInt(b.qty, 10) })
    });
    const j = await r.json();
    if (!j.success) return fail(res, j.message || j.detail || j.code || 'XEPINS error');
    const added = await save(net, amt, j.purchase.pins.map(p => ({ pin: p.pin, serial: p.serial_number })));
    return sendSuccess(res, { added });
  }
  return fail(res, 'Unknown action');
};
