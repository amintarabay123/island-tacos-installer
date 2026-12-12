import { test } from "node:test";
import assert from "node:assert/strict";
import { bviDay, isCurrentBviDay, shopReportingReceiverEnabled, shopReportingSenderConfig, shopReportSchema } from "../src/lib/shop-reporting-policy.ts";
import { getShiftPaymentTotals } from "../src/lib/shift-payment-totals.ts";

const online = { source: "online", paymentStatus: "paid", paymentMethod: "card", confirmationCode: "TEST", total: "15.00" };
const shop = { source: "pos", paymentStatus: "paid", paymentMethod: "split", confirmationCode: "SHOP", total: "20.50" };

test("BVI midnight is 04:00 UTC, independent of the server timezone", () => {
  assert.equal(bviDay(new Date("2026-08-20T03:59:59.999Z")).day, "2026-08-19");
  const midnight = new Date("2026-08-20T04:00:00Z");
  assert.equal(bviDay(midnight).day, "2026-08-20");
  assert.equal(isCurrentBviDay("2026-08-19", midnight), false);
});

test("walk-in split and website collection each count once, using local evidence", () => {
  const { byMethod, totalSales } = getShiftPaymentTotals([shop, online], new Set(["TEST"]));
  assert.equal(totalSales, 35.5);
  assert.equal(byMethod.split, 20.5);
  assert.equal(byMethod.online, 15);
  assert.equal(byMethod.card, 0);
});

test("snapshot accepts a bounded projection but rejects accidental private fields", () => {
  const { byMethod } = getShiftPaymentTotals([shop, online], new Set(["TEST"]));
  const active = { ticket: 1, source: "pos", status: "confirmed", openedAt: "2026-08-20T04:10:00Z", total: 20.5 };
  const snapshot = { businessDay: "2026-08-20", revision: "1", grossSales: 35.5, netSales: 34.5, refunds: 1,
    paidOrders: 2, orderCount: 2, byMethod, activeOrders: [active], moreActiveOrders: false, shift: null };
  assert.equal(shopReportSchema.safeParse(snapshot).success, true);
  assert.equal(shopReportSchema.safeParse({ ...snapshot, activeOrders: [{ ...active, customerPhone: "TEST" }] }).success, false);
  assert.equal(shopReportSchema.safeParse({ ...snapshot, activeOrders: Array(51).fill(active) }).success, false);
  assert.equal(shopReportSchema.safeParse({ ...snapshot, revision: "0" }).success, false);
});

test("receiver requires explicit opt-in and a valid key, even with a shared sync target", () => {
  const env = { SHOP_REPORTING_KEY: "X".repeat(43), SYNC_TARGET_URL: "https://example.invalid" };
  assert.equal(shopReportingReceiverEnabled(env), false);
  assert.equal(shopReportingReceiverEnabled({ ...env, SHOP_REPORTING_RECEIVER: "0" }), false);
  assert.equal(shopReportingReceiverEnabled({ ...env, SHOP_REPORTING_RECEIVER: "1", SHOP_REPORTING_KEY: undefined }), false);
  assert.equal(shopReportingReceiverEnabled({ ...env, SHOP_REPORTING_RECEIVER: "1", SHOP_REPORTING_KEY: "short" }), false);
  assert.equal(shopReportingReceiverEnabled({ ...env, SHOP_REPORTING_RECEIVER: "1" }), true);
  assert.equal(shopReportingReceiverEnabled({ ...env, SHOP_REPORTING_RECEIVER: "1", SYNC_TARGET_URL: undefined }), true);
});

test("a shared key and sync URL cannot start the reporting sender without opt-in", () => {
  const common = { SHOP_REPORTING_KEY: "X".repeat(43), SYNC_TARGET_URL: "https://example.invalid" };
  assert.equal(shopReportingSenderConfig(common), undefined);
  assert.equal(shopReportingSenderConfig({ ...common, SHOP_REPORTING_SENDER: "0" }), undefined);
  assert.equal(shopReportingSenderConfig({ ...common, SHOP_REPORTING_RECEIVER: "1" }), undefined);
  assert.equal(shopReportingSenderConfig({ ...common, SHOP_REPORTING_SENDER: "1", SHOP_REPORTING_KEY: undefined }), undefined);
  assert.equal(shopReportingSenderConfig({ ...common, SHOP_REPORTING_SENDER: "1", SYNC_TARGET_URL: "http://example.invalid" }), undefined);
  assert.equal(shopReportingSenderConfig({ ...common, SHOP_REPORTING_SENDER: "1" })?.endpoint.href,
    "https://example.invalid/api/shop-reporting/snapshot");
});

test("setting both role flags disables sending and receiving", () => {
  const env = { SHOP_REPORTING_KEY: "X".repeat(43), SYNC_TARGET_URL: "https://example.invalid",
    SHOP_REPORTING_SENDER: "1", SHOP_REPORTING_RECEIVER: "1" };
  assert.equal(shopReportingSenderConfig(env), undefined);
  assert.equal(shopReportingReceiverEnabled(env), false);
});
