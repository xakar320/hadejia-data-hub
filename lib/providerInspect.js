'use strict';

/**
 * lib/providerInspect.js — shows what a provider really answers (Admin only). It BUYS NOTHING.
 *
 * For Khalifadata it sends plain GET requests (account, data, airtime) and, for the two purchase addresses, a few
 * test requests to learn the FIELD NAMES the provider wants. Every test request contains at least one value that can
 * never be a valid order (a plan that does not exist, a phone number of 3 digits, an airtime amount of 1 naira), so
 * nothing can be bought. Private values (key, email, phone, pin ...) are hidden in what is shown.
 */

const axios = require('axios');

const PROVIDERS = {
  khalifadata: {
    label: 'Khalifadata',
    keyName: 'KHALIFADATA_API_KEY',
    key: () => process.env.KHALIFADATA_API_KEY,
    base: () => (process.env.KHALIFADATA_BASE_URL || 'https://khalifadata.com.ng/api').replace(/\/+$/, ''),
    // plain GET requests (read only)
    gets: [
      { name: 'Account', path: '/user/' },
      { name: 'Data (their own GET address)', path: '/data/' },
      { name: 'Airtime (their own GET address)', path: '/airtime/' }
    ],
    // purchase addresses: we only find out the field NAMES, with values that can never buy anything
    discover: [
      { name: 'Buy data: which fields does it want?', path: '/data/' },
      { name: 'Buy airtime: which fields does it want?', path: '/airtime/' }
    ]
  }
};

// Usual names of each field. Only the NAME is tested; every value is invalid on purpose.
const FIELD_NAMES = {
  network: ['network_id', 'network', 'networkId', 'networkid', 'network_type'],
  plan: ['plan_id', 'plan', 'planId', 'planid', 'data_plan', 'dataplan_id', 'product_id', 'plan_code'],
  phone: ['phone', 'phone_number', 'mobile_number', 'mobile', 'number', 'recipient', 'phoneNumber', 'msisdn'],
  amount: ['amount', 'amt'],
  ref: ['ref', 'reference', 'request_id', 'transaction_id', 'trans_id', 'requestId']
};
// network 1 is real (so we can see the next question), the rest can never be a valid order:
// plan 999999999 does not exist, phone "123" is not a phone number, airtime amount 1 is below any minimum.
const DUMMY = { network: 1, plan: 999999999, phone: '123', amount: 1, ref: 'probe-check' };
const classify = (m) => (/network/i.test(m) ? 'network' : /plan|product|bundle|variation/i.test(m) ? 'plan' : /phone|mobile|number|recipient|msisdn/i.test(m) ? 'phone' : /amount/i.test(m) ? 'amount' : /ref|transaction|request/i.test(m) ? 'ref' : null);
const messageOf = (r) => { const d = r && r.data; if (d && typeof d === 'object') return String(d.msg || d.message || d.error || d.detail || JSON.stringify(d)).slice(0, 200); return typeof d === 'string' ? (/<html/i.test(d) ? '(a web page)' : d.slice(0, 200)) : '(no answer)'; };

async function discoverFields(post) {
  const steps = [], found = {};
  let body = {}, msg = messageOf(await post(body)), requests = 1;
  steps.push({ sent: {}, answer: msg });
  for (let round = 0; round < 6 && requests < 26; round++) {
    const kind = classify(msg);
    if (!kind || found[kind] || !/required|missing|enter|provide|empty|cannot be blank/i.test(msg)) break;
    let ok = false;
    for (const name of FIELD_NAMES[kind]) {
      if (requests >= 26) break;
      const trial = Object.assign({}, body, { [name]: DUMMY[kind] });
      const m2 = messageOf(await post(trial)); requests++;
      steps.push({ sent: { [name]: DUMMY[kind] }, answer: m2 });
      if (m2 !== msg) { body = trial; msg = m2; found[kind] = name; ok = true; break; }
    }
    if (!ok) { steps.push({ note: 'None of the usual names worked for the "' + kind + '" field' }); break; }
  }
  return { field_names_found: found, last_answer: msg, steps };
}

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
  const headers = { Authorization: 'Token ' + key, 'Content-Type': 'application/json', Accept: 'application/json' };
  const send = (method, path, data) => axios({ method, url: base + path, data, headers, timeout: 9000, validateStatus: () => true, maxContentLength: 3 * 1024 * 1024, maxRedirects: 2 });
  const shape = (r) => {
    const isJson = r.data && typeof r.data === 'object', html = typeof r.data === 'string' && /<html/i.test(r.data);
    return {
      topKeys: isJson && !Array.isArray(r.data) ? Object.keys(r.data).map(k => k + (Array.isArray(r.data[k]) ? ' (list of ' + r.data[k].length + ')' : r.data[k] && typeof r.data[k] === 'object' ? ' (group)' : '')) : (Array.isArray(r.data) ? ['(a list of ' + r.data.length + ')'] : []),
      body: isJson ? clean(r.data, key) : html ? '(a web page, not data)' : clean(String(r.data || ''), key)
    };
  };
  const gets = await Promise.all(p.gets.map(async (c) => {
    try { const r = await send('GET', c.path); return Object.assign({ name: c.name, request: 'GET ' + base + c.path, status: r.status }, shape(r)); }
    catch (e) { return { name: c.name, request: 'GET ' + base + c.path, status: 0, topKeys: [], body: 'No answer: ' + (e.code || e.message) }; }
  }));
  const found = await Promise.all(p.discover.map(async (c) => {
    try {
      let lastStatus = 0;
      const out = await discoverFields(async (data) => { const r = await send('POST', c.path, data); lastStatus = r.status; return r; });
      return { name: c.name, request: 'POST ' + base + c.path + ' (invalid test values only, buys nothing)', status: lastStatus, topKeys: ['field_names_found', 'last_answer', 'steps'], body: JSON.parse(JSON.stringify(out).split(key).join('[hidden]')) };   // only field NAMES and the provider's own messages: nothing private to hide, except the key itself
    } catch (e) { return { name: c.name, request: 'POST ' + base + c.path, status: 0, topKeys: [], body: 'No answer: ' + (e.code || e.message) }; }
  }));
  return { ok: true, provider: p.label, results: gets.concat(found) };
}

module.exports = { inspect, _clean: clean };
