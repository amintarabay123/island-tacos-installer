import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

// Execute the actual route's privilege boundary without connecting to a DB,
// sending notifications, or creating orders in any environment.
const route = readFileSync(resolve(process.cwd(), "../artifacts/api-server/src/routes/orders.ts"), "utf8");
const postStart = route.indexOf('router.post("/orders"');
const start = route.indexOf("const staffCreatingOrder =", postStart);
const end = route.indexOf("if (!parsed.data.items", start);
const boundary = route.slice(start, end);
function check(data: Record<string, unknown>, staff = false) {
  let status: number | undefined;
  let error: unknown;
  const result = runInNewContext(`(() => { ${boundary}; return creationPaymentStatus; })()`, {
    parsed: { data }, req: {},
    isStaffAuthenticated: () => staff,
    res: { status(code: number) { status = code; return this; }, json(body: unknown) { error = body; } },
  });
  return { result, status, error };
}

describe("Order creation authorization boundary", () => {
  it("runs before database work and stores the server-derived payment status", () => {
    expect(start).toBeGreaterThan(postStart);
    expect(end).toBeGreaterThan(start);
    expect(start).toBeLessThan(route.indexOf("await db.", postStart));
    expect(route.slice(postStart, route.indexOf('router.get("/orders/track', postStart)))
      .toContain("paymentStatus: creationPaymentStatus");
  });
  it.each(["cash", "card", "athmovil"])("keeps public %s checkout pending", paymentMethod => {
    for (const data of [{ paymentMethod }, { paymentMethod, source: "online", paymentStatus: "pending" }]) {
      expect(check(data)).toEqual({ result: "pending", status: undefined, error: undefined });
    }
  });
  it.each(["cash", "card", "athmovil", "split", "complimentary"])("rejects public paid %s requests", paymentMethod => {
    expect(check({ paymentMethod, paymentStatus: "paid" }).status).toBe(403);
    expect(check({ paymentMethod, source: "online", paymentStatus: "paid" }).status).toBe(403);
  });
  it.each(["pos", "phone"])("rejects unauthenticated %s even when unpaid", source => {
    expect(check({ source, paymentStatus: "pending" }).status).toBe(403);
    expect(check({ source, paymentStatus: "paid" }).status).toBe(403);
  });
  it("rejects anonymous completion and does not trust body role flags", () => {
    expect(check({ status: "completed" }).status).toBe(403);
    expect(check({ source: "pos", staffAuthed: true, role: "admin" }).status).toBe(403);
  });
  it.each(["pos", "phone", "online"])("preserves authenticated %s paid and held creation", source => {
    for (const paymentMethod of ["cash", "card", "athmovil", "split", "complimentary"]) {
      expect(check({ source, paymentMethod, paymentStatus: "paid", status: "completed" }, true).result).toBe("paid");
      expect(check({ source, paymentMethod, paymentStatus: "pending" }, true).result).toBe("pending");
      expect(check({ source, paymentMethod }, true).result).toBe("pending");
    }
  });
});
