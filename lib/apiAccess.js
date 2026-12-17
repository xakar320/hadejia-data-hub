'use strict';

/**
 * lib/apiAccess.js — API for your own customers (airtime and data) with their own prices.
 *
 *  - A customer asks for API access, you approve it in "API Users" and choose his price.
 *  - He creates API keys (shown ONCE; only a hash is stored here) and calls /api/v1/...
 *  - Every purchase runs through the same executeOrder() as the website: same wallet debit,
 *    same provider call, same automatic refund. The API key replaces the PIN.
 *  - His price = normal or reseller price of the plan, minus his discount %, never below your cost.
 */

const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { supabaseAdmin } = require('./supabaseAdmin');
const { ValidationError, validateRequestRef } = require('./validation');
const { AuthError } = require('./auth');

const TYPES = ['airtime', 'data', 'voice'];                 // what the API can sell
const KEY_RE = /^hdh_live_[0-9a-f]{48}$/;
const MAX_ACTIVE_KEYS = 5;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (x) => Math.round(Number(x) * 100) / 100;

const newKey = () => 'hdh_live_' + crypto.randomBytes(24).toString('hex');
const hashKey = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');

// ------------------------------------------------------------------ pricing
/** The price an API customer pays for a plan. Never below your own cost. */
function apiPrice(plan, client) {
  const reseller = plan.reseller_price;
  const base = client.price_mode === 'reseller' && reseller !== null && reseller !== undefined ? Number(reseller) : Number(plan.selling_price);
  let p = r2(base * (1 - Math.min(Math.max(Number(client.discount_pct) || 0, 0), 50) / 100));
  const cost = Number(plan.cost_price);
  if (cost > 0 && p < cost) p = cost;
  return p;
}

// ------------------------------------------------------------------ small helpers
const rate = new Map();                              // keyId -> { start, n }   (per server instance)
function checkRate(keyId, perMinute) {
  const now = Date.now(), cur = rate.get(keyId);
  if (!cur || now - cur.start > 60000) { rate.set(keyId, { start: now, n: 1 }); return; }
  if (++cur.n > perMinute) throw new AuthError('Too many requests. Please slow down (max ' + perMinute + ' per minute).', { statusCode: 429, code: 'RATE_LIMITED' });
}

function lagosDayStartIso() {
  const lagos = new Date(Date.now() + 3600e3); lagos.setUTCHours(0, 0, 0, 0);
  return new Date(lagos.getTime() - 3600e3).toISOString();
}

async function spentToday(userId) {
  const { data, error } = await supabaseAdmin.from('transactions').select('amount,status,type').eq('user_id', userId)
    .gte('created_at', lagosDayStartIso()).in('type', TYPES).limit(1000);
  if (error) throw new Error(error.message);
  return r2((data || []).filter(t => t.status !== 'failed').reduce((x, t) => x + Number(t.amount), 0));
}

function needUuid(id, what) { if (!UUID_RE.test(String(id || ''))) throw new ValidationError((what || 'Item') + ' is not valid'); return String(id); }

// ------------------------------------------------------------------ authentication for /api/v1
async function authenticate(req) {
  const h = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || '');
  const m = h.match(/^Bearer\s+(\S+)$/i);
  const key = m ? m[1] : String((req.headers && req.headers['x-api-key']) || '');
  if (!KEY_RE.test(key)) throw new AuthError('Invalid or missing API key. Send it as: Authorization: Bearer YOUR_API_KEY', { statusCode: 401, code: 'INVALID_API_KEY' });
  const k = await supabaseAdmin.from('api_keys').select('*').eq('key_hash', hashKey(key)).maybeSingle();
  if (!k.data || k.data.status !== 'active') throw new AuthError('Invalid or revoked API key', { statusCode: 401, code: 'INVALID_API_KEY' });
  const c = await supabaseAdmin.from('api_clients').select('*').eq('user_id', k.data.user_id).maybeSingle();
  if (!c.data || !c.data.enabled) throw new AuthError('API access is not enabled for this account', { statusCode: 403, code: 'API_DISABLED' });
  const u = await supabaseAdmin.from('users').select('id,status').eq('id', k.data.user_id).maybeSingle();
  if (!u.data || (u.data.status && u.data.status !== 'active')) throw new AuthError('This account is not active', { statusCode: 403, code: 'ACCOUNT_INACTIVE' });

  const ips = String(c.data.allowed_ips || '').split(/[\s,]+/).filter(Boolean);
  if (ips.length) {
    const ip = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || '';
    if (!ips.includes(ip)) throw new AuthError('This IP address is not allowed to use this API key', { statusCode: 403, code: 'IP_NOT_ALLOWED' });
  }
  checkRate(k.data.id, 60);
  if (!k.data.last_used_at || Date.now() - new Date(k.data.last_used_at).getTime() > 60000) {
    supabaseAdmin.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', k.data.id).then(() => {}, () => {});
  }
  return { userId: k.data.user_id, client: c.data, keyId: k.data.id };
}

