type ShiftPayment = {
  source: string;
  paymentStatus: string;
  paymentMethod: string | null;
  total: string;
};

/** Reporting buckets only: never change the order's actual payment method. */
export function getShiftPaymentTotals(orders: ShiftPayment[]) {
  const byMethod = { cash: 0, card: 0, athmovil: 0, online: 0, split: 0, complimentary: 0 };
  let totalCents = 0;
  for (const order of orders) {
    if (order.paymentStatus !== "paid") continue;
    const cents = Math.round((parseFloat(order.total) || 0) * 100);
    totalCents += cents;
    const method = order.paymentMethod ?? "cash";
    const bucket = order.source === "online" && (method === "card" || method === "athmovil")
      ? "online"
      : method;
    if (Object.hasOwn(byMethod, bucket)) {
      byMethod[bucket as keyof typeof byMethod] += cents;
    }
  }
  for (const key of Object.keys(byMethod) as (keyof typeof byMethod)[]) {
    byMethod[key] /= 100;
  }
  return { byMethod, totalSales: totalCents / 100 };
}
