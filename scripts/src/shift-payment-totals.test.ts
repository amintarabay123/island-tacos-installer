import { describe, expect, it } from "vitest";
import { getShiftPaymentTotals } from "../../artifacts/api-server/src/lib/shift-payment-totals";

const payment = (source: string, paymentMethod: string, total: string, paymentStatus = "paid") =>
  ({ source, paymentMethod, total, paymentStatus });

describe("Z-out online payment breakdown", () => {
  it("separates paid online card and ATH orders without adding them twice", () => {
    const result = getShiftPaymentTotals([
      payment("pos", "cash", "40"),
      payment("pos", "card", "65"),
      payment("pos", "athmovil", "10"),
      payment("online", "card", "25"),
      payment("online", "athmovil", "15"),
    ]);
    expect(result.byMethod).toEqual({
      cash: 40, card: 65, athmovil: 10, online: 40, split: 0, complimentary: 0,
    });
    expect(result.totalSales).toBe(155);
    expect(Object.values(result.byMethod).reduce((a, b) => a + b, 0)).toBe(155);
  });

  it("keeps cash collected for online orders and phone payments in their existing buckets", () => {
    expect(getShiftPaymentTotals([
      payment("online", "cash", "20"),
      payment("phone", "card", "30"),
      payment("online", "split", "10"),
    ]).byMethod).toMatchObject({ cash: 20, card: 30, split: 10, online: 0 });
  });

  it("excludes pending, failed and refunded payments", () => {
    expect(getShiftPaymentTotals([
      payment("online", "card", "25", "pending"),
      payment("online", "athmovil", "15", "failed"),
      payment("online", "card", "20", "refunded"),
    ]).totalSales).toBe(0);
  });

  it("includes a zero online bucket and sums in cents", () => {
    const result = getShiftPaymentTotals([
      payment("pos", "card", "0.10"),
      payment("pos", "card", "0.20"),
    ]);
    expect(result.byMethod.online).toBe(0);
    expect(result.byMethod.card).toBe(0.3);
    expect(result.totalSales).toBe(0.3);
  });
});
