'use strict';

/**
 * lib/featureSwitch.js — on/off switches the admin controls (stored in admin_settings).
 * If the switch row is missing, or cannot be read, the feature stays ON: a database hiccup must never
 * block your customers. (Every manual funding request is still checked by you before any money is added.)
 */

const { supabaseAdmin } = require('./supabaseAdmin');
const { ValidationError } = require('./validation');

const KEY = 'manual_funding_enabled';
const DEFAULT_MESSAGE = 'Manual funding is not available right now. Please try again later or contact support.';

async function manualFundingStatus() {
  try {
    const { data, error } = await supabaseAdmin.from('admin_settings').select('setting_value').eq('setting_key', KEY).maybeSingle();
    if (error || !data || !data.setting_value || typeof data.setting_value !== 'object') return { enabled: true, message: '' };
    const v = data.setting_value;
    return { enabled: v.enabled !== false, message: String(v.message || '').trim().slice(0, 300) };
  } catch (e) { return { enabled: true, message: '' }; }
}

/** Throws a clear message (HTTP 400 on the website) when manual funding is switched off. */
async function assertManualFundingOn() {
  const s = await manualFundingStatus();
  if (!s.enabled) {
    const err = new ValidationError(s.message || DEFAULT_MESSAGE);
    err.code = 'MANUAL_FUNDING_OFF';
    throw err;
  }
}

module.exports = { manualFundingStatus, assertManualFundingOn, DEFAULT_MESSAGE };
