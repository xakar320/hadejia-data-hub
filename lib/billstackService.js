'use strict';

/**
 * lib/billstackService.js — BillStack automatic funding.
 *
 *  - Each customer gets ONE permanent account (created on request).
 *  - Every deposit: fee (default ₦30) is deducted, the rest goes to the wallet.
 *  - Levels (like bank tiers): level 1 = unverified, limit tier1_limit (₦50,000);
 *    level 2 = verified, limit tier2_limit; level 3 = no limit.
 *    A deposit that would exceed the limit is HELD (not credited, not lost) until the
 *    customer is upgraded and the admin releases it (or the admin refunds it manually).
 *    Limit test:  single deposit > limit   OR   total ever credited + this deposit > limit.
 *  - Idempotent: the BillStack transaction_ref is unique, so a retried webhook never credits twice.
 *  - OFF switch only stops NEW accounts; money already sent is still processed.
 */

const { supabaseAdmin } = require('./supabaseAdmin');
const wallet = require('./wallet');
const transactions = require('./transactions');
const bs = require('./billstack');

class BsError extends Error {
  constructor(message, code, statusCode) { super(message); this.name = 'BillstackServiceError'; this.code = code || 'BILLSTACK'; this.statusCode = statusCode || 400; }
}

const DEFAULTS = { enabled: true, fee: 30, bank: '9PSB', banks: ['9PSB', 'SAFEHAVEN', 'PROVIDUS'], tier1_limit: 50000, tier2_limit: 500000 };

async function getConfig() {
  try {
    const { data } = await supabaseAdmin.from('admin_settings').select('setting_value').eq('setting_key', 'billstack_config').maybeSingle();
    const c = Object.assign({}, DEFAULTS, (data && data.setting_value) || {});
    c.banks = (Array.isArray(c.banks) ? c.banks : DEFAULTS.banks).filter(b => bs.BANKS.includes(b));
    return c;
  } catch (e) { return Object.assign({}, DEFAULTS); }
}

function limitFor(cfg, level) {
  if (level >= 3) return Infinity;
  const l = level === 2 ? Number(cfg.tier2_limit) : Number(cfg.tier1_limit);
  return l > 0 ? l : Infinity;
}

async function getLevel(userId) {
  const { data } = await supabaseAdmin.from('customer_kyc').select('level').eq('user_id', userId).maybeSingle();
  return (data && data.level) || 1;
}

async function creditedTotal(userId) {
  const { data } = await supabaseAdmin.from('billstack_deposits').select('gross_amount,status').eq('user_id', userId).in('status', ['credited', 'released']);
  return (data || []).reduce((s, r) => s + Number(r.gross_amount || 0), 0);
}

// ----------------------------------------------------------------- customer
async function myAccount(user) {
  const cfg = await getConfig();
  const rows = (await supabaseAdmin.from('billstack_accounts').select('account_number,account_name,bank_name,bank,created_at').eq('user_id', user.id).order('created_at', { ascending: true })).data || [];
  const level = await getLevel(user.id);
  const lim = limitFor(cfg, level);
  const bankKey = (r) => r.bank || bankFromName(r.bank_name);
  // Only banks the admin has enabled are shown to the customer (so a flagged bank can be hidden).
  const accounts = rows.filter(r => cfg.banks.includes(bankKey(r))).map(r => ({ bank: bankKey(r), accountNumber: r.account_number, accountName: r.account_name, bankName: r.bank_name }));
  const have = new Set(rows.map(bankKey));
  return {
    enabled: !!cfg.enabled, configured: bs.configured(), fee: Number(cfg.fee), level,
    limit: Number.isFinite(lim) ? lim : null,
    accounts,
    account: accounts[0] || null,                         // (kept for older pages)
    available_banks: cfg.banks.filter(b => !have.has(b))   // banks he can still add
  };
}

function bankFromName(n) {
  const x = String(n || '').toLowerCase();
  if (x.includes('9') || x.includes('9psb')) return '9PSB';
  if (x.includes('safe')) return 'SAFEHAVEN';
  if (x.includes('provid')) return 'PROVIDUS';
  return String(n || '').toUpperCase();
}

