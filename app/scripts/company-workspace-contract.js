"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { COMPANY_SEAT_BUNDLES, getCompanyBundle, listCompanyBundles, normalizeCompanyBundle } = require("../company/pricing");
const { getSegpayConfig } = require("../billing/providers/segpay");
const { integrateCompanyWorkspaceServerSource } = require("../company/server-integration");
const { getCompanyPricing } = require("../company/routes");

function main() {
  assert.deepStrictEqual(COMPANY_SEAT_BUNDLES, [1, 5, 10, 25, 50, 100, 250, 500]);
  assert.deepStrictEqual(listCompanyBundles().map(({ totalCents }) => totalCents), [2999, 14995, 29990, 74975, 149950, 284905, 712263, 1349550]);
  assert.strictEqual(getCompanyBundle(100).discountPercent, 5);
  assert.strictEqual(getCompanyBundle(250).discountPercent, 5);
  assert.strictEqual(getCompanyBundle(500).discountPercent, 10);
  assert.strictEqual(normalizeCompanyBundle(" COMPANY_25 ").seats, 25);
  assert.strictEqual(normalizeCompanyBundle(4), null);

  const env = { BILLING_PROVIDER: "segpay", SEGPAY_SIGNING_KEY: "example" };
  for (const [seats, dollars] of [[5, "149.95"], [10, "299.90"], [25, "749.75"], [50, "1499.50"], [100, "2849.05"], [250, "7122.63"], [500, "13495.50"]]) {
    env[`SEGPAY_COMPANY_${seats}_PAY_PAGE_REF`] = `company-${seats}`;
    const config = getSegpayConfig(env);
    assert.strictEqual(config.companyBundles[`company_${seats}`].amount, dollars);
    assert.strictEqual(config.companyBundles[`company_${seats}`].payPageRef, `company-${seats}`);
  }

  const readyEnv = {
    BILLING_PROVIDER: "segpay",
    SEGPAY_SIGNING_KEY: "example",
    SEGPAY_POSTBACK_USERNAME: "merchant",
    SEGPAY_POSTBACK_PASSWORD: "example-password",
    SEGPAY_MERCHANT_APPROVAL_VERIFIED: "true",
    SEGPAY_SIGNED_CHECKOUT_FIELDS_VERIFIED: "true",
    SEGPAY_POSTBACK_AUTH_VERIFIED: "true",
    SEGPAY_PREMIUM_PAY_PAGE_REF: "premium-ref",
    SEGPAY_ULTRA_PAY_PAGE_REF: "ultra-ref"
  };
  for (const seats of [5, 10, 25, 50, 100, 250, 500]) readyEnv[`SEGPAY_COMPANY_${seats}_PAY_PAGE_REF`] = `company-${seats}`;
  const fullyReadyPricing = getCompanyPricing({ env: readyEnv });
  assert.strictEqual(fullyReadyPricing.companyCheckoutAvailable, true);
  assert(fullyReadyPricing.bundles.every((bundle) => bundle.checkoutAvailable));
  delete readyEnv.SEGPAY_COMPANY_100_PAY_PAGE_REF;
  const partialPricing = getCompanyPricing({ env: readyEnv });
  assert.strictEqual(partialPricing.companyCheckoutAvailable, true);
  assert.strictEqual(partialPricing.bundles.find((bundle) => bundle.seats === 100).checkoutAvailable, false);
  assert(partialPricing.bundles.filter((bundle) => bundle.seats !== 100).every((bundle) => bundle.checkoutAvailable));
  delete readyEnv.SEGPAY_PREMIUM_PAY_PAGE_REF;
  const unavailablePricing = getCompanyPricing({ env: readyEnv });
  assert.strictEqual(unavailablePricing.companyCheckoutAvailable, false);
  assert(unavailablePricing.bundles.every((bundle) => !bundle.checkoutAvailable));

  const marker = 'const { createPlatformRouter } = require("./platform/routes");';
  const source = `${marker}\nconst app = {};`;
  const integrated = integrateCompanyWorkspaceServerSource(source);
  assert(integrated.includes('require("./company/routes")'));
  assert.strictEqual(integrateCompanyWorkspaceServerSource(integrated), integrated);

  const root = path.resolve(__dirname, "..");
  const page = fs.readFileSync(path.join(root, "company.html"), "utf8");
  assert(page.includes("Start a company subscription"));
  assert(page.includes("Invitations"));
  assert(page.includes("Shared conversations"));
  assert(page.includes("checkoutAvailability"));
  assert(page.includes("Checkout unavailable"));
  console.log("Company bundle pricing, seven Segpay products, and workspace integration contract passed.");
}

main();
