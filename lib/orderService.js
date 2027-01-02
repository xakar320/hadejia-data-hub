'use strict';

/**
 * lib/orderService.js
 * ---------------------------------------------------------------------
 * The core "place an order" pipeline, extracted out of api/place-order.js
 * so it has exactly ONE implementation shared by every caller — the
 * HTTP endpoint (api/place-order.js) and the WhatsApp bot
 * (api/whatsapp-webhook.js) both call executeOrder() here rather than
 * each having their own copy of this logic.
 *
 *   1. validation.js    -> rejects malformed input before anything else runs.
 *   2. auth.js verifyPin -> confirms the caller's transaction PIN.
 *   3. (this file)       -> resolves authoritative price/product details
 *                           directly from the relevant *_plans table.
 *   4. transactions.js   -> creates a 'pending' transaction, which
 *                           atomically debits the wallet via wallet.js.
 *   5. autosync.js       -> calls AutosyncNG to fulfill the order.
 *   6. transactions.js   -> transitions pending -> success/failed;
 *                           markFailed() auto-refunds the wallet.
 *
 * See api/place-order.js's original header comments for the full
 * pricing-integrity and transaction-outcome notes — they still apply
 * unchanged; this file just relocates the code.
 * ---------------------------------------------------------------------
 */

const { verifyPin } = require('./auth');
const validation = require('./validation');
const wallet = require('./wallet');
const transactions = require('./transactions');
const autosync = require('./autosync');
const supercheapdata = require('./supercheapdata');
const plinno = require('./plinno');
const khalifadata = require('./khalifadata');
const absvendor = require('./absvendor');
const { supabaseAdmin } = require('./supabaseAdmin');

const {
  ValidationError,
  validateRequiredFields,
  validateUUID,
  validatePhone,
  validateProductId,
  validateAmount,
  validateVariationCode,
  validateRequestRef,
  validatePin
} = validation;

class OrderFailedError extends Error {
  constructor(message, { details = null } = {}) {
    super(message);
    this.name = 'OrderFailedError';
    this.code = 'PURCHASE_FAILED';
    this.statusCode = 402;
    this.details = details;
  }
}

// -----------------------------------------------------------------------
// Plan lookup helpers
// -----------------------------------------------------------------------

/**
 * Maps whatever free-text an admin typed into a data plan's
 * "Plan Type" field (e.g. "SME", "Gifting", "Data Transfer",
 * "Corporate", "Talk More") to the exact dataType string AutosyncNG's
 * API expects. Returns null if it can't confidently recognize it, so
 * the caller can fall back to a safe default and log a warning rather
 * than silently guessing wrong.
 */
function normalizeDataType(planType) {
  if (!planType || typeof planType !== 'string') return null;
  const v = planType.toLowerCase().replace(/[\s_-]+/g, '');

  if (v.includes('gift')) return 'data-gifting';
  if (v.includes('transfer')) return 'data-transfer';
  if (v.includes('corporate') || v.includes('corp')) return 'data-corporate';
  if (v.includes('talkmore') || v.includes('talk')) return 'talk-more';
  if (v.includes('sme')) return 'data-sme';

  return null;
}

async function fetchActivePlan(table, filters, notFoundMessage) {
  let query = supabaseAdmin.from(table).select('*');
  for (const [column, value] of Object.entries(filters)) {
    query = query.eq(column, value);
  }
  const { data, error } = await query.maybeSingle();

  if (error) {
    throw new Error(`Failed to look up ${table}: ${error.message}`);
  }
  if (!data || data.status !== 'active') {
    throw new ValidationError(notFoundMessage, {
      details: [{ field: 'planId', message: notFoundMessage }]
    });
  }
  return data;
}