async function createMyAccount(user, bankInput) {
  const cfg = await getConfig();
  if (!cfg.enabled) throw new BsError('Automatic funding (BillStack) is switched off. Please use manual funding.', 'GATEWAY_OFF', 503);
  if (!bs.configured()) throw new BsError('This funding method is not available yet.', 'NOT_CONFIGURED', 503);
  const bank = String(bankInput || cfg.banks[0] || '').toUpperCase();
  if (!cfg.banks.includes(bank)) throw new BsError('That bank is not available right now.', 'BANK_OFF', 400);
  const existing = (await supabaseAdmin.from('billstack_accounts').select('account_number,bank,bank_name').eq('user_id', user.id)).data || [];
  if (existing.some(r => (r.bank || bankFromName(r.bank_name)) === bank)) return myAccount(user);

  const parts = String(user.fullName || '').trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] || 'Customer';
  const lastName = parts.slice(1).join(' ') || firstName;
  // the first account keeps the old reference format so existing accounts are not disturbed
  const reference = existing.length === 0 ? 'HDH-' + user.id : 'HDH-' + user.id + '-' + bank;
  const phone = String(user.phone || '').replace(/\s+/g, '');
  if (!/^\d{10,14}$|^\+\d{10,14}$/.test(phone)) throw new BsError('Please add a valid phone number to your profile first.', 'NO_PHONE', 400);

  const r = await bs.createAccount({ reference, email: user.email, phone, firstName, lastName, bank });
  const row = { user_id: user.id, reference, bank, account_number: String(r.account.account_number), account_name: r.account.account_name || null, bank_name: r.account.bank_name || null, bank_id: r.account.bank_id ? String(r.account.bank_id) : null, raw: r.raw };
  const ins = await supabaseAdmin.from('billstack_accounts').insert(row);
  if (ins.error && !/duplicate|unique/i.test(ins.error.message)) throw new BsError('Could not save the account: ' + ins.error.message, 'DB_ERROR', 500);
  return myAccount(user);
}

