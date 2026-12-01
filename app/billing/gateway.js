const {
  PROVIDER_ID: SEGPAY_PROVIDER_ID,
  segpayBillingAdapter
} = require("./providers/segpay");
const { normalizeCompanyBundle } = require("../company/pricing");

const BILLING_STATUSES = Object.freeze([
  "none",
  "incomplete",
  "trialing",
  "active",
  "past_due",
  "paused",
  "canceled",
  "unpaid"
]);

const PAID_PLAN_TIERS = Object.freeze(["premium", "ultra", "max"]);
const DEFAULT_ACTIVE_PAID_PLAN_TIERS = Object.freeze(["premium", "ultra"]);

function truthy(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function isPaidPlanLaunchEnabled(planTier, env = process.env) {
  const plan = String(planTier || "").trim().toLowerCase();
  if (DEFAULT_ACTIVE_PAID_PLAN_TIERS.includes(plan)) return true;
  if (plan === "max") return truthy(env.UNBOUND_MAX_LAUNCH_ENABLED);
  return false;
}

function getActivePaidPlanTiers(env = process.env) {
  return PAID_PLAN_TIERS.filter((plan) => isPaidPlanLaunchEnabled(plan, env));
}
const adapters = new Map();

function normalizeBillingProvider(value) {
  const provider = String(value || "").trim().toLowerCase();
  if (!provider) return "";
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(provider) ? provider : "";
}

function normalizeSubscriptionStatus(value) {
  const status = String(value || "").trim().toLowerCase();
  return BILLING_STATUSES.includes(status) ? status : "none";
}

function subscriptionStatusAllowsAccess(status) {
  return ["active", "trialing"].includes(normalizeSubscriptionStatus(status));
}

function normalizePaidPlanTier(value, env = process.env) {
  const raw = String(value || "").trim().toLowerCase();
  const normalized = raw === "top" ? "ultra" : raw;
  return PAID_PLAN_TIERS.includes(normalized) && isPaidPlanLaunchEnabled(normalized, env)
    ? normalized
    : null;
}

function registerBillingAdapter(name, adapter) {
  const provider = normalizeBillingProvider(name);
  if (!provider) throw new Error("Billing adapter name is invalid.");
  if (!adapter || typeof adapter !== "object") {
    throw new Error("Billing adapter must be an object.");
  }
  adapters.set(provider, adapter);
}

function getBillingAdapter(name) {
  const provider = normalizeBillingProvider(name);
  return provider ? adapters.get(provider) || null : null;
}

registerBillingAdapter(SEGPAY_PROVIDER_ID, segpayBillingAdapter);

function getBillingGatewayStatus(env = process.env) {
  const provider = normalizeBillingProvider(env.BILLING_PROVIDER);
  if (!provider) {
    return {
      configured: false,
      provider: null,
      adapterInstalled: false,
      checkout: false,
      customerPortal: false,
      webhooks: false,
      paidPlans: getActivePaidPlanTiers(env),
      futurePlans: PAID_PLAN_TIERS.filter((plan) => !isPaidPlanLaunchEnabled(plan, env)),
      state: "provider-not-selected"
    };
  }

  const adapter = getBillingAdapter(provider);
  if (!adapter) {
    return {
      configured: false,
      provider,
      adapterInstalled: false,
      checkout: false,
      customerPortal: false,
      webhooks: false,
      paidPlans: getActivePaidPlanTiers(env),
      futurePlans: PAID_PLAN_TIERS.filter((plan) => !isPaidPlanLaunchEnabled(plan, env)),
      state: "adapter-not-installed"
    };
  }

  const capabilities = adapter.capabilities || {};
  const configured =
    typeof adapter.isConfigured === "function"
      ? Boolean(adapter.isConfigured(env))
      : true;

  return {
    configured,
    provider,
    adapterInstalled: true,
    checkout: configured && Boolean(capabilities.checkout) && typeof adapter.startCheckout === "function",
    customerPortal:
      configured &&
      Boolean(capabilities.customerPortal) &&
      typeof adapter.startCustomerPortal === "function",
    webhooks:
      configured &&
      Boolean(capabilities.webhooks) &&
      typeof adapter.verifyWebhook === "function" &&
      typeof adapter.parseWebhook === "function",
    paidPlans: getActivePaidPlanTiers(env),
      futurePlans: PAID_PLAN_TIERS.filter((plan) => !isPaidPlanLaunchEnabled(plan, env)),
    state: configured ? "ready" : "adapter-not-configured"
  };
}

function billingGatewayError(code, publicMessage, statusCode = 503) {
  const error = new Error(publicMessage);
  error.code = code;
  error.publicMessage = publicMessage;
  error.statusCode = statusCode;
  return error;
}

function cleanOpaqueIdentifier(value, maxLength = 300) {
  const text = String(value || "").trim();
  if (!text || text.length > maxLength) return null;
  return text;
}

function cleanEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }
  return email;
}