async function fetchProviderProductId(table, providerColumn, providerValue, notFoundMessage) {
  const { data, error } = await supabaseAdmin
    .from(table)
    .select('product_id')
    .eq(providerColumn, providerValue)
    .eq('status', 'active')
    .not('product_id', 'is', null)
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to look up ${table}: ${error.message}`);
  }
  if (!data || !data.product_id) {
    throw new ValidationError(notFoundMessage, {
      details: [{ field: 'network', message: notFoundMessage }]
    });
  }
  return data.product_id;
}

// -----------------------------------------------------------------------
// Order resolvers — one per supported `type`.
// -----------------------------------------------------------------------

/**
 * Picks the price a specific customer should pay for a plan —
 * reseller_price if they're an approved reseller AND that plan has
 * one configured, otherwise the normal selling_price. Falls back
 * safely to selling_price if reseller_price is null (not every plan
 * needs a special reseller rate).
 */
function effectivePrice(plan, isReseller) {
  if (isReseller && plan.reseller_price !== null && plan.reseller_price !== undefined) {
    return Number(plan.reseller_price);
  }
  return Number(plan.selling_price);
}

/**
 * Builds the provider call for ONE data plan row (not a bundle):
 * returns { requestPayload, callProvider(reference) }. Shared by plain
 * data plans and by every component of a data bundle plan.
 */
function buildDataCall(plan, phone, body = {}) {
  const apiProvider = plan.api_provider || 'autosyncng';

  // BUGFIX: dataType used to be hardcoded to 'data-sme' for every
  // single data purchase, regardless of what category the plan
  // actually belongs to. A plan whose variation_code only exists
  // under AutosyncNG's "data-gifting" catalog (for example) would
  // then be purchased with dataType:'data-sme', and AutosyncNG
  // correctly rejects that as "Invalid product code" — but only
  // AFTER the wallet had already been debited, leaving the
  // transaction stuck 'pending'. Now dataType is derived from the
  // plan's own plan_type column, matching whichever AutosyncNG
  // category it was actually sourced from. body.dataType (if ever
  // explicitly passed) still wins, for backward compatibility.
  const dataType = body.dataType || normalizeDataType(plan.plan_type) || 'data-sme';
  if (autosync.isAutosyncProvider(apiProvider) && !body.dataType && !normalizeDataType(plan.plan_type)) {
    console.warn(
      `[orderService] Data plan ${plan.id} has no recognizable plan_type ("${plan.plan_type}") — ` +
      `falling back to 'data-sme'. Set "Plan Type" correctly in admin.html to fix this.`
    );
  }

  if (apiProvider === 'absvendor') {
    // ABS Vendor column reuse:
    // product_id -> ABS airtimetid = network provider's product_trackid
    //               (data IDs, e.g. MTN56TFD — differ from airtime IDs)
    // plan_code  -> ABS cardunittid = the plan's trackid
    const absNetworkId = validateProductId(
      plan.product_id,
      'airtimetid (plan is missing its ABS Vendor network ID — set it in the product_id field in admin.html)'
    );
    const absPlanId = validateVariationCode(
      plan.plan_code,
      'cardunittid (plan is missing its ABS Vendor plan trackid — set it in the plan_code field in admin.html)'
    );

    return {
      requestPayload: { apiProvider, absNetworkId, absPlanId },
      callProvider: () => absvendor.purchaseData({ phone, networkId: absNetworkId, planId: absPlanId })
    };
  }

  if (apiProvider === 'plinno') {
    // Column reuse, same convention as the supercheapdata branch below:
    // product_id -> Plinno's network_type (e.g. "mtn_dt")
    // plan_code  -> Plinno's plan_id
    const networkType = validateProductId(
      plan.product_id,
      'networkType (plan is missing its Plinno network_type — set it in the product_id field in admin.html)'
    );
    const plinnoPlanId = validateVariationCode(
      plan.plan_code,
      'planId (plan is missing its Plinno plan_id — set it in the plan_code field in admin.html)'
    );

    return {
      requestPayload: { apiProvider, networkType, plinnoPlanId },
      callProvider: (reference) =>
        plinno.purchaseData({ phone, networkType, planId: plinnoPlanId, reference })
    };
  }

  if (apiProvider === 'khalifadata') {
    // Column reuse, same convention as the other providers:
    // product_id -> Khalifadata's network id (e.g. 1)
    // plan_code  -> Khalifadata's "Data Plan ID"
    const kNetworkId = validateProductId(
      plan.product_id,
      'networkId (plan is missing its Khalifadata network id — set it in the product_id field in admin.html)'
    );
    const kPlanId = validateVariationCode(
      plan.plan_code,
      'planId (plan is missing its Khalifadata Data Plan ID — set it in the plan_code field in admin.html)'
    );

    return {
      requestPayload: { apiProvider, kNetworkId, kPlanId },
      callProvider: () => khalifadata.purchaseData({ phone, networkId: kNetworkId, planId: kPlanId })
    };
  }

  if (apiProvider === 'supercheapdata') {
    // Column reuse per migration 14_data_plans_api_provider.sql:
    // product_id -> SuperCheapData's network_type (e.g. "mtn_dt")
    // plan_code  -> SuperCheapData's plan_id (e.g. "500MB_30_DAYS")
    const networkType = validateProductId(
      plan.product_id,
      'networkType (plan is missing its SuperCheapData network_type — set it in the product_id field in admin.html)'
    );
    const scdPlanId = validateVariationCode(
      plan.plan_code,
      'planId (plan is missing its SuperCheapData plan_id — set it in the plan_code field in admin.html)'
    );

    return {
      requestPayload: { apiProvider, networkType, scdPlanId },
      callProvider: (reference) =>
        supercheapdata.purchaseData({ phone, networkType, planId: scdPlanId, reference })
    };
  }

  const variationCode = validateVariationCode(plan.plan_code, 'variationCode');
  const productId = validateProductId(
    plan.product_id,
    'productId (plan is missing its AutosyncNG product_id — set it in admin.html first)'
  );

  return {
    requestPayload: { apiProvider, productId, variationCode, dataType },
    callProvider: (reference) =>
      autosync.forAccount(apiProvider).purchaseData({
        phone,
        productId,
        variationCode,
        dataType,
        portedNo: !!body.portedNo,
        reference
      })
  };
}

async function resolveDataOrder(body, isReseller) {
  validateRequiredFields(body, ['planId', 'phone']);

  const planId = validateUUID(body.planId, 'planId');
  const phone = validatePhone(body.phone, 'phone');

  const plan = await fetchActivePlan('data_plans', { id: planId }, 'Data plan not found or inactive');

  // Shown in transaction history as "<network> · <this> " — lets the
  // customer see how much data and for how long they bought, not just
  // the amount they paid.
  const sizeAndValidity = [plan.data_size, plan.validity].filter(Boolean).join(' · ');
  const recipientLabel = sizeAndValidity ? `${sizeAndValidity} → ${phone}` : phone;

  if (Array.isArray(plan.bundle_items) && plan.bundle_items.filter(Boolean).length > 0) {
    return resolveBundleOrder(plan, planId, phone, isReseller, recipientLabel, {
      table: 'data_plans',
      buildCall: (p) => buildDataCall(p, phone, body)
    });
  }

  const { requestPayload, callProvider } = buildDataCall(plan, phone, body);

  return {
    amount: effectivePrice(plan, isReseller),
    costPrice: Number(plan.cost_price),
    network: plan.network,
    recipient: recipientLabel,
    planId,
    requestPayload,
    callProvider
  };
}

/**
 * Builds the provider call for ONE voice plan row (not a bundle):
 * returns { requestPayload, callProvider(reference) }. Shared by plain
 * voice plans and by every component of a bundle plan.
 */
function buildVoiceCall(plan, phone) {
  const voiceProvider = plan.api_provider || 'autosyncng';

  if (!autosync.isAutosyncProvider(voiceProvider)) {
    // Same column convention as data plans:
    //   product_id -> network id (ABS airtimetid | Plinno/SCD network_type)
    //   plan_code  -> plan id    (ABS cardunittid | Plinno/SCD plan_id)
    const netId = validateProductId(plan.product_id, 'product_id (voice plan is missing its provider network ID — set it in admin.html)');
    const pCode = validateVariationCode(plan.plan_code, 'plan_code (voice plan is missing its provider plan ID — set it in admin.html)');
    let callProvider;
    if (voiceProvider === 'absvendor') {
      callProvider = () => absvendor.purchaseData({ phone, networkId: netId, planId: pCode });
    } else if (voiceProvider === 'plinno') {
      callProvider = (reference) => plinno.purchaseData({ phone, networkType: netId, planId: pCode, reference });
    } else if (voiceProvider === 'supercheapdata') {
      callProvider = (reference) => supercheapdata.purchaseData({ phone, networkType: netId, planId: pCode, reference });
    } else {
      throw new ValidationError(`Unsupported voice API provider: ${voiceProvider}`, {
        details: [{ field: 'api_provider', message: `Unsupported voice API provider: ${voiceProvider}` }]
      });
    }
    return { requestPayload: { apiProvider: voiceProvider, networkId: netId, planCode: pCode }, callProvider };
  }

  const variationCode = validateVariationCode(plan.plan_code, 'variationCode');
  const productId = validateProductId(
    plan.product_id,
    'productId (plan is missing its AutosyncNG product_id — set it in admin.html first)'
  );
  return {
    requestPayload: Object.assign({ productId, variationCode, dataType: 'talk-more' }, voiceProvider === 'autosyncng2' ? { apiProvider: voiceProvider } : {}),
    callProvider: (reference) =>
      autosync.forAccount(voiceProvider).purchaseData({ phone, productId, variationCode, dataType: 'talk-more', reference })
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Bundle plan: one purchase (e.g. ₦700) that delivers several other
 * plans of the same table (voice_plans or data_plans) (e.g. ₦500 + ₦200). The customer is debited once.
 *
 * Outcome rules (see executeOrder for the money side):
 *   - nothing delivered, every part rejected  -> 'failed'  (full refund)
 *   - some parts delivered, some rejected      -> 'successful' + partial
 *                                                 (the rejected parts'
 *                                                 share is refunded)
 *   - any part's outcome unknown (timeout)     -> 'error' + isTimeout
 *                                                 (left pending for admin;
 *                                                 never refunded on a guess)
 * Parts are never retried (double-delivery risk).
 */
async function resolveBundleOrder(plan, planId, phone, isReseller, recipientLabel, opts = {}) {
  const table = opts.table || 'voice_plans';
  const buildCall = opts.buildCall || ((p) => buildVoiceCall(p, phone));
  const ids = plan.bundle_items.filter(Boolean).map(String);

  const { data: rows, error } = await supabaseAdmin.from(table).select('*').in('id', ids);
  if (error) throw new Error(`Failed to look up bundle components: ${error.message}`);

  const byId = new Map((rows || []).map((r) => [String(r.id), r]));
  const parts = ids.map((id) => byId.get(id));
  if (parts.some((p) => !p)) {
    throw new ValidationError('This bundle is misconfigured (a component plan no longer exists)', {
      details: [{ field: 'planId', message: 'Bundle component plan missing' }]
    });
  }
  if (parts.some((p) => Array.isArray(p.bundle_items) && p.bundle_items.length > 0)) {
    throw new ValidationError('A bundle cannot contain another bundle', {
      details: [{ field: 'planId', message: 'Nested bundles are not supported' }]
    });
  }

  const amount = effectivePrice(plan, isReseller);
  const weights = parts.map((p) => Math.max(effectivePrice(p, isReseller), 0));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  // The bundle price split across its parts in proportion to each
  // part's own price (sums back to exactly `amount`); equal split if
  // no part has a price.
  const shares = weights.map((w) => round2(weightSum > 0 ? (amount * w) / weightSum : amount / parts.length));
  shares[shares.length - 1] = round2(amount - shares.slice(0, -1).reduce((a, b) => a + b, 0));

  const calls = parts.map((p) => buildCall(p));
  const costs = parts.map((p) => Number(p.cost_price) || 0);

  return {
    amount,
    costPrice: round2(costs.reduce((a, b) => a + b, 0)),
    network: plan.network,
    recipient: recipientLabel,
    planId,
    requestPayload: { apiProvider: 'bundle', bundle: ids },
    callProvider: async (reference) => {
      const results = [];
      let uncertain = false;

      for (let i = 0; i < calls.length; i++) {
        const r = await calls[i].callProvider(`${reference}P${i + 1}`);
        results.push(r);
        if (isUncertain(r) || isRefTaken(r)) { uncertain = true; break; }
      }

      const okIdx = results.map((r, i) => (r.status === 'successful' ? i : -1)).filter((i) => i >= 0);
      const summary = parts.map((p, i) => ({
        planId: p.id,
        name: p.plan_name,
        share: shares[i],
        outcome: results[i] ? (results[i].status === 'successful' ? 'delivered' : (isUncertain(results[i]) || isRefTaken(results[i]) ? 'unknown' : 'rejected')) : 'not_attempted',
        message: results[i] ? results[i].message : null
      }));
      const raw = { bundle: summary };

      if (uncertain) {
        return {
          success: false, status: 'error', statusCode: null,
          message: 'Bundle part outcome unknown (timeout/network) — verify with the provider',
          reference: null, requestRef: null, amount: null, details: null, token: null, units: null,
          isTimeout: true, isNetworkError: false, data: null, raw
        };
      }

      if (okIdx.length === 0) {
        return {
          success: false, status: 'failed', statusCode: null,
          message: results.map((r) => r.message).filter(Boolean).join(' | ') || 'Bundle failed',
          reference: null, requestRef: null, amount: null, details: null, token: null, units: null,
          data: null, raw
        };
      }

      // No unknown outcomes past this point, so every part has a result.
      const failed = parts.map((_, i) => i).filter((i) => results[i].status !== 'successful');
      const result = {
        success: true, status: 'successful', statusCode: 200,
        message: failed.length ? 'Bundle partly delivered' : 'Bundle delivered',
        reference: null, requestRef: null, amount: null, details: null, token: null, units: null,
        data: null, raw
      };
      if (failed.length) {
        result.partial = {
          failedParts: failed.map((i) => ({ name: parts[i].plan_name, share: shares[i] })),
          refundAmount: round2(failed.reduce((a, i) => a + shares[i], 0)),
          refundedCost: round2(failed.reduce((a, i) => a + costs[i], 0))
        };
      }
      return result;
    }
  };
}

async function resolveVoiceOrder(body, isReseller) {
  validateRequiredFields(body, ['planId', 'phone']);

  const planId = validateUUID(body.planId, 'planId');
  const phone = validatePhone(body.phone, 'phone');

  const plan = await fetchActivePlan('voice_plans', { id: planId }, 'Voice plan not found or inactive');

  if (Array.isArray(plan.bundle_items) && plan.bundle_items.filter(Boolean).length > 0) {
    return resolveBundleOrder(plan, planId, phone, isReseller, phone);
  }

  const { requestPayload, callProvider } = buildVoiceCall(plan, phone);

  return {
    amount: effectivePrice(plan, isReseller),
    costPrice: Number(plan.cost_price),
    network: plan.network,
    recipient: phone,
    planId,
    requestPayload,
    callProvider
  };
}

async function resolveAirtimeOrder(body) {
  validateRequiredFields(body, ['network', 'phone', 'amount']);

  const network = String(body.network).toUpperCase();
  const phone = validatePhone(body.phone, 'phone');

  const plan = await fetchActivePlan(
    'airtime_plans',
    { network },
    `Airtime is not currently available for ${network}`
  );

  const amount = validateAmount(body.amount, 'amount', {
    min: Number(plan.min_amount),
    max: Number(plan.max_amount)
  });
  const costPrice = Math.round(amount * (1 - Number(plan.discount_percentage) / 100) * 100) / 100;

  const apiProvider = plan.api_provider || 'autosyncng';

  if (apiProvider === 'absvendor') {
    // ABS Vendor: product_id -> ABS's airtimetid (e.g. MTNAIR6TFD,
    // GLOT66TFD, AIR67YDCFD, 9MOB67YT). Whole naira, min 50.
    const airtimeId = validateProductId(
      plan.product_id,
      'airtimetid (plan is missing its ABS Vendor airtime ID — set it in the product_id field in admin.html)'
    );

    return {
      amount,
      costPrice,
      network,
      recipient: phone,
      planId: null,
      requestPayload: { apiProvider, airtimeId },
      callProvider: () => absvendor.purchaseAirtime({ phone, airtimeId, amount })
    };
  }

  if (apiProvider === 'plinno') {
    // Column reuse, same convention as resolveDataOrder's plinno
    // branch: product_id -> Plinno's network_id (1=MTN, 2=AIRTEL,
    // 3=9MOBILE, 4=GLO — NOT the same numbering as AutosyncNG).
    const networkId = validateProductId(
      plan.product_id,
      'networkId (plan is missing its Plinno network_id — set it in the product_id field in admin.html)'
    );

    return {
      amount,
      costPrice,
      network,
      recipient: phone,
      planId: null,
      requestPayload: { apiProvider, networkId },
      callProvider: (reference) => plinno.purchaseAirtime({ phone, networkId, amount, reference })
    };
  }

  const productId = validateProductId(
    plan.product_id,
    'productId (plan is missing its AutosyncNG product_id — set it in admin.html first)'
  );

  const endpointType = plan.endpoint_type || 'airtime';

  return {
    amount,
    costPrice,
    network,
    recipient: phone,
    planId: null,
    requestPayload: { apiProvider, productId, endpointType },
    callProvider: (reference) =>
      endpointType === 'airtime-share'
        ? autosync.forAccount(apiProvider).purchaseAirtimeShare({ phone, productId, amount, reference })
        : autosync.forAccount(apiProvider).purchaseAirtime({ phone, productId, amount, isMtnAwuf: !!body.isMtnAwuf, reference })
  };
}

/**
 * Splits a comma-separated string or array of recipients into a
 * deduped list of validated, normalized Nigerian phone numbers.
 * Reuses validatePhone (throws ValidationError on any bad entry) so
 * an SMS never goes out to a malformed number.
 */
function parseSmsRecipients(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const cleaned = list.map((r) => String(r).trim()).filter(Boolean);

  if (cleaned.length === 0) {
    throw new ValidationError('recipients must contain at least one phone number', {
      details: [{ field: 'recipients', message: 'recipients must contain at least one phone number' }]
    });
  }
  if (cleaned.length > 1000) {
    throw new ValidationError('recipients cannot exceed 1000 numbers per request', {
      details: [{ field: 'recipients', message: 'Maximum 1000 recipients per request' }]
    });
  }

  const normalized = cleaned.map((r) => validatePhone(r, 'recipients'));
  return [...new Set(normalized)];
}

/**
 * SMS pricing is unit-based rather than plan-based (per AutosyncNG
 * docs: units = ceil(message.length / 160) x recipients.length,
 * billed per unit), so this reads a single active row from
 * sms_plans (rather than filtering by network/id like the other
 * *_plans tables) for price_per_unit / cost_per_unit / a default
 * sender_id, and computes amount/costPrice here rather than off a
 * fixed selling_price.
 *
 * Required table (create once in Supabase if it doesn't exist yet):
 *   sms_plans (
 *     id uuid primary key default gen_random_uuid(),
 *     status text not null default 'active',
 *     sender_id text,                 -- default sender ID, used if the caller doesn't pass one
 *     price_per_unit numeric not null,        -- what the customer pays per unit
 *     cost_per_unit numeric,                  -- what AutosyncNG charges per unit (for profit tracking; falls back to price_per_unit)
 *     reseller_price_per_unit numeric         -- optional discounted per-unit rate for resellers
 *   )
 * Insert exactly one 'active' row to configure pricing.
 */
async function resolveSmsOrder(body, isReseller) {
  validateRequiredFields(body, ['recipients', 'message']);

  const message = String(body.message).trim();
  if (!message) {
    throw new ValidationError('message is required', {
      details: [{ field: 'message', message: 'message is required' }]
    });
  }
  if (message.length > 1000) {
    throw new ValidationError('message must be at most 1000 characters', {
      details: [{ field: 'message', message: 'message must be at most 1000 characters' }]
    });
  }

  const recipients = parseSmsRecipients(body.recipients);

  const plan = await fetchActivePlan('sms_plans', {}, 'SMS sending is not currently available');

  const pricePerUnit =
    isReseller && plan.reseller_price_per_unit !== null && plan.reseller_price_per_unit !== undefined
      ? Number(plan.reseller_price_per_unit)
      : Number(plan.price_per_unit);

  const costPerUnit =
    plan.cost_per_unit !== null && plan.cost_per_unit !== undefined ? Number(plan.cost_per_unit) : pricePerUnit;

  const segments = Math.ceil(message.length / 160);
  const units = segments * recipients.length;

  const amount = Math.round(units * pricePerUnit * 100) / 100;
  const costPrice = Math.round(units * costPerUnit * 100) / 100;

  const senderId = (body.senderId ? String(body.senderId).trim() : '') || plan.sender_id;
  if (!senderId) {
    throw new ValidationError('senderId is required (no default sender_id configured)', {
      details: [{ field: 'senderId', message: 'senderId is required (no default sender_id configured)' }]
    });
  }
  if (senderId.length > 20) {
    throw new ValidationError('senderId must be at most 20 characters', {
      details: [{ field: 'senderId', message: 'senderId must be at most 20 characters' }]
    });
  }

  const recipientDisplay =
    recipients.length > 1 ? `${recipients[0]} +${recipients.length - 1} more` : recipients[0];

  return {
    amount,
    costPrice,
    network: 'SMS',
    recipient: recipientDisplay,
    planId: null,
    requestPayload: { recipients, message, senderId, units, segments },
    callProvider: (reference) => autosync.purchaseSms({ recipients, message, senderId, reference })
  };
}

async function resolveCableOrder(body, isReseller) {
  validateRequiredFields(body, ['iucNumber']);
  const iucNumber = String(body.iucNumber).trim();
  const cableType = body.cableType === 'change' ? 'change' : 'renew';

  if (cableType === 'change') {
    validateRequiredFields(body, ['planId']);
    const planId = validateUUID(body.planId, 'planId');
    const plan = await fetchActivePlan('cable_plans', { id: planId }, 'Cable plan not found or inactive');
    const variationCode = validateVariationCode(plan.plan_code, 'variationCode');
    const productId = validateProductId(
      plan.product_id,
      'productId (plan is missing its AutosyncNG product_id — set it in admin.html first)'
    );
    const amount = effectivePrice(plan, isReseller);

    return {
      amount,
      costPrice: Number(plan.cost_price),
      network: plan.provider,
      recipient: iucNumber,
      planId,
      requestPayload: { productId, variationCode, cableType },
      callProvider: (reference) =>
        autosync.purchaseCable({
          iucNumber,
          productId,
          amount,
          variationCode,
          type: 'change',
          isBoxOffice: !!body.isBoxOffice,
          reference
        })
    };
  }

  validateRequiredFields(body, ['network', 'amount']);
  const network = String(body.network).toUpperCase();
  const amount = validateAmount(body.amount, 'amount', { min: 100, max: 200000 });

  const productId = await fetchProviderProductId(
    'cable_plans',
    'provider',
    network,
    `${network} is not currently configured (no plan with a product_id) — set one up in admin.html first`
  );

  return {
    amount,
    costPrice: amount,
    network,
    recipient: iucNumber,
    planId: null,
    requestPayload: { productId, variationCode: 'none', cableType },
    callProvider: (reference) =>
      autosync.purchaseCable({
        iucNumber,
        productId,
        amount,
        variationCode: 'none',
        type: 'renew',
        isBoxOffice: !!body.isBoxOffice,
        reference
      })
  };
}

async function resolveElectricityOrder(body) {
  validateRequiredFields(body, ['disco', 'meterType', 'meterNumber', 'amount']);

  const disco = String(body.disco).toUpperCase();
  const meterType = body.meterType === 'postpaid' ? 'postpaid' : 'prepaid';
  const meterNumber = String(body.meterNumber).trim();

  const plan = await fetchActivePlan(
    'electricity_plans',
    { disco, meter_type: meterType },
    `Electricity payment is not currently available for ${disco} (${meterType})`
  );

  const amount = validateAmount(body.amount, 'amount', {
    min: Number(plan.min_amount),
    max: Number(plan.max_amount)
  });
  const costPrice = Math.round(amount * (1 - Number(plan.commission_rate) / 100) * 100) / 100;
  const productId = plan.provider_code;

  return {
    amount,
    costPrice,
    network: disco,
    recipient: meterNumber,
    planId: null,
    requestPayload: { productId, meterType },
    callProvider: (reference) =>
      autosync.purchaseElectricity({ meterNumber, productId, meterType, amount, reference })
  };
}

const TYPE_RESOLVERS = {
  data: resolveDataOrder,
  voice: resolveVoiceOrder,
  airtime: resolveAirtimeOrder,
  sms: resolveSmsOrder,
  cable: resolveCableOrder,
  electricity: resolveElectricityOrder
};

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

/**
 * A bundle where some parts were delivered and some rejected: refund
 * the rejected parts' share to the wallet (idempotent via a
 * deterministic reference) and shrink the transaction's amount/cost to
 * what was actually delivered. If the refund itself fails, the
 * transaction is flagged for manual reconciliation instead of throwing
 * (the customer already received part of the order).
 */
async function applyPartialRefund(txn, providerResult) {
  const { refundAmount, refundedCost, failedParts } = providerResult.partial;
  const names = failedParts.map((p) => p.name).join(', ');
  const info = { refundAmount, failedParts: failedParts.map((p) => p.name), refundFailed: false };

  if (!(refundAmount > 0)) return { txn, info };

  try {
    await wallet.creditWallet({
      userId: txn.user_id,
      amount: refundAmount,
      source: 'refund',
      description: `Partial refund: bundle part(s) not delivered (${names})`,
      reference: `PARTREFUND-${txn.id}`
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[orderService] Partial bundle refund FAILED:', txn.id, err.message);
    try {
      await transactions.flagForReconciliation({
        transactionId: txn.id,
        note: `Bundle partly delivered (${names} not delivered). Automatic refund of N${refundAmount} FAILED — credit the customer manually. (${err.message})`
      });
    } catch (_) { /* nothing more we can do here */ }
    return { txn, info: { ...info, refundFailed: true } };
  }

  const newAmount = round2(Number(txn.amount) - refundAmount);
  const newCost = txn.cost_price !== null && txn.cost_price !== undefined
    ? Math.max(round2(Number(txn.cost_price) - refundedCost), 0)
    : null;

  const { data, error } = await supabaseAdmin
    .from('transactions')
    .update({
      amount: newAmount,
      cost_price: newCost,
      response_payload: { ...(providerResult.raw || {}), partialRefund: { refundAmount, failedParts } }
    })
    .eq('id', txn.id)
    .select()
    .maybeSingle();

  if (error) {
    // eslint-disable-next-line no-console
    console.error('[orderService] Could not record partial refund on transaction:', txn.id, error.message);
  }
  return { txn: data || txn, info };
}

function formatTransaction(txn, providerResult) {
  return {
    id: txn.id,
    type: txn.type,
    status: txn.status,
    amount: Number(txn.amount),
    network: txn.network,
    recipient: txn.recipient,
    providerReference: txn.provider_reference || (providerResult && providerResult.reference) || null,
    token: (providerResult && providerResult.token) || null,
    units: (providerResult && providerResult.units) || null,
    createdAt: txn.created_at,
    updatedAt: txn.updated_at
  };
}

async function attachPendingProviderReference(transactionId, providerResult) {
  const { error } = await supabaseAdmin
    .from('transactions')
    .update({
      provider_reference: providerResult.reference,
      response_payload: providerResult.raw
    })
    .eq('id', transactionId)
    .eq('status', 'pending');

  if (error) {
    // eslint-disable-next-line no-console
    console.error('[orderService] Failed to record pending provider reference:', error.message);
  }
}

/**
 * "The request ref has already been taken" means a PREVIOUS call with this
 * exact request_ref already reached the provider — i.e. the order exists
 * there (usually delivered). It is NOT a rejection of this purchase.
 */
function isRefTaken(r) {
  return !!r && (r.status === 'error' || r.status === 'failed') &&
    /already\s+(been\s+)?(taken|used|exists)|duplicate\s+(request|reference)/i.test(String(r.message || ''));
}

/** Outcome unknown: timeout, network/5xx, or "ref already taken". Never refund on these. */
function isUncertain(r) {
  return !!r && r.status === 'error' && (r.isTimeout || r.isNetworkError || isRefTaken(r));
}

const DUPLICATE_WINDOW_MS = 60 * 1000;

/**
 * Most recent pending/successful order from this user for the same
 * type + plan + recipient + amount inside the duplicate window.
 */
async function findRecentDuplicate({ userId, type, planId, recipient, amount }) {
  if (!recipient) return null;
  const since = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString();
  let q = supabaseAdmin
    .from('transactions')
    .select('id')
    .eq('user_id', userId)
    .eq('type', type)
    .eq('recipient', recipient)
    .eq('amount', amount)
    .in('status', ['pending', 'success'])
    .gte('created_at', since)
    .limit(1);
  if (planId) q = q.eq('plan_id', planId);
  const { data, error } = await q;
  if (error) {
    // Never block a purchase because the guard itself failed.
    // eslint-disable-next-line no-console
    console.error('[orderService] duplicate check failed:', error.message);
    return null;
  }
  return data && data.length > 0 ? data[0] : null;
}

// -----------------------------------------------------------------------
// executeOrder — the single entry point every caller uses
// -----------------------------------------------------------------------

/**
 * Place and fulfill an order. Verifies the PIN, resolves pricing from
 * the database, debits the wallet, calls AutosyncNG, and resolves the
 * transaction to success/pending/failed — the exact same pipeline
 * regardless of whether the caller is the app (via HTTP) or the
 * WhatsApp bot (calling this directly, in-process).
 *
 * @param {Object} params
 * @param {string} params.userId
 * @param {string} params.type - one of TYPE_RESOLVERS' keys
 * @param {string} params.pin - plaintext transaction PIN
 * @param {string} [params.requestRef] - optional idempotency key
 * @param {Object} params.orderFields - the type-specific fields (planId, phone, amount, etc.)
 * @returns {Promise<{ transaction: Object, providerResult: Object|null, alreadyProcessed: boolean, pending: boolean }>}
 * @throws {ValidationError|AuthError|OrderFailedError}
 */
// `options` is a SEPARATE argument on purpose: the HTTP body is spread into the
// first one, so nothing a client sends can ever switch the PIN check off.
// skipPin is used only by lib/scheduledOrders.js (the PIN was verified when
// the customer scheduled the order).
/**
 * API customers get their own discount on top of the normal/reseller price,
 * but never below what the plan costs you (when the cost is known).
 */
function applyApiDiscount(amount, costPrice, discountPct) {
  const pct = Math.min(Math.max(Number(discountPct) || 0, 0), 50);
  if (!pct) return amount;
  let p = Math.round(Number(amount) * (1 - pct / 100) * 100) / 100;
  const cost = Number(costPrice);
  if (cost > 0 && p < cost) p = cost;
  return p;
}

async function executeOrder({ userId, type, pin, requestRef, ...orderFields }, options = {}) {
  if (!(options && options.skipPin === true)) {
    const validatedPin = validatePin(pin, 'pin');
    await verifyPin(userId, validatedPin);
  }

  const { data: userRow } = await supabaseAdmin.from('users').select('is_reseller').eq('id', userId).maybeSingle();
  let isReseller = !!(userRow && userRow.is_reseller);
  // API customers: the price mode chosen for them in Admin -> API Users ("reseller" = reseller_price of each plan)
  const apiPricing = options && options.apiPricing ? options.apiPricing : null;
  if (apiPricing && apiPricing.priceMode === 'reseller') isReseller = true;

  const resolveOrder = TYPE_RESOLVERS[type];
  if (!resolveOrder) {
    throw new ValidationError('Unsupported order type', {
      details: [{ field: 'type', message: `type must be one of: ${Object.keys(TYPE_RESOLVERS).join(', ')}` }]
    });
  }

  const order = await resolveOrder(orderFields, isReseller);
  if (apiPricing) order.amount = applyApiDiscount(order.amount, order.costPrice, apiPricing.discountPct);

  const idempotencyKey = requestRef
    ? validateRequestRef(requestRef, 'request_ref')
    : wallet.generateReference(type.toUpperCase());

  // Same request_ref again (a replayed/retried HTTP request, or a second
  // tap carrying the same ref): this order already exists. NEVER call the
  // provider a second time for it — the provider would answer "request ref
  // already taken", which used to be mistaken for a failure and refunded an
  // order that had actually been delivered.
  if (requestRef) {
    const existing = await transactions.findByIdempotencyKey(userId, idempotencyKey);
    if (existing) {
      const stillPending = existing.status === 'pending';
      return {
        transaction: formatTransaction(existing),
        providerResult: null,
        alreadyProcessed: !stillPending,
        pending: stillPending
      };
    }
  }

  // Duplicate guard: the same customer placing the exact same order
  // (same type, plan, recipient and amount) again within a minute is
  // almost always a double tap or a retry after a slow response — not a
  // second purchase. Block it BEFORE any money moves.
  const dup = await findRecentDuplicate({
    userId, type, planId: order.planId, recipient: order.recipient, amount: order.amount
  });
  if (dup) {
    throw new ValidationError(
      'You placed this exact order a moment ago. Please check your transaction history first, and wait one minute if you really want to buy the same thing again.',
      { details: [{ field: 'order', message: 'Duplicate order within 60 seconds' }] }
    );
  }

  let txn = await transactions.createPendingTransaction({
    userId,
    type,
    planId: order.planId,
    network: order.network,
    recipient: order.recipient,
    amount: order.amount,
    costPrice: order.costPrice,
    idempotencyKey,
    requestPayload: order.requestPayload
  });

  if (txn.status !== 'pending') {
    return { transaction: formatTransaction(txn), providerResult: null, alreadyProcessed: true, pending: false };
  }

  // MTN voice in manual mode never goes to the provider.
  if (type === 'voice' && String(order.network).toUpperCase() === 'MTN') {
    const manual = require('./manualVoice');
    if ((txn.request_payload && txn.request_payload.manual) || await manual.manualMode()) {
      const held = await manual.hold(txn.id, 'manual mode', true);
      if (held && held.status === 'pending') {
        const result = { status: 'pending', message: 'Your order is being processed.', raw: null };
        return { transaction: formatTransaction(held, result), providerResult: result, alreadyProcessed: false, pending: true };
      }
    }
  }

  const providerResult = await order.callProvider(idempotencyKey);

  // ABS Vendor answers "accepted" the moment it takes the order, long before it
  // is really delivered (its dashboard still says Processing, and it may cancel
  // hours later). So an ABS order stays PENDING here and is settled by ABS's
  // webhook (settled -> success, failed/reversed -> failed + refund).
  // Set env ABS_AUTO_SUCCESS=true to go back to "success as soon as accepted".
  const waitsForWebhook = providerResult.status === 'successful' &&
    order.requestPayload && order.requestPayload.apiProvider === 'absvendor' &&
    process.env.ABS_AUTO_SUCCESS !== 'true';
  if (waitsForWebhook) {
    await attachPendingProviderReference(txn.id, { ...providerResult, reference: idempotencyKey });
    return { transaction: formatTransaction(txn, providerResult), providerResult, alreadyProcessed: false, pending: true };
  }

  if (providerResult.status === 'successful') {
    txn = await transactions.markSuccessful({
      transactionId: txn.id,
      providerReference: providerResult.reference,
      responsePayload: providerResult.raw
    });

    let partial = null;
    if (providerResult.partial) {
      const applied = await applyPartialRefund(txn, providerResult);
      txn = applied.txn;
      partial = applied.info;
    }

    return {
      transaction: { ...formatTransaction(txn, providerResult), partial },
      providerResult,
      alreadyProcessed: false,
      pending: false,
      partial
    };
  }

  // Some MTN voice replies need manual handling even while the provider says pending.
  const reply = `${providerResult.message || ''} ${JSON.stringify(providerResult.raw || '')}`;
  if (/currently unable to process your request/i.test(reply)) {
    await attachPendingProviderReference(txn.id, providerResult);
    if (await require('./manualVoice').hold(txn.id, reply)) {
      return { transaction: formatTransaction(txn, providerResult), providerResult, alreadyProcessed: false, pending: true };
    }
  }

  if (providerResult.status === 'pending') {
    await attachPendingProviderReference(txn.id, providerResult);
    return { transaction: formatTransaction(txn, providerResult), providerResult, alreadyProcessed: false, pending: true };
  }

  // A timeout/network error means we genuinely don't know what
  // happened on the provider's side — AutosyncNG never responded at
  // all, so there's no definitive rejection to act on (unlike e.g.
  // "Invalid product code", which IS a real response and correctly
  // still falls through to markFailed below). Treating this the same
  // as a definitive failure was refunding customers whose orders had
  // actually gone through — the money was taken correctly, the data
  // was delivered, and then it was ALSO refunded, a pure loss.
  //
  // Instead: leave it 'pending', and record our own idempotencyKey as
  // provider_reference (it's the only identifier we have — we never
  // got AutosyncNG's own reference back) so it can be looked up
  // later, either by api/cron/reconcile-failed-transactions.js or an
  // admin using the "Check real status with AutosyncNG" tool.
  if (isUncertain(providerResult) || isRefTaken(providerResult)) {
    await attachPendingProviderReference(txn.id, { ...providerResult, reference: idempotencyKey });
    return { transaction: formatTransaction(txn, providerResult), providerResult, alreadyProcessed: false, pending: true };
  }

  txn = await transactions.markFailed({
    transactionId: txn.id,
    reason: providerResult.message,
    responsePayload: providerResult.raw
  });

  if (txn.status === 'pending') { // held for manual processing
    return { transaction: formatTransaction(txn, providerResult), providerResult, alreadyProcessed: false, pending: true };
  }

  // NEVER echo providerResult.message to the customer — it can contain
  // internal provider names/details (e.g. "SuperCheapData request
  // timed out", "AutosyncNG: Invalid product code") that shouldn't be
  // customer-facing. The real reason is still preserved server-side,
  // in transactions.reason above and in the logs, for admin/debugging.
  throw new OrderFailedError('We could not complete this purchase right now. The amount has been refunded to your wallet.', {
    details: [{ field: 'transaction', message: `Transaction ${txn.id} failed and the amount has been refunded to your wallet` }]
  });
}

module.exports = {
  OrderFailedError,
  TYPE_RESOLVERS,
  fetchActivePlan,
  fetchProviderProductId,
  formatTransaction,
  applyPartialRefund,
  buildDataCall,
  buildVoiceCall,
  applyApiDiscount,
  executeOrder
};
