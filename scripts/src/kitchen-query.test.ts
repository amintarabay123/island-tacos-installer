import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

const route = readFileSync(resolve(process.cwd(), "../artifacts/api-server/src/routes/orders.ts"), "utf8");
const kitchen = readFileSync(resolve(process.cwd(), "../artifacts/island-tacos/src/pages/kitchen.tsx"), "utf8");
const start = route.indexOf('if (queryParsed.data.kitchenOnly === "true")');
const block = route.slice(start, route.indexOf("// activeOnly=true", start));
const now = Date.parse("2026-10-17T18:00:00Z");
type Order = { kdsCleared: boolean; status: string; createdAt: Date; paymentStatus?: string; alreadyMade?: boolean[] };
function matches(order: Order, flag?: string) {
  const conditions: ((o: Order) => boolean)[] = [];
  runInNewContext(block, {
    queryParsed: { data: { kitchenOnly: flag } }, conditions,
    ordersTable: { kdsCleared: "kdsCleared", status: "status", createdAt: "createdAt" },
    Date: class extends Date { static now() { return now; } },
    eq: (key: keyof Order, value: unknown) => (o: Order) => o[key] === value,
    ne: (key: keyof Order, value: unknown) => (o: Order) => o[key] !== value,
    gt: (key: keyof Order, value: Date) => (o: Order) => Number(o[key]) > Number(value),
  });
  return conditions.every(fn => fn(order));
}
const base: Order = { status: "confirmed", kdsCleared: false, createdAt: new Date(now - 1000) };
describe("Kitchen server query preserves existing display eligibility", () => {
  it("uses opt-in filtering; other order consumers are unaffected", () => {
    expect(start).toBeGreaterThan(0);
    expect(matches({ ...base, status: "cancelled" })).toBe(true);
    expect(matches({ ...base, kdsCleared: true }, "false")).toBe(true);
    expect(kitchen).toContain('fetch("/api/orders?kitchenOnly=true"');
    expect(kitchen).toContain('"/api/orders?kdsCleared=true&limit=50"');
  });
  it("retains completed paid/unpaid tickets and mixed made/add-on lines", () => {
    for (const status of ["confirmed", "preparing", "ready", "completed"]) {
      for (const paymentStatus of ["paid", "pending"]) {
        expect(matches({ ...base, status, paymentStatus, alreadyMade: [true, false] }, "true")).toBe(true);
      }
    }
  });
  it("excludes cleared, pending, cancelled and old tickets, with the same strict time boundary", () => {
    expect(matches({ ...base, kdsCleared: true }, "true")).toBe(false);
    for (const status of ["pending", "cancelled"]) expect(matches({ ...base, status }, "true")).toBe(false);
    for (const age of [86400000, 86400001]) {
      expect(matches({ ...base, createdAt: new Date(now - age) }, "true")).toBe(false);
    }
    expect(matches({ ...base, createdAt: new Date(now - 86399999) }, "true")).toBe(true);
    expect(matches({ ...base, createdAt: new Date(now + 1000) }, "true")).toBe(true);
  });
  it("filters before loading order items and adds no count limit or payment-status rule", () => {
    expect(start).toBeLessThan(route.indexOf("const orders = await query"));
    expect(block).not.toContain(".limit(");
    expect(block).not.toContain("paymentStatus");
    expect(block).not.toContain("alreadyMade");
  });
});