// ------------------------------------------------------------------ plans the API customer can buy (his prices)
const isBundle = (p) => Array.isArray(p.bundle_items) && p.bundle_items.filter(Boolean).length > 0;
// Data plans and voice plans have different columns (voice has "minutes", data has "data_size"), so read them all.
const PLAN_COLS = '*';
const planSize = (p) => p.data_size || (p.minutes ? p.minutes + ' minutes' : '') || '';
const planRow = (p, client) => ({ plan_id: p.id, network: p.network, name: p.plan_name || planSize(p), size: planSize(p), validity: p.validity || '', price: apiPrice(p, client) });
const byNetworkThenPrice = (x, y) => String(x.network).localeCompare(String(y.network)) || x.price - y.price;

async function plansFor(client) {
  const d = await supabaseAdmin.from('data_plans').select(PLAN_COLS).eq('status', 'active').limit(1000);
  const v = await supabaseAdmin.from('voice_plans').select(PLAN_COLS).eq('status', 'active').limit(1000);
  const a = await supabaseAdmin.from('airtime_plans').select('network,min_amount,max_amount,discount_percentage,status').eq('status', 'active').limit(100);
  if (d.error) throw new Error(d.error.message); if (a.error) throw new Error(a.error.message); if (v.error) throw new Error(v.error.message);
  const data = (d.data || []).filter(p => !isBundle(p)).map(p => planRow(p, client)).sort(byNetworkThenPrice);
  const voice = (v.data || []).filter(p => !isBundle(p)).map(p => planRow(p, client)).sort(byNetworkThenPrice);
  const airtime = (a.data || []).map((p) => {
    const eff = Math.min(Math.max(Number(client.discount_pct) || 0, 0), Number(p.discount_percentage) || 0);
    return { network: p.network, min: Number(p.min_amount), max: Number(p.max_amount), discount_percent: r2(eff), you_pay_percent: r2(100 - eff) };
  });
  return { data, voice, airtime };
}

// ------------------------------------------------------------------ purchases
async function estimate(type, body, client) {
  if (type === 'airtime') {
    const p = await supabaseAdmin.from('airtime_plans').select('discount_percentage').eq('network', String(body.network || '').toUpperCase()).maybeSingle();
    const eff = Math.min(Math.max(Number(client.discount_pct) || 0, 0), Number(p.data && p.data.discount_percentage) || 0);
    return r2(Number(body.amount) * (1 - eff / 100)) || 0;
  }
  if (!UUID_RE.test(String(body.plan_id || ''))) return 0;
  const p = await supabaseAdmin.from(type === 'voice' ? 'voice_plans' : 'data_plans').select('selling_price,reseller_price,cost_price').eq('id', body.plan_id).maybeSingle();
  return p.data ? apiPrice(p.data, client) : 0;
}

function present(tx, reference, message) {
  return {
    success: tx.status === 'success' || tx.status === 'pending', status: tx.status, reference, transaction_id: tx.id, type: tx.type, network: tx.network || null,
    recipient: tx.recipient || null, amount: Number(tx.amount), message: message || null, created_at: tx.createdAt || null
  };
}

const inflight = new Set();           // "userId:reference" of orders being placed right now; their answer already carries the final status