function cleanHttpsUrl(value) {
  if (!value) return null;
  try {
    const parsed = new URL(String(value).trim());
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch (_) {
    return null;
  }
}

function cleanFutureTimestamp(value) {
  if (!value) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.getTime() <= Date.now()) return null;
  return parsed.toISOString();
}

function cleanTimestamp(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

async function startBillingCheckoutSession({
  subject,
  email,
  planTier = "ultra",
  successUrl = null,
  cancelUrl = null,
  requestId = null,
  env = process.env
} = {}) {
  const gateway = getBillingGatewayStatus(env);
  if (!gateway.provider || !gateway.configured || !gateway.checkout) {
    throw billingGatewayError(
      "BILLING_CHECKOUT_UNAVAILABLE",
      "Subscription checkout is not configured.",
      503
    );
  }

  const normalizedSubject = cleanOpaqueIdentifier(subject, 200);
  const normalizedEmail = cleanEmail(email);
  const normalizedPlan = normalizePaidPlanTier(planTier, env);
  if (!normalizedSubject || !normalizedEmail || !normalizedPlan) {
    throw billingGatewayError(
      "BILLING_CHECKOUT_INPUT_INVALID",
      "Choose a currently available paid subscription plan.",
      400
    );
  }

  const adapter = getBillingAdapter(gateway.provider);
  const result = await adapter.startCheckout({
    subject: normalizedSubject,
    email: normalizedEmail,
    planTier: normalizedPlan,
    successUrl: cleanHttpsUrl(successUrl),
    cancelUrl: cleanHttpsUrl(cancelUrl),
    requestId: cleanOpaqueIdentifier(requestId, 128),
    env
  });

  const checkoutUrl = cleanHttpsUrl(result?.checkoutUrl || result?.url);
  if (!checkoutUrl) {
    throw billingGatewayError(
      "BILLING_PROVIDER_RESPONSE_INVALID",
      "The billing provider returned an invalid secure checkout URL.",
      502
    );
  }

  return {
    provider: gateway.provider,
    planTier: normalizedPlan,
    checkoutUrl,
    expiresAt: cleanFutureTimestamp(result?.expiresAt)
  };
}

async function startCompanyBillingCheckoutSession({ subject, email, bundleId, successUrl = null, cancelUrl = null, requestId = null, env = process.env } = {}) {
  const gateway = getBillingGatewayStatus(env);
  const normalizedSubject = cleanOpaqueIdentifier(subject, 200);
  const normalizedEmail = cleanEmail(email);
  const bundle = normalizeCompanyBundle(bundleId);
  const adapter = gateway.provider ? getBillingAdapter(gateway.provider) : null;
  if (!gateway.provider || !gateway.configured || !adapter || typeof adapter.startCompanyCheckout !== "function") {
    throw billingGatewayError("BILLING_COMPANY_CHECKOUT_UNAVAILABLE", "Company subscriptions are not configured yet.", 503);
  }
  if (!normalizedSubject || !normalizedEmail || !bundle || bundle.seats < 5) {
    throw billingGatewayError("BILLING_CHECKOUT_INPUT_INVALID", "Choose a listed company seat bundle.", 400);
  }
  let result;
  try {
    result = await adapter.startCompanyCheckout({ subject: normalizedSubject, email: normalizedEmail, bundleId: bundle.id, successUrl: cleanHttpsUrl(successUrl), cancelUrl: cleanHttpsUrl(cancelUrl), requestId: cleanOpaqueIdentifier(requestId, 128), env });
  } catch (error) {
    if (String(error?.code || "").startsWith("BILLING_")) throw error;
    throw billingGatewayError("BILLING_COMPANY_CHECKOUT_UNAVAILABLE", "Company checkout is not configured for this seat bundle.", 503);
  }
  const checkoutUrl = cleanHttpsUrl(result?.checkoutUrl || result?.url);
  if (!checkoutUrl) throw billingGatewayError("BILLING_PROVIDER_RESPONSE_INVALID", "The billing provider returned an invalid secure checkout URL.", 502);
  return { provider: gateway.provider, bundleId: bundle.id, checkoutUrl, expiresAt: cleanFutureTimestamp(result?.expiresAt) };
}

async function startBillingCustomerPortalSession({
  subject,
  email,
  providerCustomerId,
  returnUrl = null,
  requestId = null,
  env = process.env
} = {}) {
  const gateway = getBillingGatewayStatus(env);
  if (!gateway.provider || !gateway.configured || !gateway.customerPortal) {
    throw billingGatewayError(
      "BILLING_PORTAL_UNAVAILABLE",
      "Subscription management is not configured.",
      503
    );
  }

  const normalizedSubject = cleanOpaqueIdentifier(subject, 200);
  const normalizedEmail = cleanEmail(email);
  const normalizedCustomerId = cleanOpaqueIdentifier(providerCustomerId, 300);
  if (!normalizedSubject || !normalizedEmail || !normalizedCustomerId) {
    throw billingGatewayError(
      "BILLING_PORTAL_INPUT_INVALID",
      "Subscription management request is invalid.",
      400
    );
  }

  const adapter = getBillingAdapter(gateway.provider);
  const result = await adapter.startCustomerPortal({
    subject: normalizedSubject,
    email: normalizedEmail,
    providerCustomerId: normalizedCustomerId,
    returnUrl: cleanHttpsUrl(returnUrl),
    requestId: cleanOpaqueIdentifier(requestId, 128),
    env
  });

  const portalUrl = cleanHttpsUrl(result?.portalUrl || result?.url);
  if (!portalUrl) {
    throw billingGatewayError(
      "BILLING_PROVIDER_RESPONSE_INVALID",
      "The billing provider returned an invalid secure account-management URL.",
      502
    );
  }

  return {
    provider: gateway.provider,
    portalUrl,
    expiresAt: cleanFutureTimestamp(result?.expiresAt)
  };
}

async function processBillingWebhook({
  rawBody,
  query = null,
  headers = {},
  requestId = null,
  env = process.env
} = {}) {
  const gateway = getBillingGatewayStatus(env);
  if (!gateway.provider || !gateway.configured || !gateway.webhooks) {
    throw billingGatewayError(
      "BILLING_WEBHOOK_UNAVAILABLE",
      "Billing webhooks are not configured.",
      503
    );
  }
  const hasRawBody = Buffer.isBuffer(rawBody) && rawBody.length > 0;
  const hasQuery = Boolean(
    query && typeof query === "object" && Object.keys(query).length > 0
  );
  if (!hasRawBody && !hasQuery) {
    throw billingGatewayError(
      "BILLING_WEBHOOK_BODY_INVALID",
      "Billing webhook body is invalid.",
      400
    );
  }

  const adapter = getBillingAdapter(gateway.provider);
  const signatureValid = await adapter.verifyWebhook({
    rawBody,
    query,
    headers,
    requestId: cleanOpaqueIdentifier(requestId, 128),
    env
  });
  if (!signatureValid) {
    throw billingGatewayError(
      "BILLING_WEBHOOK_SIGNATURE_INVALID",
      "Billing webhook signature is invalid.",
      401
    );
  }

  const parsed = await adapter.parseWebhook({
    rawBody,
    query,
    headers,
    requestId: cleanOpaqueIdentifier(requestId, 128),
    env
  });
  const providerEventId = cleanOpaqueIdentifier(parsed?.eventId || parsed?.providerEventId, 300);
  const subject = cleanOpaqueIdentifier(parsed?.subject, 200);
  const providerCustomerId = cleanOpaqueIdentifier(parsed?.customerId || parsed?.providerCustomerId, 300);
  const providerSubscriptionId = cleanOpaqueIdentifier(
    parsed?.subscriptionId || parsed?.providerSubscriptionId,
    300
  );
  const status = normalizeSubscriptionStatus(parsed?.status);
  const planTier = parsed?.planTier ? normalizePaidPlanTier(parsed.planTier, env) : null;
  const companyBundle = parsed?.companyBundleId ? normalizeCompanyBundle(parsed.companyBundleId) : null;
  const occurredAt = cleanTimestamp(parsed?.occurredAt || parsed?.createdAt);
  const currentPeriodStart = cleanTimestamp(parsed?.currentPeriodStart);
  const currentPeriodEnd = cleanTimestamp(parsed?.currentPeriodEnd);
  const eventType = cleanOpaqueIdentifier(parsed?.eventType || "subscription.updated", 200);

  if (
    !providerEventId ||
    !subject ||
    !eventType ||
    status === "none" ||
    (parsed?.planTier && !planTier) ||
    (parsed?.companyBundleId && !companyBundle) ||
    (planTier && companyBundle) ||
    !occurredAt
  ) {
    throw billingGatewayError(
      "BILLING_WEBHOOK_PAYLOAD_INVALID",
      "Billing webhook payload is invalid.",
      400
    );
  }

  return {
    provider: gateway.provider,
    providerEventId,
    eventType,
    subject,
    providerCustomerId,
    providerSubscriptionId,
    status,
    planTier,
    companyBundleId: companyBundle?.id || null,
    currentPeriodStart,
    currentPeriodEnd,
    cancelAtPeriodEnd: Boolean(parsed?.cancelAtPeriodEnd),
    occurredAt
  };
}

module.exports = {
  BILLING_STATUSES,
  PAID_PLAN_TIERS,
  DEFAULT_ACTIVE_PAID_PLAN_TIERS,
  truthy,
  isPaidPlanLaunchEnabled,
  getActivePaidPlanTiers,
  normalizeBillingProvider,
  normalizeSubscriptionStatus,
  subscriptionStatusAllowsAccess,
  normalizePaidPlanTier,
  registerBillingAdapter,
  getBillingAdapter,
  getBillingGatewayStatus,
  startBillingCheckoutSession,
  startCompanyBillingCheckoutSession,
  startBillingCustomerPortalSession,
  processBillingWebhook
};