async function myDeposits(userId) {
  const { data } = await supabaseAdmin.from('billstack_deposits')
    .select('id,gross_amount,fee,net_amount,status,hold_reason,created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(30);
  return data || [];
}

// ------------------------------------------------------------------ webhook
async function creditDeposit(dep, descPrefix) {
  const ref = 'BILLSTACK-' + dep.txn_ref;
  const txn = await transactions.createPendingTransaction({
    userId: dep.user_id, type: 'wallet_funding', amount: Number(dep.net_amount), idempotencyKey: ref,
    requestPayload: { provider: 'billstack', txn_ref: dep.txn_ref, gross_amount: Number(dep.gross_amount), fee_deducted: Number(dep.fee) }
  });
  if (txn.status === 'pending') {
    await wallet.creditWallet({
      userId: dep.user_id, amount: Number(dep.net_amount), source: 'bank_transfer',
      description: `${descPrefix || 'Wallet funding via BillStack'} (₦${dep.gross_amount} received, ₦${dep.fee} fee deducted) — ref ${dep.txn_ref}`,
      reference: ref
    });
    await transactions.markSuccessful({ transactionId: txn.id, providerReference: dep.txn_ref, responsePayload: dep.payload || null });
  }
}

/** Handle one verified PAYMENT_NOTIFICATION body. Never throws for "ignorable" cases. */
async function handlePayment(body) {
  const d = (body && body.data) || {};
  const txnRef = String(d.transaction_ref || d.wiaxy_ref || '').trim();
  const accountNumber = d.account && d.account.account_number ? String(d.account.account_number) : null;
  const gross = Number(d.amount);
  if (!txnRef || !Number.isFinite(gross) || gross <= 0) return { outcome: 'ignored_malformed' };

  // Who owns this account? (our reference first, then the account number)
  let acc = null;
  if (d.merchant_reference) acc = (await supabaseAdmin.from('billstack_accounts').select('user_id,account_number').eq('reference', String(d.merchant_reference)).maybeSingle()).data;
  if (!acc && accountNumber) acc = (await supabaseAdmin.from('billstack_accounts').select('user_id,account_number').eq('account_number', accountNumber).maybeSingle()).data;
  if (!acc) { console.error('[billstack] payment for unknown account', accountNumber, txnRef); return { outcome: 'ignored_unknown_account' }; }

  // Already seen? (BillStack retries) — finish it if a previous attempt died half-way.
  const seen = (await supabaseAdmin.from('billstack_deposits').select('*').eq('txn_ref', txnRef).maybeSingle()).data;
  let dep = seen;

  if (!dep) {
    const cfg = await getConfig();
    const fee = Math.max(0, Number(cfg.fee) || 0);
    const net = Math.round((gross - fee) * 100) / 100;
    const level = await getLevel(acc.user_id);
    const limit = limitFor(cfg, level);
    const before = await creditedTotal(acc.user_id);
    let status = 'processing', hold = null;
    if (net <= 0) status = 'no_credit';
    else if (gross > limit || before + gross > limit) {
      status = 'held';
      hold = `Level ${level} limit ₦${limit} exceeded (this deposit ₦${gross}, already credited ₦${before}). Verify the customer (BVN + NIN) then release.`;
    }
    const payer = d.payer || null;
    const ins = await supabaseAdmin.from('billstack_deposits').insert({
      user_id: acc.user_id, txn_ref: txnRef, wiaxy_ref: d.wiaxy_ref || null, account_number: accountNumber,
      gross_amount: gross, fee: Math.min(fee, gross), net_amount: Math.max(0, net), status, hold_reason: hold,
      level_at_time: level, payer, payload: body
    }).select().single();
    if (ins.error) {
      if (/duplicate|unique/i.test(ins.error.message)) dep = (await supabaseAdmin.from('billstack_deposits').select('*').eq('txn_ref', txnRef).maybeSingle()).data;
      else throw new Error('billstack deposit insert failed: ' + ins.error.message);   // -> 500 -> BillStack retries
    } else dep = ins.data;
  }

  if (dep && dep.status === 'processing') {
    await creditDeposit(dep);
    await supabaseAdmin.from('billstack_deposits').update({ status: 'credited', credited_at: new Date().toISOString() }).eq('id', dep.id).eq('status', 'processing');
    return { outcome: 'credited' };
  }
  return { outcome: dep ? dep.status : 'ignored' };
}

/** Entry used by api/webhook.js. Returns {code, json}. */
async function handleWebhook({ rawBody, headers }) {
  const ok = bs.verifyWebhook({ rawBody, signature: headers['x-wiaxy-signature-256'], timestamp: headers['x-wiaxy-timestamp'] });
  if (!ok) return { code: 401, json: { status: false, message: 'invalid signature' } };
  let body; try { body = JSON.parse(rawBody); } catch (_) { return { code: 400, json: { status: false, message: 'bad json' } }; }
  if (body.event && body.event !== 'PAYMENT_NOTIFICATION') return { code: 200, json: { status: true, message: 'successful' } };
  try {
    const r = await handlePayment(body);
    console.log('[webhook:billstack]', body.data && body.data.transaction_ref, '->', r.outcome);
    return { code: 200, json: { status: true, message: 'successful' } };
  } catch (e) {
    console.error('[webhook:billstack] failed:', e.message);
    return { code: 500, json: { status: false, message: 'temporary error' } };   // BillStack will retry
  }
}

// -------------------------------------------------------------------- admin
async function adminOverview() {
  const cfg = await getConfig();
  const held = (await supabaseAdmin.from('billstack_deposits').select('*').eq('status', 'held').order('created_at', { ascending: false }).limit(100)).data || [];
  const recent = (await supabaseAdmin.from('billstack_deposits').select('id,user_id,gross_amount,fee,net_amount,status,created_at').order('created_at', { ascending: false }).limit(40)).data || [];
  const ids = Array.from(new Set(held.concat(recent).map(r => r.user_id)));
  let people = {};
  if (ids.length) {
    const us = (await supabaseAdmin.from('users').select('id,full_name,email,phone').in('id', ids)).data || [];
    const ks = (await supabaseAdmin.from('customer_kyc').select('user_id,level').in('user_id', ids)).data || [];
    us.forEach(u => { people[u.id] = { name: u.full_name, email: u.email, phone: u.phone, level: 1 }; });
    ks.forEach(k => { if (people[k.user_id]) people[k.user_id].level = k.level; });
  }
  const tag = r => Object.assign({}, r, { customer: people[r.user_id] || null });
  return { config: cfg, configured: bs.configured(), held: held.map(tag), recent: recent.map(tag) };
}

async function adminConfig(admin, input) {
  const cur = await getConfig();
  const n = (v, k, min, max) => { const x = Number(v); if (!Number.isFinite(x) || x < min || x > max) throw new BsError(`${k} is invalid`, 'VALIDATION', 400); return x; };
  const next = Object.assign({}, cur);
  if (input.enabled !== undefined) next.enabled = !!input.enabled;
  if (input.fee !== undefined) next.fee = n(input.fee, 'fee', 0, 1000);
  if (input.tier1_limit !== undefined) next.tier1_limit = n(input.tier1_limit, 'tier1_limit', 0, 1e9);
  if (input.tier2_limit !== undefined) next.tier2_limit = n(input.tier2_limit, 'tier2_limit', 0, 1e9);
  if (input.banks !== undefined) {
    const list = (Array.isArray(input.banks) ? input.banks : []).map(String);
    if (list.some(b => !bs.BANKS.includes(b))) throw new BsError('Unknown bank', 'VALIDATION', 400);
    if (!list.length) throw new BsError('Keep at least one bank enabled (or switch BillStack OFF).', 'VALIDATION', 400);
    next.banks = list; next.bank = list[0];
  }
  const r = await supabaseAdmin.from('admin_settings').upsert({ setting_key: 'billstack_config', setting_value: next }, { onConflict: 'setting_key' });
  if (r.error) throw new BsError(r.error.message, 'DB_ERROR', 500);
  return next;
}

async function adminRelease(admin, id, note) {
  const dep = (await supabaseAdmin.from('billstack_deposits').select('*').eq('id', id).maybeSingle()).data;
  if (!dep) throw new BsError('Deposit not found', 'NOT_FOUND', 404);
  if (dep.status !== 'held') throw new BsError('Only a held deposit can be released (it is ' + dep.status + ')', 'BAD_STATE', 409);
  // claim it first so two clicks cannot credit twice
  const claim = await supabaseAdmin.from('billstack_deposits').update({ status: 'processing', resolved_by: admin.id, resolved_at: new Date().toISOString(), note: note || 'released by admin' }).eq('id', id).eq('status', 'held').select().maybeSingle();
  if (!claim.data) throw new BsError('Already handled', 'BAD_STATE', 409);
  await creditDeposit(claim.data, 'Held deposit released');
  await supabaseAdmin.from('billstack_deposits').update({ status: 'released', credited_at: new Date().toISOString() }).eq('id', id).eq('status', 'processing');
  return { ok: true };
}

async function adminMarkRefunded(admin, id, note) {
  if (!note || String(note).trim().length < 3) throw new BsError('Write a note (where the money was returned).', 'VALIDATION', 400);
  const r = await supabaseAdmin.from('billstack_deposits').update({ status: 'refunded', resolved_by: admin.id, resolved_at: new Date().toISOString(), note: String(note).trim() }).eq('id', id).eq('status', 'held').select().maybeSingle();
  if (!r.data) throw new BsError('Only a held deposit can be marked refunded', 'BAD_STATE', 409);
  return { ok: true };
}

async function adminSetLevel(admin, userId, level, input) {
  level = Number(level);
  if (![1, 2, 3].includes(level)) throw new BsError('Level must be 1, 2 or 3', 'VALIDATION', 400);
  if (!userId) throw new BsError('userId required', 'VALIDATION', 400);
  const row = { user_id: userId, level, updated_by: admin.id, updated_at: new Date().toISOString() };
  if (input && input.notes) row.notes = String(input.notes).slice(0, 500);
  const r = await supabaseAdmin.from('customer_kyc').upsert(row, { onConflict: 'user_id' });
  if (r.error) throw new BsError(r.error.message, 'DB_ERROR', 500);
  return { ok: true, level };
}

/** Everything we hold about one customer — for handing to the authorities. */
async function adminUserFile(userId) {
  const u = (await supabaseAdmin.from('users').select('id,full_name,email,phone,created_at').eq('id', userId).maybeSingle()).data;
  const kyc = (await supabaseAdmin.from('customer_kyc').select('*').eq('user_id', userId).maybeSingle()).data;
  const acc = (await supabaseAdmin.from('billstack_accounts').select('account_number,account_name,bank_name,reference,created_at').eq('user_id', userId).maybeSingle()).data;
  const deps = (await supabaseAdmin.from('billstack_deposits').select('txn_ref,wiaxy_ref,account_number,gross_amount,fee,net_amount,status,hold_reason,payer,note,created_at,credited_at').eq('user_id', userId).order('created_at', { ascending: true })).data || [];
  return { generated_at: new Date().toISOString(), customer: u, kyc, account: acc, deposits: deps };
}

module.exports = { BsError, getConfig, limitFor, myAccount, createMyAccount, myDeposits, handleWebhook, handlePayment, adminOverview, adminConfig, adminRelease, adminMarkRefunded, adminSetLevel, adminUserFile };
