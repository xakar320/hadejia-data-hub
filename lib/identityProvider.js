'use strict';

const axios = require('axios');

function dojah(path, param) {
  const base = () => (process.env.IDV_DOJAH_BASE_URL || 'https://dojah.io').replace(/\/+$/, '');
  return {
    provider: 'dojah',
    method: 'GET',
    url: () => base() + path,
    headers: { AppId: '${IDV_DOJAH_APP_ID}', Authorization: '${IDV_DOJAH_SECRET_KEY}' },
    query: { [param]: `{{${param}}}` },
    entityPath: 'entity'
  };
}

const BUILTIN_DOJAH = {
  vnin: dojah('/api/v1/kyc/vnin', 'vnin')
};

// ---- ninslip.com (the provider we use): endpoints live in code, only IDV_NINSLIP_KEY is an env var ----
// ninslip wants: dateOfBirth as DD-MM-YYYY, gender as m / f, names in capitals (like the NIN records).
function prepareDemography(input) {
  const o = Object.assign({}, input);
  if (o.dateOfBirth != null) {
    const d = String(o.dateOfBirth).trim();
    let m = d.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/);          // 1990-12-25
    if (m) o.dateOfBirth = m[3].padStart(2, '0') + '-' + m[2].padStart(2, '0') + '-' + m[1];
    else {
      m = d.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/);            // 25/12/1990
      if (m) o.dateOfBirth = m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') + '-' + m[3];
    }
  }
  if (o.gender != null) {
    const g = String(o.gender).trim().toLowerCase();
    o.gender = g.startsWith('m') ? 'm' : g.startsWith('f') ? 'f' : g;
  }
  o.refid = 'HDH-' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 8).toUpperCase();   // the provider wants a unique reference
  ['firstName', 'lastName'].forEach((k) => { if (o[k] != null) o[k] = String(o[k]).trim().toUpperCase(); });
  return o;
}

// One request. Follows redirects itself (same host only) and keeps the method, body and Authorization header,
// because a plain redirect on a POST can turn it into a GET without the key ("API key required").
async function send(cfg) {
  let url = cfg.url, res;
  for (let hop = 0; hop < 4; hop++) {
    res = await axios(Object.assign({}, cfg, { url, maxRedirects: 0, validateStatus: () => true }));
    const loc = res.headers && (res.headers.location || res.headers.Location);
    if ([301, 302, 303, 307, 308].includes(res.status) && loc) {
      let next; try { next = new URL(loc, url); } catch (e) { return res; }
      if (next.host !== new URL(url).host) return res;
      url = next.toString();
      continue;
    }
    return res;
  }
  return res;
}

const NS_BASE = () => (process.env.IDV_NINSLIP_BASE_URL || 'https://api.ninslip.com').replace(/\/+$/, '');
const NS_HEAD = () => ({ Authorization: 'Bearer ${IDV_NINSLIP_KEY}', 'Content-Type': 'application/json', Accept: 'application/json' });

function ninslip(path, body, extra) {
  return Object.assign({
    provider: 'ninslip', method: 'POST', url: () => NS_BASE() + path, headers: NS_HEAD(),
    body: body, entityPath: 'data', okPath: 'status', okValue: 'success'
  }, extra || {});
}

// Second step of a two-step service (submit now, result later). The record stays PENDING until
// the provider reports a clear final state; anything unclear is left pending (never guessed).
function nsStatus(path, body, statePath, extra) {
  return Object.assign({
    method: 'POST', url: () => NS_BASE() + path, headers: NS_HEAD(), body: body,
    statePath: statePath, dataPath: 'data',
    successValues: ['successful', 'success', 'completed', 'complete', 'cleared', 'approved', 'done'],
    failValues: ['failed', 'fail', 'rejected', 'declined', 'unsuccessful', 'invalid', 'error', 'cancelled', 'canceled', 'not found', 'no record']
  }, extra || {});
}

