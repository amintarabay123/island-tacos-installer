import { and, eq, inArray, or } from "drizzle-orm";
import { db, paymentEventsTable } from "@workspace/db";

type ReportOrder = {
  id: number;
  confirmationCode: string;
  paymentStatus: string;
  paymentMethod: string | null;
};

/** Read recorded PTP approvals, not order origin or the existence of a session.
 * Imported events can have no local orderId; confirmationCode is the stable key.
 * No date filter: an order and its payment event may fall on different dates.
 */
export async function getApprovedOnlineCodes(orders: ReportOrder[], reader: Pick<typeof db, "select"> = db): Promise<Set<string>> {
  const candidates = orders.filter(o => o.paymentStatus === "paid" && o.paymentMethod === "card");
  const approved = new Set<string>();
  for (let offset = 0; offset < candidates.length; offset += 500) {
    const batch = candidates.slice(offset, offset + 500);
    const byId = new Map(batch.map(o => [o.id, o.confirmationCode]));
    const codes = new Set(batch.map(o => o.confirmationCode));
    const events = await reader.select({
      orderId: paymentEventsTable.orderId,
      orderRef: paymentEventsTable.orderRef,
      sigValid: paymentEventsTable.sigValid,
    }).from(paymentEventsTable).where(and(
      eq(paymentEventsTable.rawStatus, "APPROVED"),
      inArray(paymentEventsTable.event, ["APPROVED", "ALREADY_PAID"]),
      or(
        inArray(paymentEventsTable.orderId, batch.map(o => o.id)),
        inArray(paymentEventsTable.orderRef, [...codes]),
      ),
    ));
    for (const event of events) {
      if (event.sigValid === false) continue;
      // A nonempty reference takes precedence over numeric IDs across databases.
      const code = event.orderRef || (event.orderId == null ? undefined : byId.get(event.orderId));
      if (code && codes.has(code)) approved.add(code);
    }
  }
  return approved;
}
