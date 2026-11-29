'use strict';

/**
 * lib/billstack.js — thin BillStack API client + webhook signature check.
 * Docs: https://docs.billstack.co   (base https://api.billstack.co/v2)
 * Env:  BILLSTACK_SECRET_KEY  (Bill_Stack-SEC-KEY-...)  — set in Vercel only.
 */

const crypto = require('crypto');

const BASE = process.env.BILLSTACK_BASE_URL || 'https://api.billstack.co/v2';
const BANKS = ['9PSB', 'SAFEHAVEN', 'PROVIDUS'];   // PALMPAY needs an ID number — left out on purpose

class BillstackError extends Error {
  constructor(message, code, statusCode) { super(message); this.name = 'BillstackError'; this.code = code || 'BILLSTACK_ERROR'; this.statusCode = statusCode || 502; }
}

const secret = () => process.env.BILLSTACK_SECRET_KEY || '';
const configured = () => !!secret();

async function call(path, body) {
  if (!configured()) throw new BillstackError('BillStack is not configured (BILLSTACK_SECRET_KEY missing)', 'NOT_CONFIGURED', 503);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  let res, json = null;
  try {
    res = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret() }, body: JSON.stringify(body), signal: ctrl.signal });
    try { json = await res.json(); } catch (_) { json = null; }
  } catch (e) {
    throw new BillstackError('BillStack did not respond: ' + (e.name === 'AbortError' ? 'timeout' : e.message), 'NETWORK', 504);
  } finally { clearTimeout(t); }
  if (!res.ok || !json || json.status === false) {
    throw new BillstackError((json && json.message) || ('BillStack error HTTP ' + res.status), 'PROVIDER_REJECTED', 502);
  }
  return json.data !== undefined ? json.data : json;
}

/** Create a permanent virtual account. Returns {reference, account:{account_number,account_name,bank_name,bank_id}}. */
async function createAccount({ reference, email, phone, firstName, lastName, bank }) {
  const data = await call('/thirdparty/generateVirtualAccount/', { reference, email, phone, firstName, lastName, bank });
  const acc = Array.isArray(data.account) ? data.account[0] : data.account;
  if (!acc || !acc.account_number) throw new BillstackError('BillStack returned no account number', 'BAD_RESPONSE', 502);
  return { reference: data.reference || reference, account: acc, raw: data };
}

/** Ask BillStack about a transaction by session id (admin double-check). */
const getTransaction = (sessionId) => call('/thirdparty/getTransaction/', { session_id: sessionId });

/**
 * Verify a webhook: x-wiaxy-signature-256 = hex HMAC-SHA256(secret, timestamp + "." + rawBody),
 * x-wiaxy-timestamp = unix seconds, rejected if older/newer than 5 minutes.
 */
function verifyWebhook({ rawBody, signature, timestamp, now }) {
  if (!configured() || !signature || !timestamp) return false;
  let ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (ts > 1e12) ts = Math.floor(ts / 1000);
  const cur = Math.floor((now || Date.now()) / 1000);
  if (Math.abs(cur - ts) > 300) return false;
  const expected = crypto.createHmac('sha256', secret()).update(String(timestamp) + '.' + rawBody).digest('hex');
  const a = Buffer.from(String(signature).trim().toLowerCase()), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { BillstackError, BANKS, configured, createAccount, getTransaction, verifyWebhook };