function nsMod(fieldCode, data) {
  return ninslip('/nin_modification/', { nin: '{{nin}}', field_code: fieldCode, modification_data: data }, {
    async: true, referencePath: 'reference',
    status: nsStatus('/nin_modification/status.php', { nin: '{{nin}}', reference: '{{reference}}' },
      ['modification_status', 'request_status', 'status_text', 'data.status'])
  });
}

const NINSLIP = {
  nin: ninslip('/nin/', { number: '{{nin}}' }),
  nin_slip: ninslip('/nin/', { number: '{{nin}}' }),
  nin_phone: ninslip('/phone/', { number: '{{phone}}' }),
  nin_demography: ninslip('/demography/', {
    firstName: '{{firstName}}', lastName: '{{lastName}}', gender: '{{gender}}',
    dateOfBirth: '{{dateOfBirth}}', ref: '{{refid}}'
  }, { prepare: prepareDemography }),
  // NIN by tracking ID. The docs say /tracking-id/ (the price list says /Traking): set IDV_NINSLIP_TRACKING_PATH to change it.
  nin_tracking: ninslip('/tracking-id/', { number: '{{tracking_id}}' }, {
    url: () => NS_BASE() + (process.env.IDV_NINSLIP_TRACKING_PATH || '/tracking-id/')
  }),
  bvn: ninslip('/bvn/', { number: '{{bvn}}' }),
  bvn_retrieval: ninslip('/bvn_with_phone', { number: '{{phone}}' }),
  ipe_clearance: ninslip('/ipe_clearance/', { tracking_id: '{{tracking_id}}' }, {
    async: true, referencePath: 'reference',
    status: nsStatus('/ipe_clearance/status.php', { tracking_id: '{{tracking_id}}' }, ['clearance_status'])
  }),
  // NIN validation: the provider works on it and answers later. The docs show the status call as a GET with a JSON body,
  // so the same values are also sent in the query string.
  validation: ninslip('/nin_validation/', { nin: '{{nin}}', error_type: '{{error_type}}' }, {
    async: true, referencePath: 'reference',
    status: nsStatus('/nin_validation/status.php', { nin: '{{nin}}', reference: '{{reference}}' }, ['validation_status', 'data.status'],
      { method: 'GET', query: { nin: '{{nin}}', reference: '{{reference}}' } })
  }),
  // NIN modification (one service per field code, so each has its own price and ON/OFF switch)
  nin_mod_name: nsMod('032', { 'First Name': '{{first_name}}', 'Middle Name': '{{middle_name}}', 'Last Name': '{{last_name}}', Reason: '{{reason}}' }),
  nin_mod_phone: nsMod('033', { 'New Phone Number': '{{new_phone}}', Reason: '{{reason}}' }),
  nin_mod_gender: nsMod('034', { 'New Gender': '{{new_gender}}', Reason: '{{reason}}' }),
  nin_mod_dob: nsMod('035', {
    'First Name': '{{first_name}}', 'Middle Name': '{{middle_name}}', 'Last Name': '{{last_name}}',
    Gender: '{{gender}}', 'New DOB': '{{new_dob}}', Reason: '{{reason}}'
  }),
  nin_mod_address: nsMod('037', { 'New Address': '{{new_address}}', Reason: '{{reason}}' })
};

const BUILTIN = Object.assign({}, BUILTIN_DOJAH, NINSLIP);

function customSpecs() {
  const raw = process.env.IDV_ENDPOINTS_JSON;
  if (!raw) return {};
  try {
    const o = JSON.parse(raw);
    return o && typeof o === 'object' ? o : {};
  } catch (e) {
    console.error('[identity] IDV_ENDPOINTS_JSON is not valid JSON');
    return {};
  }
}

function getSpec(code) {
  const c = customSpecs()[code];
  if (NINSLIP[code] && !(c && c.override === true)) return NINSLIP[code];
  if (c && typeof c === 'object' && c.url) return Object.assign({ provider: 'custom', method: 'GET' }, c);
  return BUILTIN[code] || null;
}

