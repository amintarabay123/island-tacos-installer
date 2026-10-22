import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

const source = readFileSync(resolve(process.cwd(), "../artifacts/api-server/src/lib/report-payment-evidence.ts"), "utf8");
const code = stripTypeScriptTypes(source.replace(/^import .*;\n/gm, "").replace("export async function", "async function"));
type Event = { orderId: number | null; orderRef: string | null; event: string; rawStatus: string; sigValid: boolean | null };
const order = { id: 10, confirmationCode: "ITABC123", paymentStatus: "paid", paymentMethod: "card" };
const event: Event = { orderId: null, orderRef: order.confirmationCode, event: "APPROVED", rawStatus: "APPROVED", sigValid: null };

async function lookup(events: Event[], orders = [order]) {
  let queries = 0;
  const context = {
    orders,
    db: { select: () => ({ from: () => ({ where: async (predicate: (e: Event) => boolean) => {
      queries++; return events.filter(predicate);
    } }) }) },
    paymentEventsTable: { orderId: "orderId", orderRef: "orderRef", event: "event", rawStatus: "rawStatus", sigValid: "sigValid" },
    eq: (key: keyof Event, value: unknown) => (e: Event) => e[key] === value,
    inArray: (key: keyof Event, values: unknown[]) => (e: Event) => values.includes(e[key]),
    and: (...predicates: ((e: Event) => boolean)[]) => (e: Event) => predicates.every(p => p(e)),
    or: (...predicates: ((e: Event) => boolean)[]) => (e: Event) => predicates.some(p => p(e)),
  };
  const result: Set<string> = await runInNewContext(`${code}; getApprovedOnlineCodes(orders)`, context);
  return { codes: [...result], queries };
}

describe("Gateway approval evidence for reports (no database access)", () => {
  it("matches synced evidence by confirmation code even without a local ID", async () => {
    expect((await lookup([event, event, { ...event, orderId: 999 }])).codes).toEqual([order.confirmationCode]);
  });
  it("supports local ID fallback but never overrides a conflicting reference", async () => {
    expect((await lookup([{ ...event, orderRef: null, orderId: 10 }])).codes).toEqual([order.confirmationCode]);
    expect((await lookup([{ ...event, orderRef: "ITOTHER1", orderId: 10 }])).codes).toEqual([]);
  });
  it("excludes invalid signatures and non-approved events", async () => {
    expect((await lookup([
      { ...event, sigValid: false },
      { ...event, event: "SIG_INVALID" },
      { ...event, event: "PENDING", rawStatus: "PENDING" },
      { ...event, event: "REVERSED", rawStatus: "REVERSED" },
      { ...event, event: "ALREADY_PAID", rawStatus: "REVERSED" },
    ])).codes).toEqual([]);
    expect((await lookup([{ ...event, event: "ALREADY_PAID", sigValid: true }])).codes).toEqual([order.confirmationCode]);
  });
  it("does not query for empty, unpaid, cash or direct ATH lists", async () => {
    expect((await lookup([], [])).queries).toBe(0);
    for (const changes of [{ paymentStatus: "pending" }, { paymentMethod: "cash" }, { paymentMethod: "athmovil" }]) {
      expect((await lookup([event], [{ ...order, ...changes }])).queries).toBe(0);
    }
  });
  it("keeps evidence reads bounded in batches and does not filter by event date", async () => {
    const orders = Array.from({ length: 501 }, (_, i) => ({ ...order, id: i + 1, confirmationCode: `IT${i}` }));
    expect((await lookup([], orders)).queries).toBe(2);
    expect(source).not.toContain("paymentEventsTable.createdAt");
  });
});
