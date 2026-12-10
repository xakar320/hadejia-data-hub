'use strict';

/**
 * lib/ledger.js — "Notes": a private cash book for the admin.
 * Accounts (people) with Cash In / Cash Out entries. Balance = total in - total out.
 * Only reachable through the admin API (requireAdmin); the tables have RLS on and no policies.
 */

const { supabaseAdmin } = require('./supabaseAdmin');
const { ValidationError } = require('./validation');

const PAGE = 1000;                                   // Supabase returns at most 1000 rows per request
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (x) => Math.round(Number(x) * 100) / 100;

async function fetchAll(build) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

function needId(id, what) {
  if (!UUID_RE.test(String(id || ''))) throw new ValidationError((what || 'Item') + ' is not valid');
  return String(id);
}

function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  if (!n) throw new ValidationError('Please type a name');
  if (n.length > 80) throw new ValidationError('The name is too long (80 letters at most)');
  return n;
}

async function nameTaken(name, exceptId) {
  const rows = await fetchAll(() => supabaseAdmin.from('ledger_accounts').select('id,name').order('id'));
  const low = name.toLowerCase();
  return rows.some(x => x.id !== exceptId && String(x.name).toLowerCase() === low);
}

async function listAccounts() {
  const accounts = await fetchAll(() => supabaseAdmin.from('ledger_accounts').select('*').order('name', { ascending: true }).order('id'));
  const entries = await fetchAll(() => supabaseAdmin.from('ledger_entries').select('account_id,kind,amount,occurred_at').order('id'));
  const by = {};
  entries.forEach((e) => {
    const a = by[e.account_id] = by[e.account_id] || { in: 0, out: 0, count: 0, last: null };
    if (e.kind === 'in') a.in += Number(e.amount); else a.out += Number(e.amount);
    a.count += 1;
    if (!a.last || new Date(e.occurred_at) > new Date(a.last)) a.last = e.occurred_at;
  });
  let tin = 0, tout = 0;
  const list = accounts.map((a) => {
    const s = by[a.id] || { in: 0, out: 0, count: 0, last: null };
    tin += s.in; tout += s.out;
    return { id: a.id, name: a.name, total_in: r2(s.in), total_out: r2(s.out), balance: r2(s.in - s.out), entries: s.count, last_at: s.last };
  });
  return { accounts: list, totals: { total_in: r2(tin), total_out: r2(tout), balance: r2(tin - tout) } };
}

async function createAccount(name) {
  const n = cleanName(name);
  if (await nameTaken(n, null)) throw new ValidationError('An account with this name already exists');
  const { data, error } = await supabaseAdmin.from('ledger_accounts').insert({ name: n }).select('*').single();
  if (error) throw new Error(error.message);
  return { id: data.id, name: data.name };
}

async function renameAccount(id, name) {
  needId(id, 'Account');
  const n = cleanName(name);
  if (await nameTaken(n, id)) throw new ValidationError('An account with this name already exists');
  const { data, error } = await supabaseAdmin.from('ledger_accounts').update({ name: n }).eq('id', id).select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new ValidationError('Account not found');
  return { id: data.id, name: data.name };
}

async function deleteAccount(id) {
  needId(id, 'Account');
  const { error } = await supabaseAdmin.from('ledger_accounts').delete().eq('id', id);   // entries go with it (cascade)
  if (error) throw new Error(error.message);
  return { id };
}

/** All entries of one account with the running balance after each one, newest first. from/to (ISO) only limit what is shown and totalled. */
async function listEntries(accountId, range) {
  needId(accountId, 'Account');
  const acc = await supabaseAdmin.from('ledger_accounts').select('*').eq('id', accountId).maybeSingle();
  if (acc.error) throw new Error(acc.error.message);
  if (!acc.data) throw new ValidationError('Account not found');

  const all = await fetchAll(() => supabaseAdmin.from('ledger_entries').select('*').eq('account_id', accountId).order('occurred_at', { ascending: true }).order('id'));
  all.sort((a, b) => (new Date(a.occurred_at) - new Date(b.occurred_at)) || (new Date(a.created_at) - new Date(b.created_at)) || String(a.id).localeCompare(String(b.id)));

  let bal = 0, oin = 0, oout = 0;
  const rows = all.map((e) => {
    const amt = Number(e.amount);
    if (e.kind === 'in') { bal += amt; oin += amt; } else { bal -= amt; oout += amt; }
    return { id: e.id, kind: e.kind, amount: r2(amt), note: e.note || '', occurred_at: e.occurred_at, balance: r2(bal) };
  });

  const from = range && range.from ? new Date(range.from).getTime() : null;
  const to = range && range.to ? new Date(range.to).getTime() : null;
  const shown = rows.filter((e) => {
    const t = new Date(e.occurred_at).getTime();
    return (from === null || t >= from) && (to === null || t < to);
  });
  const pin = shown.filter(e => e.kind === 'in').reduce((x, e) => x + e.amount, 0);
  const pout = shown.filter(e => e.kind === 'out').reduce((x, e) => x + e.amount, 0);

  return {
    account: { id: acc.data.id, name: acc.data.name },
    entries: shown.reverse(),
    totals: { total_in: r2(pin), total_out: r2(pout), balance: r2(pin - pout) },
    overall: { total_in: r2(oin), total_out: r2(oout), balance: r2(oin - oout) }
  };
}

function cleanEntry(b) {
  const kind = b.kind === 'in' || b.kind === 'out' ? b.kind : null;
  if (!kind) throw new ValidationError('Choose Cash In or Cash Out');
  const amount = r2(b.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError('Enter an amount greater than zero');
  if (amount > 1e12) throw new ValidationError('That amount is too large');
  const note = String(b.note || '').trim().slice(0, 300);
  const when = b.occurred_at ? new Date(b.occurred_at) : new Date();
  if (Number.isNaN(when.getTime())) throw new ValidationError('The date or time is not valid');
  return { kind, amount, note, occurred_at: when.toISOString() };
}

async function saveEntry(b) {
  b = b || {};
  const clean = cleanEntry(b);
  if (b.id) {
    needId(b.id, 'Entry');
    const { data, error } = await supabaseAdmin.from('ledger_entries').update(clean).eq('id', b.id).select('*').maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new ValidationError('Entry not found');
    return { id: data.id };
  }
  needId(b.account_id, 'Account');
  const acc = await supabaseAdmin.from('ledger_accounts').select('id').eq('id', b.account_id).maybeSingle();
  if (!acc.data) throw new ValidationError('Account not found');
  const { data, error } = await supabaseAdmin.from('ledger_entries').insert({ account_id: b.account_id, ...clean }).select('*').single();
  if (error) throw new Error(error.message);
  return { id: data.id };
}

async function deleteEntry(id) {
  needId(id, 'Entry');
  const { error } = await supabaseAdmin.from('ledger_entries').delete().eq('id', id);
  if (error) throw new Error(error.message);
  return { id };
}

module.exports = { listAccounts, createAccount, renameAccount, deleteAccount, listEntries, saveEntry, deleteEntry };