async function buy(auth, type, body) {
  const orderService = require('./orderService');
  body = body || {};
  const reference = validateRequestRef(body.reference, 'reference');
  const fields = type === 'airtime'
    ? { network: body.network, phone: body.phone, amount: body.amount }
    : { planId: body.plan_id, phone: body.phone };
  // an order that was already placed with this reference is returned as it is (no second charge)
  const transactions = require('./transactions');
  const existing = await transactions.findByIdempotencyKey(auth.userId, reference);
  if (existing) return present(orderService.formatTransaction(existing), reference, 'This reference was already used. Returning the existing transaction.');

  const limit = Number(auth.client.daily_limit);
  if (limit > 0) {
    const est = await estimate(type, body, auth.client);
    const spent = await spentToday(auth.userId);
    if (spent + est > limit) throw new AuthError(`Daily API limit reached (limit ${limit}, used ${spent}). Ask the admin to raise it.`, { statusCode: 429, code: 'DAILY_LIMIT_REACHED' });
  }
  const flight = auth.userId + ':' + reference;
  inflight.add(flight);
  try {
    const result = await orderService.executeOrder(
      { userId: auth.userId, type, requestRef: reference, ...fields },
      { skipPin: true, apiPricing: { priceMode: auth.client.price_mode, discountPct: auth.client.discount_pct } }
    );
    const msg = result.pending ? 'The order was accepted and is being processed. You will be told at your callback address, or check it with GET /api/v1/transaction?reference=' + reference
      : result.alreadyProcessed ? 'Already processed' : 'Successful';
    return present(result.transaction, reference, msg);
  } catch (e) {
    if (e && e.name === 'OrderFailedError') return { success: false, status: 'failed', reference, message: e.message };
    throw e;
  } finally { inflight.delete(flight); }
}

async function handleApi(req, res) {
  const path = String((req.query && req.query.path) || '').replace(/^\/+|\/+$/g, '').toLowerCase();
  const method = String(req.method || 'GET').toUpperCase();
  const need = { balance: 'GET', plans: 'GET', transaction: 'GET', airtime: 'POST', data: 'POST', voice: 'POST' }[path];
  if (!need) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Unknown endpoint. Use /api/v1/balance, plans, airtime, data, voice or transaction.' } });
  if (method !== need) return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: path + ' needs ' + need } });
  const auth = await authenticate(req);

  if (path === 'balance') {
    const wallet = require('./wallet');
    return res.status(200).json({ success: true, balance: await wallet.getBalance(auth.userId), currency: 'NGN' });
  }
  if (path === 'plans') {
    const p = await plansFor(auth.client);
    return res.status(200).json({ success: true, data_plans: p.data, voice_plans: p.voice, airtime: p.airtime });
  }
  if (path === 'transaction') {
    const ref = validateRequestRef(req.query && req.query.reference, 'reference');
    const tx = await require('./transactions').findByIdempotencyKey(auth.userId, ref);
    if (!tx) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'No transaction with this reference' } });
    return res.status(200).json(present(require('./orderService').formatTransaction(tx), ref, null));
  }
  return res.status(200).json(await buy(auth, path, req.body));
}

// ------------------------------------------------------------------ the customer's own page (logged in with his normal account)
async function getClient(userId) {
  const { data } = await supabaseAdmin.from('api_clients').select('*').eq('user_id', userId).maybeSingle();
  return data || null;
}
const keyView = (k) => ({ id: k.id, label: k.label || '', prefix: k.key_prefix, status: k.status, created_at: k.created_at, last_used_at: k.last_used_at });

