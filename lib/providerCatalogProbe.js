'use strict';

/**
 * lib/providerCatalogProbe.js — asks Plinno / SuperCheapData for their plan list (Admin only, READ ONLY).
 *
 * These two providers do not publish a plan-list endpoint we know for certain, so this tries a short list of
 * the usual read-only GET addresses with your API key and shows the first one that returns plans.
 * It only sends GET requests. It never buys anything and never touches a wallet or a transaction.
 * If nothing answers with plans, it returns what each address said, so we can see what the provider offers.
 */

const axios = require('axios');

const PROVIDERS = {
  plinno: { label: 'Plinno', key: () => process.env.PLINNO_API_KEY, base: () => (process.env.PLINNO_BASE_URL || 'https://ruhuufundsdata.com.ng/api').replace(/\/+$/, ''), keyName: 'PLINNO_API_KEY' },
  supercheapdata: { label: 'SuperCheapData', key: () => process.env.SUPERCHEAPDATA_API_KEY, base: () => 'https://supercheapdata.com/api', keyName: 'SUPERCHEAPDATA_API_KEY' }
};
const PATHS = ['/data/plans', '/plans', '/data-plans', '/dataplans', '/data/prices', '/prices', '/services', '/networks', '/data', '/user'];

const first = (o, keys) => { for (const k of keys) if (o[k] != null && o[k] !== '' && typeof o[k] !== 'object') return o[k]; return null; };
const ID_KEYS = ['plan_id', 'planId', 'plan_code', 'planCode', 'dataplan_id', 'variation_code', 'id', 'code', 'plan'];
const NAME_KEYS = ['plan_name', 'planName', 'name', 'title', 'description', 'data_size', 'size', 'plan'];
const PRICE_KEYS = ['amount', 'price', 'plan_amount', 'user_price', 'selling_price', 'api_price', 'cost', 'reseller_price'];
const NET_KEYS = ['network', 'network_name', 'networkName', 'network_type', 'networkType'];
const VALID_KEYS = ['validity', 'duration', 'month_validate', 'days', 'plan_validity'];

/** Finds lists of plan-like objects anywhere in the answer (top-level list, {data:[...]}, or lists grouped by network). */
function extractPlans(node, group, depth, out) {
  if (depth > 5 || node == null) return out;
  if (Array.isArray(node)) {
    node.forEach((item) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const id = first(item, ID_KEYS), price = first(item, PRICE_KEYS);
        if (id != null && (price != null || first(item, NAME_KEYS) != null)) {
          out.push({
            network: String(first(item, NET_KEYS) || group || ''), name: String(first(item, NAME_KEYS) || ''),
            plan_id: String(id), network_type: item.network_type != null ? String(item.network_type) : '',
            price: price != null ? String(price) : '', validity: String(first(item, VALID_KEYS) || '')
          });
        } else extractPlans(item, group, depth + 1, out);
      } else if (Array.isArray(item)) extractPlans(item, group, depth + 1, out);
    });
  } else if (typeof node === 'object') {
    Object.keys(node).forEach((k) => extractPlans(node[k], /^(data|plans?|result|results|items|entity)$/i.test(k) ? group : k, depth + 1, out));
  }
  return out;
}

async function probe(provider) {
  const p = PROVIDERS[provider];
  if (!p) return { ok: false, error: 'Unknown provider', attempts: [] };
  const key = p.key();
  if (!key) return { ok: false, error: p.keyName + ' is not set in Vercel environment variables.', attempts: [] };
  const base = p.base();
  const attempts = await Promise.all(PATHS.map(async (path) => {
    try {
      const r = await axios.get(base + path, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, timeout: 9000, validateStatus: () => true, maxContentLength: 4 * 1024 * 1024, maxRedirects: 2 });
      const isJson = r.data && typeof r.data === 'object';
      const rows = isJson ? extractPlans(r.data, '', 0, []) : [];
      let note = rows.length ? rows.length + ' plans found' : isJson ? 'answered, but no plan list in it' : (typeof r.data === 'string' && /<html/i.test(r.data) ? 'a web page, not data' : 'no usable answer');
      if (isJson && !rows.length && r.data.message) note += ': ' + String(r.data.message).slice(0, 100);
      return { path, status: r.status, note, rows };
    } catch (e) { return { path, status: 0, note: 'no answer (' + (e.code || e.message) + ')', rows: [] }; }
  }));
  const best = attempts.filter(a => a.rows.length).sort((a, b) => b.rows.length - a.rows.length)[0];
  const seen = new Set(), rows = [];
  (best ? best.rows : []).forEach((r) => { const k = r.network + '|' + r.plan_id + '|' + r.name; if (!seen.has(k)) { seen.add(k); rows.push(r); } });
  return {
    ok: !!best, provider: p.label, endpoint: best ? base + best.path : null, count: rows.length, rows: rows.slice(0, 1500),
    attempts: attempts.map(a => ({ path: a.path, status: a.status, note: a.note })),
    error: best ? null : p.label + ' did not return a plan list on any of the usual addresses.'
  };
}

module.exports = { probe, _extractPlans: extractPlans };
