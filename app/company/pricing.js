"use strict";

const BASE_INDIVIDUAL_MONTHLY_CENTS = 2999;
const COMPANY_SEAT_BUNDLES = Object.freeze([1, 5, 10, 25, 50, 100, 250, 500]);

function getCompanyBundle(size) {
  const seats = Number(size);
  if (!COMPANY_SEAT_BUNDLES.includes(seats)) return null;
  const discountPercent = seats === 500 ? 10 : seats === 100 || seats === 250 ? 5 : 0;
  const totalCents = Math.round(
    BASE_INDIVIDUAL_MONTHLY_CENTS * seats * (100 - discountPercent) / 100
  );
  return Object.freeze({
    id: `company_${seats}`,
    seats,
    discountPercent,
    totalCents,
    perSeatCents: Math.round(totalCents / seats),
    currency: "USD",
    interval: "month"
  });
}

function listCompanyBundles() {
  return COMPANY_SEAT_BUNDLES.map(getCompanyBundle);
}

function normalizeCompanyBundle(value) {
  const raw = String(value || "").trim().toLowerCase();
  const size = raw.startsWith("company_") ? raw.slice("company_".length) : raw;
  return getCompanyBundle(size);
}

module.exports = {
  BASE_INDIVIDUAL_MONTHLY_CENTS,
  COMPANY_SEAT_BUNDLES,
  getCompanyBundle,
  listCompanyBundles,
  normalizeCompanyBundle
};
