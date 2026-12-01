"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { COMPANY_SEAT_BUNDLES, getCompanyBundle, listCompanyBundles, normalizeCompanyBundle } = require("../company/pricing");
const { getSegpayConfig } = require("../billing/providers/segpay");
const { integrateCompanyWorkspaceServerSource } = require("../company/server-integration");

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
  console.log("Company bundle pricing, seven Segpay products, and workspace integration contract passed.");
}

main();
