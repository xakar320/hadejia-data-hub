'use strict';

/**
 * lib/providerInspect.js — shows what a provider really answers (Admin only). It BUYS NOTHING.
 *
 * For Khalifadata it sends:
 *   1. GET  /api/user/     (their own "check balance" address: returns the account, and usually the plans with their IDs)
 *   2. POST /api/data/     with an EMPTY body
 *   3. POST /api/airtime/  with an EMPTY body
 * An empty request cannot buy anything: the provider only answers which fields are missing, and that is
 * exactly what we need to see to connect it correctly. Private values (key, email, phone, pin ...) are hidden.
 */

const axios = require('axios');

const PROVIDERS = {
  khalifadata: {
    label: 'Khalifadata',
    keyName: 'KHALIFADATA_API_KEY',
    key: () => process.env.KHALIFADATA_API_KEY,
    base: () => (process.env.KHALIFADATA_BASE_URL || 'https://khalifadata.com.ng/api').replace(/\/+$/, ''),
    calls: [
      { name: 'Account and plans', method: 'GET', path: '/user/' },
      { name: 'Buy data with an empty request', method: 'POST', path: '/data/', body: {} },
      { name: 'Buy airtime with an empty request', method: 'POST', path: '/airtime/', body: {} }
    ]
  }
};

const SECRET_KEY = /(api.?key|token|password|passwd|pin|secret|email|phone|mobile|username|user.?name|account.?number|bank|address|authorization|bvn|nin)/i;

/** Hides private values and shortens long lists so that the answer is easy to read. */
function clean(v, secret, depth) {
  depth = depth || 0;
  if (v == null) return v;
  if (typeof v === 'string') { let s = secret ? v.split(secret).join('[hidden]') : v; return s.length > 160 ? s.slice(0, 160) + '…' : s; }
  if (typeof v !== 'object') return v;
  if (depth > 7) return '[…]';
  if (Array.isArray(v)) {
    const out = v.slice(0, 3).map(x => clean(x, secret, depth + 1));
    if (v.length > 3) out.push('(' + (v.length - 3) + ' more like these, ' + v.length + ' in total)');
    return out;
  }
  const o = {};
  Object.keys(v).forEach((k) => { o[k] = SECRET_KEY.test(k) && typeof v[k] !== 'object' ? '[hidden]' : clean(v[k], secret, depth + 1); });
  return o;
}

async function inspect(provider) {
  const p = PROVIDERS[provider];
  if (!p) return { ok: false, error: 'Unknown provider' };
  const key = p.key();
  if (!key) return { ok: false, error: p.keyName + ' is not set in Vercel environment variables (put only the key itself as the value, without the word "Token").' };
  const base = p.base();
  const results = await Promise.all(p.calls.map(async (c) => {
    try {
      const r = await axios({ method: c.method, url: base + c.path, data: c.body, headers: { Authorization: 'Token ' + key, 'Content-Type': 'application/json', Accept: 'application/json' }, timeout: 12000, validateStatus: () => true, maxContentLength: 3 * 1024 * 1024, maxRedirects: 2 });
      const isJson = r.data && typeof r.data === 'object';
      const html = typeof r.data === 'string' && /<html/i.test(r.data);
      return {
        name: c.name, request: c.method + ' ' + base + c.path + (c.body ? ' (empty body)' : ''), status: r.status,
        topKeys: isJson && !Array.isArray(r.data) ? Object.keys(r.data).map(k => k + (Array.isArray(r.data[k]) ? ' (list of ' + r.data[k].length + ')' : r.data[k] && typeof r.data[k] === 'object' ? ' (group)' : '')) : [],
        body: isJson ? clean(r.data, key) : html ? '(a web page, not data)' : clean(String(r.data || ''), key)
      };
    } catch (e) { return { name: c.name, request: c.method + ' ' + base + c.path, status: 0, topKeys: [], body: 'No answer: ' + (e.code || e.message) }; }
  }));
  return { ok: true, provider: p.label, results };
}

module.exports = { inspect, _clean: clean };