async function customerStatus(userId) {
  const c = await getClient(userId);
  const k = c ? await supabaseAdmin.from('api_keys').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(50) : { data: [] };
  return {
    state: !c ? 'none' : c.enabled ? 'enabled' : 'requested',
    daily_limit: c && c.enabled ? Number(c.daily_limit) : null,
    allowed_ips: c && c.enabled ? (c.allowed_ips || '') : '',
    callback_url: (c && c.callback_url) || '', callback_secret: (c && c.callback_secret) || '', callback_last: c && c.callback_last_status ? { status: c.callback_last_status, at: c.callback_last_at } : null,
    keys: (k.data || []).map(keyView), max_keys: MAX_ACTIVE_KEYS
  };
}
async function customerRequest(userId) {
  const c = await getClient(userId);
  if (c) return { state: c.enabled ? 'enabled' : 'requested' };
  const { error } = await supabaseAdmin.from('api_clients').insert({ user_id: userId, enabled: false, requested_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  return { state: 'requested' };
}
async function customerCreateKey(userId, label) {
  const c = await getClient(userId);
  if (!c || !c.enabled) throw new ValidationError('API access has not been approved for your account yet');
  const act = await supabaseAdmin.from('api_keys').select('id').eq('user_id', userId).eq('status', 'active');
  if ((act.data || []).length >= MAX_ACTIVE_KEYS) throw new ValidationError('You already have ' + MAX_ACTIVE_KEYS + ' active keys. Revoke one first.');
  const key = newKey();
  const { data, error } = await supabaseAdmin.from('api_keys').insert({ user_id: userId, label: String(label || '').trim().slice(0, 40), key_prefix: key.slice(0, 16), key_hash: hashKey(key) }).select('*').single();
  if (error) throw new Error(error.message);
  return { key, ...keyView(data) };         // the full key is returned ONLY here
}
async function customerRevokeKey(userId, id) {
  needUuid(id, 'Key');
  const { data, error } = await supabaseAdmin.from('api_keys').update({ status: 'revoked' }).eq('id', id).eq('user_id', userId).select('id').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new ValidationError('Key not found');
  return { id };
}
async function customerPrices(userId) {
  const c = await getClient(userId);
  if (!c || !c.enabled) throw new ValidationError('API access has not been approved for your account yet');
  return plansFor(c);
}

// ------------------------------------------------------------------ admin
async function adminListClients() {
  const cs = await supabaseAdmin.from('api_clients').select('*').order('created_at', { ascending: false }).limit(300);
  if (cs.error) throw new Error(cs.error.message);
  const rows = cs.data || [];
  const ids = rows.map(r => r.user_id);
  const users = {}, keys = {};
  if (ids.length) {
    const u = await supabaseAdmin.from('users').select('id,full_name,email,phone,wallet_balance,status').in('id', ids);
    (u.data || []).forEach(x => { users[x.id] = x; });
    const k = await supabaseAdmin.from('api_keys').select('user_id,status').in('user_id', ids);
    (k.data || []).forEach(x => { keys[x.user_id] = keys[x.user_id] || { active: 0, total: 0 }; keys[x.user_id].total++; if (x.status === 'active') keys[x.user_id].active++; });
  }
  const out = [];
  for (const r of rows) {
    const u = users[r.user_id] || {};
    out.push({
      user_id: r.user_id, name: u.full_name || '', email: u.email || '', phone: u.phone || '', wallet_balance: Number(u.wallet_balance || 0), account_status: u.status || '',
      enabled: !!r.enabled, requested_at: r.requested_at, price_mode: r.price_mode, discount_pct: Number(r.discount_pct), daily_limit: Number(r.daily_limit),
      allowed_ips: r.allowed_ips || '', note: r.note || '', callback_url: r.callback_url || '', callback_last: r.callback_last_status || '', keys_active: (keys[r.user_id] || {}).active || 0, keys_total: (keys[r.user_id] || {}).total || 0,
      spent_today: r.enabled ? await spentToday(r.user_id) : 0
    });
  }
  return out;
}

async function adminSearchUsers(q) {
  const s = String(q || '').replace(/[,()%*\\]/g, ' ').trim().slice(0, 40);
  if (s.length < 2) return [];
  const { data, error } = await supabaseAdmin.from('users').select('id,full_name,email,phone').or(`full_name.ilike.%${s}%,email.ilike.%${s}%,phone.ilike.%${s}%`).limit(10);
  if (error) throw new Error(error.message);
  return (data || []).map(u => ({ user_id: u.id, name: u.full_name || '', email: u.email || '', phone: u.phone || '' }));
}

async function adminSaveClient(b) {
  b = b || {};
  needUuid(b.user_id, 'User');
  const u = await supabaseAdmin.from('users').select('id').eq('id', b.user_id).maybeSingle();
  if (!u.data) throw new ValidationError('User not found');
  const mode = b.price_mode === 'reseller' ? 'reseller' : 'normal';
  const disc = r2(b.discount_pct === '' || b.discount_pct == null ? 0 : b.discount_pct);
  if (!Number.isFinite(disc) || disc < 0 || disc > 50) throw new ValidationError('Discount must be between 0 and 50 percent');
  const limit = r2(b.daily_limit === '' || b.daily_limit == null ? 0 : b.daily_limit);
  if (!Number.isFinite(limit) || limit < 0 || limit > 1e8) throw new ValidationError('Daily limit is not valid (0 means no limit)');
  const ips = String(b.allowed_ips || '').split(/[\s,]+/).filter(Boolean);
  if (ips.some(ip => !/^[0-9a-fA-F:.]{3,45}$/.test(ip))) throw new ValidationError('An IP address is not valid. Separate IPs with commas, or leave it empty to allow any.');
  const row = { user_id: b.user_id, enabled: !!b.enabled, price_mode: mode, discount_pct: disc, daily_limit: limit, allowed_ips: ips.join(','), note: String(b.note || '').trim().slice(0, 200), updated_at: new Date().toISOString() };
  const { error } = await supabaseAdmin.from('api_clients').upsert(row, { onConflict: 'user_id' });
  if (error) throw new Error(error.message);
  return { user_id: b.user_id };
}

async function adminKeys(userId) {
  needUuid(userId, 'User');
  const { data, error } = await supabaseAdmin.from('api_keys').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(50);
  if (error) throw new Error(error.message);
  return (data || []).map(keyView);
}
async function adminRevokeKey(id) {
  needUuid(id, 'Key');
  const { error } = await supabaseAdmin.from('api_keys').update({ status: 'revoked' }).eq('id', id);
  if (error) throw new Error(error.message);
  return { id };
}

/** Shows what an API customer would pay with a given mode and discount, and what you earn on each plan. */
async function adminPricePreview(b) {
  const client = { price_mode: b && b.price_mode === 'reseller' ? 'reseller' : 'normal', discount_pct: Math.min(Math.max(Number(b && b.discount_pct) || 0, 0), 50) };
  const d = await supabaseAdmin.from('data_plans').select(PLAN_COLS).eq('status', 'active').limit(1000);
  const v = await supabaseAdmin.from('voice_plans').select(PLAN_COLS).eq('status', 'active').limit(1000);
  const a = await supabaseAdmin.from('airtime_plans').select('network,discount_percentage,status').eq('status', 'active').limit(100);
  if (d.error) throw new Error(d.error.message); if (v.error) throw new Error(v.error.message);
  const rows = (list) => (list || []).filter(p => !isBundle(p)).map((p) => {
    const price = apiPrice(p, client), cost = Number(p.cost_price) || 0;
    return { network: p.network, name: p.plan_name || planSize(p), validity: p.validity || '', cost, normal: Number(p.selling_price), reseller: p.reseller_price == null ? null : Number(p.reseller_price), api_price: price, profit: r2(price - cost), at_cost: cost > 0 && price === cost };
  }).sort((x, y) => String(x.network).localeCompare(String(y.network)) || x.api_price - y.api_price);
  const airtime = (a.data || []).map((p) => {
    const eff = Math.min(client.discount_pct, Number(p.discount_percentage) || 0);
    return { network: p.network, provider_discount: Number(p.discount_percentage) || 0, customer_discount: r2(eff), your_profit_percent: r2((Number(p.discount_percentage) || 0) - eff) };
  });
  return { mode: client.price_mode, discount_pct: client.discount_pct, data: rows(d.data), voice: rows(v.data), airtime };
}

// ------------------------------------------------------------------ callback (webhook) to the customer's own server
const privateV4 = (ip) => { const [a, b] = ip.split('.').map(Number); return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)); };
function isPrivateIp(ip) {
  ip = String(ip).toLowerCase();
  if (net.isIP(ip) === 4) return privateV4(ip);
  if (net.isIP(ip) === 6) {
    if (ip === '::1' || ip === '::' || ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
    const m = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (m) return privateV4(m[1]);
    return false;
  }
  return true;
}
let lookup = (host) => dns.lookup(host, { all: true });
function _setLookup(f) { lookup = f; }

/** Only a public https address on the normal port is allowed, so your server can never be pointed at an internal address. */
async function assertSafeCallbackUrl(urlStr) {
  let u; try { u = new URL(String(urlStr || '').trim()); } catch (e) { throw new ValidationError('The callback address is not a valid web address'); }
  if (u.protocol !== 'https:') throw new ValidationError('The callback address must start with https://');
  if (u.username || u.password) throw new ValidationError('The callback address must not contain a username or password');
  if (u.port && u.port !== '443') throw new ValidationError('Use the normal https port (443)');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host) || host === 'localhost' || !host.includes('.') || /\.(local|internal|localhost)$/.test(host)) throw new ValidationError('Use a real domain name (not an IP address or a local name)');
  if (String(urlStr).length > 300) throw new ValidationError('The callback address is too long');
  let addrs; try { addrs = await lookup(host); } catch (e) { throw new ValidationError('We could not find that domain name'); }
  if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new ValidationError('That address points to a private network and is not allowed');
  return u.toString();
}

