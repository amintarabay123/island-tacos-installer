import { describe, expect, it } from "vitest";
import { getShiftPaymentTotals } from "../../artifacts/api-server/src/lib/shift-payment-totals";

const payment = (source: string, paymentMethod: string, total: string, paymentStatus = "paid") =>
  ({ source, paymentMethod, total, paymentStatus });

describe("Z-out online payment breakdown", () => {
  it("separates approved gateway card payments, not direct ATH or order origin", () => {
    const result = getShiftPaymentTotals([
      payment("pos", "cash", "40"),
      payment("pos", "card", "65"),
      payment("pos", "athmovil", "10"),
      { ...payment("online", "card", "25"), confirmationCode: "ITPAID01" },
      payment("online", "athmovil", "15"),
    ], new Set(["ITPAID01"]));
    expect(result.byMethod).toEqual({
      cash: 40, card: 65, athmovil: 25, online: 25, split: 0, complimentary: 0,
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
  it("moves the illustrative $497 counter portion out of $529 without changing sales", () => {
    const result = getShiftPaymentTotals([
      { ...payment("online", "card", "12"), confirmationCode: "ITFIRST1" },
      { ...payment("online", "card", "20"), confirmationCode: "ITSECOND" },
      { ...payment("online", "card", "497"), confirmationCode: "ITCOUNTR" },
    ], new Set(["ITFIRST1", "ITSECOND"]));
    expect(result.byMethod.online).toBe(32);
    expect(result.byMethod.card).toBe(497);
    expect(result.totalSales).toBe(529);
  });
  it("does not infer online collection from source or session presence", () => {
    const order = { ...payment("online", "card", "50"), confirmationCode: "ITUNPAID", placetopayRequestId: 123 };
    expect(getShiftPaymentTotals([order]).byMethod).toMatchObject({ card: 50, online: 0 });
  });
  it("counts an approval once and ignores evidence for unpaid/refunded orders", () => {
    const code = "ITPAID01";
    for (const status of ["pending", "failed", "refunded"]) {
      expect(getShiftPaymentTotals([{ ...payment("online", "card", "12", status), confirmationCode: code }], new Set([code])).totalSales).toBe(0);
    }
    expect(getShiftPaymentTotals([{ ...payment("pos", "card", "12"), confirmationCode: code }], new Set([code, code])).byMethod.online).toBe(12);
  });
});