function isAsync(code) {
  const spec = getSpec(code);
  return !!(spec && spec.async === true && spec.status);
}

const ENV_RE = /\$\{([A-Z0-9_]+)\}/g;

function envNames(str) {
  const out = [];
  String(str || '').replace(ENV_RE, (_, n) => { out.push(n); return ''; });
  return out;
}

function specStrings(spec) {
  const one = (s) => {
    const url = typeof s.url === 'function' ? s.url() : s.url;
    return [url].concat(Object.values(s.headers || {}), Object.values(s.query || {}), JSON.stringify(s.body || {}));
  };
  return one(spec).concat(spec.status ? one(spec.status) : []);
}

function isConfigured(code) {
  const spec = getSpec(code);
  if (!spec) return false;
  return specStrings(spec).every(s => envNames(s).every(n => !!process.env[n]));
}

function fill(str, input) {
  input = input || {};
  // If the service takes exactly one input, a placeholder whose name does not match still gets that value.
  const vals = Object.keys(input).map(k => input[k]).filter(v => v != null);
  const only = vals.length === 1 ? String(vals[0]).trim() : '';
  return String(str)
    .replace(ENV_RE, (_, n) => (process.env[n] || '').trim())
    .replace(/\{\{([a-z_0-9]+)\}\}/gi, (_, k) => (input[k] == null ? only : String(input[k]).trim()));
}

const PLACEHOLDER_ONLY = /^\{\{[a-z_0-9]+\}\}$/i;

function fillDeep(v, input) {
  if (typeof v === 'string') return fill(v, input);
  if (Array.isArray(v)) return v.map(x => fillDeep(x, input));
  if (v && typeof v === 'object') {
    const o = {};
    Object.keys(v).forEach((k) => {
      const filled = fillDeep(v[k], input);
      // an optional field left blank (e.g. middle name) is simply not sent
      if (typeof v[k] === 'string' && PLACEHOLDER_ONLY.test(v[k]) && filled === '') return;
      o[k] = filled;
    });
    return o;
  }
  return v;
}

function pick(obj, path) {
  return String(path || '').split('.').filter(Boolean).reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

const PHOTO_KEYS = ['photo', 'image', 'picture', 'passport', 'base64image'];
const DOC_KEYS = ['nin_id', 'slip', 'pdf', 'document', 'slip_pdf'];
const ID_KEYS = /^(nin|bvn|vnin|id_number)$/i;

function label(k) {
  return String(k).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, c => c.toUpperCase());
}

function mask(v) {
  const s = String(v);
  if (s.length <= 4) return s;
  return s.slice(0, 3) + '*'.repeat(Math.max(s.length - 5, 1)) + s.slice(-2);
}

const isB64 = (s) => typeof s === 'string' && s.length > 100 && /^[A-Za-z0-9+/=\s]+$/.test(s.slice(0, 200));

function normalise(entity) {
  const e = entity || {};
  const get = (...keys) => { for (const k of keys) { if (e[k]) return String(e[k]); } return ''; };
  const first = get('first_name', 'firstname', 'firstName');
  const middle = get('middle_name', 'middlename', 'middleName');
  const last = get('last_name', 'surname', 'lastname', 'lastName');
  const name = [last || null, first || null, middle || null].filter(Boolean).join(' ') || get('name', 'full_name', 'name_on_card');

  let photo = null;
  const documents = [];
  const fields = [];
  let idMasked = '';

  Object.keys(e).forEach((k) => {
    const v = e[k];
    const lk = k.toLowerCase();
    if (PHOTO_KEYS.includes(lk) && isB64(v)) {
      photo = String(v).replace(/^data:[^,]+,/, '').replace(/\s/g, '');
      return;
    }
    if (DOC_KEYS.includes(lk) && isB64(v)) {
      const b = String(v).replace(/\s/g, '');
      if (b.startsWith('JVBERi0')) documents.push({ kind: 'slip', mime: 'application/pdf', ext: 'pdf', base64: b });
      return;
    }
    if (v == null || v === '' || typeof v === 'object') return;
    const s = String(v);
    if (s.length > 300) return;
    if (ID_KEYS.test(k)) {
      const m = mask(s);
      if (!idMasked) idMasked = m;
      fields.push({ label: label(k), value: s });
      return;
    }
    fields.push({ label: label(k), value: s });
  });

  return { name, fields, photo, documents, idMasked };
}