const sign = (secret, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

async function deliver(client, payload) {
  const url = await assertSafeCallbackUrl(client.callback_url);
  const body = JSON.stringify(payload);
  const axios = require('axios');
  const r = await axios.post(url, body, {
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'HadejiaDataHub-Callback/1', 'X-HDH-Event': payload.event, 'X-HDH-Signature': sign(client.callback_secret, body) },
    timeout: 5000, maxRedirects: 0, validateStatus: () => true, maxContentLength: 100000, maxBodyLength: 100000
  });
  return r.status;
}
async function recordDelivery(userId, text) {
  try { await supabaseAdmin.from('api_clients').update({ callback_last_status: text, callback_last_at: new Date().toISOString() }).eq('user_id', userId); } catch (e) { /* optional */ }
}

/** Called when a transaction reaches a final state. Never throws and never waits more than a few seconds. */
async function notifyTransaction(transactionId) {
  try {
    const tx = await require('./transactions').getTransactionById(transactionId);
    if (!tx || !TYPES.includes(tx.type) || !['success', 'failed', 'reversed'].includes(tx.status)) return;
    const key = tx.request_payload && tx.request_payload.idempotencyKey;
    if (!key || inflight.has(tx.user_id + ':' + key)) return;                    // placed through the API in this very request
    const c = await supabaseAdmin.from('api_clients').select('*').eq('user_id', tx.user_id).maybeSingle();
    if (!c.data || !c.data.enabled || !c.data.callback_url || !c.data.callback_secret) return;
    const view = require('./orderService').formatTransaction(tx);
    const payload = { event: 'transaction.updated', ...present(view, key, tx.status === 'failed' ? 'Failed. Any money taken was returned to your wallet.' : tx.status === 'reversed' ? 'Reversed. The money was returned to your wallet.' : 'Successful'), sent_at: new Date().toISOString() };
    let status;
    try { status = await deliver(c.data, payload); await recordDelivery(tx.user_id, 'HTTP ' + status); }
    catch (e) { await recordDelivery(tx.user_id, 'Error: ' + String(e.message).slice(0, 120)); }
  } catch (e) { /* a callback problem must never disturb the transaction itself */ }
}

