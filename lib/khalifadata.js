'use strict';

/**
 * lib/khalifadata.js — Khalifadata (khalifadata.com.ng) data purchases.
 *
 * WHAT WE KNOW (from their own pages and from the safe probe in Admin):
 *   Base URL     https://khalifadata.com.ng/api
 *   Auth header  Authorization: Token <your key>
 *   GET  /user/  -> { name, balance, status: "success" }
 *   POST /data/  body { network, phone, plan }      (network = their network id, plan = their "Data Plan ID")
 *   An answer that is not accepted looks like  HTTP 400  { status: "fail", msg: "The Data Plan ID : 999 is invalid" }
 *
 * WHAT WE DO NOT KNOW YET: the exact answer of a real successful purchase. So the rules are strict:
 *   - success  = HTTP 2xx AND status is "success" / "successful"
 *   - pending  = status "pending" / "processing"
 *   - failed   = status "fail" / "failed" (their own clear "no")  -> the customer is refunded
 *   - anything else (unknown status, a web page, HTTP 5xx, timeout) = OUTCOME UNKNOWN -> the order stays
 *     PENDING for you to settle in Admin. We never refund and never deliver on a guess.
 *
 * Plan fields in Admin: api_provider = khalifadata, product_id = their network id, plan_code = their Data Plan ID.
 * Env: KHALIFADATA_API_KEY (the key only, without the word "Token"). It is read when an order is placed, so a
 * missing key never breaks the other providers.
 */

const axios = require('axios');

const BASE_URL = () => (process.env.KHALIFADATA_BASE_URL || 'https://khalifadata.com.ng/api').replace(/\/+$/, '');
const TIMEOUT_MS = 20000;

const asNumberIfNumeric = (v) => (/^\d+$/.test(String(v).trim()) ? Number(v) : String(v).trim());
const msgOf = (b) => (b && typeof b === 'object' ? String(b.msg || b.message || b.error || b.detail || '') : '').slice(0, 300);

function result(status, extra) {
  return Object.assign({
    success: status === 'successful', status, statusCode: null, message: '', reference: null, requestRef: null,
    amount: null, details: null, token: null, units: null, data: null, raw: null
  }, extra || {});
}

/** Turns Khalifadata's answer into the common shape that orderService understands. */
function normalize(res) {
  const body = res && res.data;
  const http = res ? res.status : null;
  const isJson = body && typeof body === 'object' && !Array.isArray(body);
  const st = isJson ? String(body.status === undefined ? '' : body.status).trim().toLowerCase() : '';
  const base = { statusCode: http, message: msgOf(body), data: isJson ? body : null, raw: isJson ? body : null,
    reference: isJson ? (body.reference || body.ref || body.transaction_id || body.id || null) : null };

  if (http >= 200 && http < 300 && (st === 'success' || st === 'successful')) return result('successful', Object.assign(base, { message: base.message || 'Purchase successful' }));
  if (http >= 200 && http < 300 && (st === 'pending' || st === 'processing')) return result('pending', Object.assign(base, { message: base.message || 'Processing' }));
  if (st === 'fail' || st === 'failed') return result('failed', Object.assign(base, { message: base.message || 'Khalifadata rejected the request' }));
  // not a clear yes or a clear no: do not guess
  return result('error', Object.assign(base, { isNetworkError: true, message: base.message || 'Khalifadata gave an answer we could not understand (HTTP ' + http + ')' }));
}

async function purchaseData({ phone, networkId, planId }) {
  const key = process.env.KHALIFADATA_API_KEY;
  if (!key) return result('failed', { message: 'Khalifadata is not set up on this website yet', code: 'NOT_CONFIGURED' });     // nothing was sent
  if (networkId == null || String(networkId).trim() === '') return result('failed', { message: 'This plan has no Khalifadata network id' });
  if (planId == null || String(planId).trim() === '') return result('failed', { message: 'This plan has no Khalifadata plan id' });
  try {
    const res = await axios.post(BASE_URL() + '/data/', { network: asNumberIfNumeric(networkId), phone: String(phone), plan: asNumberIfNumeric(planId) }, {
      headers: { Authorization: 'Token ' + key, 'Content-Type': 'application/json', Accept: 'application/json' },
      timeout: TIMEOUT_MS, validateStatus: () => true, maxContentLength: 1024 * 1024, maxRedirects: 0
    });
    return normalize(res);                         // never retried: a repeat could deliver twice
  } catch (e) {
    // no answer at all: we cannot know whether it went through
    return result('error', { message: e.code === 'ECONNABORTED' ? 'Khalifadata did not answer in time' : 'Could not reach Khalifadata', isTimeout: e.code === 'ECONNABORTED', isNetworkError: e.code !== 'ECONNABORTED' });
  }
}

module.exports = { purchaseData, _normalize: normalize };