async function call(code, input) {
  const spec = getSpec(code);
  if (!spec || !isConfigured(code)) {
    return { outcome: 'failed', message: 'This service is not configured yet', notConfigured: true, technical: true, detail: 'Not configured: the endpoint or an environment variable (e.g. IDV_NINSLIP_KEY) is missing for ' + code };
  }
  if (spec.prepare) input = spec.prepare(input);
  const url = fill(typeof spec.url === 'function' ? spec.url() : spec.url, input);
  const headers = fillDeep(spec.headers || {}, input);
  const params = spec.query ? fillDeep(spec.query, input) : undefined;
  const data = spec.body ? fillDeep(spec.body, input) : undefined;

  let res;
  try {
    res = await send({
      method: (spec.method || 'GET').toUpperCase(),
      url,
      headers,
      params,
      data,
      timeout: spec.timeoutMs || 25000,
      validateStatus: () => true,
      maxContentLength: 15 * 1024 * 1024
    });
  } catch (err) {
    return { outcome: 'uncertain', message: 'The provider did not answer in time', detail: 'No answer from the provider (' + (err && (err.code || err.message) || 'error') + ') · ' + (spec.method || 'GET') + ' ' + url };
  }

  const body = res.data;

  if (typeof body === 'string' && body.trim().startsWith('<')) {
    const titleMatch = body.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim() : body.replace(/<[^>]+>/g, ' ').trim().slice(0, 80);
    return { outcome: 'failed', message: `HTML (${res.status}) from ${url}: ${title}`, technical: true, detail: `The provider sent a web page instead of JSON (HTTP ${res.status}) from ${url}: ${title}. Check the endpoint URL.` };
  }

  const providerMsg = (body && typeof body === 'object' && (body.message || body.msg || body.error || body.detail))
    ? String(body.message || body.msg || body.error || body.detail).slice(0, 200)
    : '';

  const isHttpOk = res.status >= 200 && !(res.status >= 300);

  if (isHttpOk) {
    const entity = pick(body, spec.entityPath === undefined ? 'entity' : spec.entityPath) || null;
    if (spec.okPath && String(pick(body, spec.okPath)) !== String(spec.okValue)) {
      return { outcome: 'failed', message: providerMsg || 'No record found for this request', detail: `Provider answered "${providerMsg || 'status not success'}" (HTTP ${res.status}) · ${url}` };
    }
    if (spec.async) {
      return { outcome: 'submitted', message: 'Request submitted', providerRef: String(pick(body, spec.referencePath || 'reference') || '') };
    }
    if (entity && typeof entity === 'object' && Object.keys(entity).length > 0) {
      const n = normalise(entity);
      const pdf = spec.documentPath ? pick(body, spec.documentPath) : null;
      if (isB64(pdf) && String(pdf).replace(/\s/g, '').startsWith('JVBERi0')) {
        n.documents.push({ kind: 'slip', mime: 'application/pdf', ext: 'pdf', base64: String(pdf).replace(/\s/g, '') });
      }
      const providerRef = spec.referencePath ? pick(body, spec.referencePath) : (body.reportID || body.reference || '');
      return {
        outcome: 'success',
        message: 'Verified',
        entity,
        result: { name: n.name, fields: n.fields },
        photo: n.photo,
        documents: n.documents,
        idMasked: n.idMasked,
        providerRef: String(providerRef || '')
      };
    }
    return { outcome: 'failed', message: providerMsg || 'No record found for this request', detail: `Provider returned no data (HTTP ${res.status}): "${providerMsg || 'empty answer'}" · ${url}` };
  }

  const isClientErr = res.status >= 400 && !(res.status >= 500) && res.status !== 408 && res.status !== 429;
  if (isClientErr) {
    return { outcome: 'failed', message: providerMsg || `Provider rejected request (${res.status})`, technical: [401, 403, 404, 405].includes(res.status), detail: `HTTP ${res.status}: "${providerMsg || 'no message'}" · ${(spec.method || 'GET')} ${url}` };
  }

  return { outcome: 'uncertain', message: providerMsg || `Provider temporary error (${res.status})`, detail: `HTTP ${res.status}: "${providerMsg || 'no message'}" · ${(spec.method || 'GET')} ${url}` };
}