async function customerCallbackSave(userId, url) {
  const c = await getClient(userId);
  if (!c || !c.enabled) throw new ValidationError('API access has not been approved for your account yet');
  if (!String(url || '').trim()) {                                                // empty = switch the callback off
    const { error } = await supabaseAdmin.from('api_clients').update({ callback_url: null }).eq('user_id', userId);
    if (error) throw new Error(error.message);
    return { callback_url: '', callback_secret: c.callback_secret || '' };
  }
  const safe = await assertSafeCallbackUrl(url);
  const secret = c.callback_secret || 'whsec_' + crypto.randomBytes(24).toString('hex');
  const { error } = await supabaseAdmin.from('api_clients').update({ callback_url: safe, callback_secret: secret }).eq('user_id', userId);
  if (error) throw new Error('Could not save. Ask the admin to run the callback SQL first. (' + error.message + ')');
  return { callback_url: safe, callback_secret: secret };
}
async function customerCallbackTest(userId) {
  const c = await getClient(userId);
  if (!c || !c.enabled || !c.callback_url || !c.callback_secret) throw new ValidationError('Save your callback address first');
  const payload = { event: 'ping', success: true, message: 'This is a test from Hadejia Data Hub', sent_at: new Date().toISOString() };
  try { const st = await deliver(c, payload); await recordDelivery(userId, 'HTTP ' + st + ' (test)'); return { status: st, ok: st >= 200 && st < 300 }; }
  catch (e) { await recordDelivery(userId, 'Error: ' + String(e.message).slice(0, 120)); throw new ValidationError('Your server could not be reached: ' + e.message); }
}

module.exports = {
  apiPrice, authenticate, handleApi, plansFor, hashKey, newKey, checkRate,
  customerStatus, customerRequest, customerCreateKey, customerRevokeKey, customerPrices, customerCallbackSave, customerCallbackTest,
  notifyTransaction, assertSafeCallbackUrl, isPrivateIp, sign, _setLookup,
  adminListClients, adminSearchUsers, adminSaveClient, adminKeys, adminRevokeKey, adminPricePreview
};
