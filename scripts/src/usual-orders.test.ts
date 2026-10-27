import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";

const root = resolve(process.cwd(), "..");
const source = readFileSync(resolve(root, "artifacts/api-server/src/lib/usual-orders.ts"), "utf8");
const js = stripTypeScriptTypes(source).replace(/^import .*;\n/gm, "").replace(/export /g, "");
const { learnUsuals, resolveUsual } = runInNewContext(`${js}\n({learnUsuals,resolveUsual})`, { createHash });
const now = Date.parse("2026-10-27T12:00:00Z");
const selection = { modifierId: "m1", optionId: "no-onion", name: "No onions", price: 0 };
const line = (orderId: number, overrides = {}) => ({
  orderId, createdAt: new Date(now), menuItemId: 1, menuItemName: "Chicken burrito",
  quantity: 1, notes: "No sour cream", modifierSelections: [selection], ...overrides,
});
const item = {
  id: 1, name: "Chicken burrito", price: "14.00", available: true, hiddenOnline: false,
  openPrice: false, loyverseModifierIds: ["m1"],
};
const group = {
  loyverseId: "m1", name: "Ingredients", options: [{ id: "no-onion", name: "No onions", price: 1 }],
  unavailableOptionIds: [], required: false, minSelections: 0, maxSelections: null,
};
const learned = () => learnUsuals([line(1), line(2)], now)[0];

describe("Automatic usual order learning", () => {
  it("requires two DISTINCT orders, not duplicate lines or high quantities", () => {
    expect(learnUsuals([line(1)], now)).toEqual([]);
    expect(learnUsuals([line(1), line(1)], now)).toEqual([]);
    expect(learnUsuals([line(1, { quantity: 5 })], now)).toEqual([]);
    expect(learned().orderCount).toBe(2);
  });
  it("preserves exclusions, notes, quantity and repeated modifier counts", () => {
    const lines = [line(1), line(2), line(3, { notes: "Extra sour cream" }),
      line(4, { modifierSelections: [] }), line(5, { quantity: 2 }),
      line(6, { modifierSelections: [selection, selection] })];
    const results = learnUsuals(lines, now);
    expect(results).toHaveLength(1);
    expect(results[0].notes).toBe("No sour cream");
    expect(results[0].modifierSelections).toEqual([selection]);
    expect(results[0].orderCount).toBe(2);
  });
  it("ignores selection ordering and historical prices", () => {
    const extra = { modifierId: "m1", optionId: "extra", name: "Extra cheese", price: 2 };
    const results = learnUsuals([
      line(1, { modifierSelections: [selection, extra] }),
      line(2, { modifierSelections: [{ ...extra, price: 3 }, selection] }),
    ], now);
    expect(results).toHaveLength(1);
  });
  it("ranks frequency and recency without promoting a one-off", () => {
    const old = new Date(now - 170 * 86400000);
    const results = learnUsuals([
      line(1), line(2),
      ...[3, 4, 5].map(id => line(id, { menuItemId: 2, createdAt: old })),
      line(6, { menuItemId: 3 }),
    ], now);
    expect(results.map((r: any) => r.menuItemId)).toEqual([1, 2]);
  });
  it("returns at most three and skips deleted item IDs or malformed modifiers", () => {
    const lines = [1, 2, 3, 4].flatMap(id =>
      [line(id * 2, { menuItemId: id }), line(id * 2 + 1, { menuItemId: id })]);
    expect(learnUsuals(lines, now)).toHaveLength(3);
    expect(learnUsuals([line(1, { menuItemId: null }), line(2, { menuItemId: null })], now)).toEqual([]);
    expect(learnUsuals([line(1, { modifierSelections: [{}] }), line(2, { modifierSelections: [{}] })], now)).toEqual([]);
  });
});

describe("Live menu safety", () => {
  it("uses current item and modifier prices, retains notes", () => {
    const result = resolveUsual(learned(), item, [group]);
    expect(result.unavailableReason).toBeNull();
    expect(result.menuItem.price).toBe(14);
    expect(result.modifierSelections[0].price).toBe(1);
    expect(result.notes).toBe("No sour cream");
  });
  it.each([
    undefined, { ...item, available: false }, { ...item, hiddenOnline: true },
    { ...item, openPrice: true }, { ...item, name: "Different food" },
  ])("blocks missing, sold out, hidden, open-price or renamed items", current => {
    expect(resolveUsual(learned(), current, [group]).unavailableReason).toBeTruthy();
  });
  it.each([
    [], [{ ...group, options: [] }], [{ ...group, unavailableOptionIds: ["no-onion"] }],
    [{ ...group, options: [{ ...group.options[0], name: "Add onions" }] }],
    [{ ...group, minSelections: 2 }], [{ ...group, maxSelections: 0 }],
  ].map(groups => ({ groups })))("blocks missing, renamed, unavailable modifiers and changed rules", ({ groups }) => {
    const result = resolveUsual(learned(), item, groups);
    expect(result.unavailableReason).toBeTruthy();
    expect(result.menuItem).toBeNull();
    expect(result.modifierSelections[0].name).toBe("No onions");
  });
  it("blocks a newly required group rather than inventing a selection", () => {
    const result = resolveUsual(learned(), { ...item, loyverseModifierIds: ["m1", "new"] }, [
      group, { ...group, loyverseId: "new", required: true },
    ]);
    expect(result.unavailableReason).toBeTruthy();
  });
  it("preserves repeated modifiers only if the current quantity rules permit them", () => {
    const usual = { ...learned(), modifierSelections: [selection, selection] };
    expect(resolveUsual(usual, item, [group]).unavailableReason).toBeTruthy();
    const allowed = { ...group, options: [{ ...group.options[0], allowMultiple: true, maxQuantity: 2 }] };
    expect(resolveUsual(usual, item, [allowed]).modifierSelections).toHaveLength(2);
    expect(resolveUsual(usual, item, [allowed]).unavailableReason).toBeNull();
  });
});

describe("Verified-account API boundaries", () => {
  const route = readFileSync(resolve(root, "artifacts/api-server/src/routes/usual-orders.ts"), "utf8");
  it("uses server-verified identity, not submitted email or phone", () => {
    expect(route).toContain("getAuth(req)");
    expect(route).toContain("clerkClient.users.getUser(userId)");
    expect(route).toContain('primary.verification?.status !== "verified"');
    expect(route).not.toMatch(/req\.(query|body|params)/);
    expect(route).toContain('res.status(401)');
    expect(route).toContain('res.status(403)');
    expect(route).toContain('"private, no-store"');
  });
  it("bounds history, excludes refunds, and requires paid completed online orders", () => {
    expect(route).toContain('.limit(100)');
    expect(route).toContain('180 * 86400000');
    expect(route).toContain('eq(ordersTable.status, "completed")');
    expect(route).toContain('eq(ordersTable.paymentStatus, "paid")');
    expect(route).toContain('eq(ordersTable.source, "online")');
    expect(route).toContain('notExists(');
    expect(route).not.toMatch(/db\.(insert|update|delete)/);
  });
});