const COST_KEY = /(amount|charge|balance|cost|price|fee)/i;

/** Second step of a two-step service. Returns { outcome: 'success' | 'failed' | 'pending', ... }. Unclear answers stay 'pending'. */
async function check(code, input) {
  const spec = getSpec(code);
  const st = spec && spec.status;
  if (!spec || !spec.async || !st || !isConfigured(code)) {
    return { outcome: 'pending', message: 'Status check is not available for this service' };
  }
  const url = fill(typeof st.url === 'function' ? st.url() : st.url, input);
  const headers = fillDeep(st.headers || {}, input);
  const params = st.query ? fillDeep(st.query, input) : undefined;
  const data = st.body ? fillDeep(st.body, input) : undefined;

  let res;
  try {
    res = await send({
      method: (st.method || 'POST').toUpperCase(), url, headers, params, data,
      timeout: st.timeoutMs || 25000, validateStatus: () => true, maxContentLength: 5 * 1024 * 1024
    });
  } catch (err) {
    return { outcome: 'pending', message: 'The provider did not answer in time. Please check again shortly.' };
  }

  const body = res.data;
  if (!body || typeof body !== 'object') {
    return { outcome: 'pending', message: 'The provider sent an unexpected reply. Please check again shortly.' };
  }

  const providerMsg = (body.message || body.msg || body.error || body.detail)
    ? String(body.message || body.msg || body.error || body.detail).slice(0, 200) : '';

  const paths = Array.isArray(st.statePath) ? st.statePath : [st.statePath];
  let state = '';
  for (const p of paths) {
    const v = pick(body, p);
    if (v != null && typeof v !== 'object' && String(v).trim()) { state = String(v).trim(); break; }
  }
  const s = state.toLowerCase();

  if ((st.successValues || []).includes(s)) {
    let entity = pick(body, st.dataPath === undefined ? 'data' : st.dataPath);
    const clean = {};
    if (entity && typeof entity === 'object') {
      Object.keys(entity).forEach((k) => { if (!COST_KEY.test(k)) clean[k] = entity[k]; });
    }
    if (!Object.keys(clean).length) {
      clean.status = state;
      if (providerMsg) clean.message = providerMsg;
    }
    const n = normalise(clean);
    return { outcome: 'success', result: { name: n.name, fields: n.fields }, idMasked: n.idMasked };
  }
  if ((st.failValues || []).includes(s)) {
    return { outcome: 'failed', message: providerMsg || ('The request was ' + s), detail: `Status check: provider says "${state}"${providerMsg ? ' · ' + providerMsg : ''}` };
  }
  return { outcome: 'pending', message: providerMsg || 'Still processing. Please check again shortly.', detail: `Status check: no final answer yet (state "${state || 'none'}", HTTP ${res.status})${providerMsg ? ' · ' + providerMsg : ''}` };
}

module.exports = { call, check, isConfigured, isAsync, getSpec };
