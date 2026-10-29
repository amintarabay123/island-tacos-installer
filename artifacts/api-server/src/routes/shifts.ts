import { Router, type IRouter } from "express";
import { eq, isNull, desc, gte, lte, and, sql } from "drizzle-orm";
import { db, shiftsTable, cashTransactionsTable, ordersTable, refundsTable } from "@workspace/db";
import { getShiftPaymentTotals } from "../lib/shift-payment-totals";
import { getApprovedOnlineCodes } from "../lib/report-payment-evidence";
import { getShiftQueue, reportLinesSchema, shiftWhatsAppLocal } from "../lib/shift-whatsapp";

const router: IRouter = Router();
const closingShifts = new Set<number>();

function parseDecimal(v: unknown) { return parseFloat((v as string) ?? "0") || 0; }

router.get("/shifts/current", async (_req, res): Promise<void> => {
  const [shift] = await db
    .select()
    .from(shiftsTable)
    .where(isNull(shiftsTable.closedAt))
    .orderBy(desc(shiftsTable.openedAt))
    .limit(1);
  if (!shift) { res.json(null); return; }
  res.json({
    ...shift,
    openingFloat: parseDecimal(shift.openingFloat),
    closingFloat: shift.closingFloat ? parseDecimal(shift.closingFloat) : null,
  });
});

router.get("/shifts", async (_req, res): Promise<void> => {
  const shifts = await db.select().from(shiftsTable).orderBy(desc(shiftsTable.openedAt)).limit(50);
  res.json(shifts.map(s => ({
    ...s,
    openingFloat: parseDecimal(s.openingFloat),
    closingFloat: s.closingFloat ? parseDecimal(s.closingFloat) : null,
  })));
});

router.post("/shifts", async (req, res): Promise<void> => {
  const { openingFloat = 0, notes } = req.body as { openingFloat?: number; notes?: string };
  // Atomic insert-if-no-open-shift: prevents two concurrent POSTs from both
  // creating shifts when the prior SELECT both returned empty (race condition).
  const inserted = await db.execute<{ id: number; opening_float: string; opened_at: Date; closed_at: Date | null; closing_float: string | null; notes: string | null }>(sql`
    INSERT INTO shifts (opening_float, notes)
    SELECT ${String(openingFloat)}, ${notes ?? null}
    WHERE NOT EXISTS (SELECT 1 FROM shifts WHERE closed_at IS NULL)
    RETURNING *
  `);
  const row = inserted.rows[0];
  if (!row) {
    res.status(409).json({ error: "A shift is already open" });
    return;
  }
  await db.insert(cashTransactionsTable).values({
    shiftId: row.id,
    type: "opening",
    amount: String(openingFloat),
    note: "Opening float",
  });
  res.status(201).json({
    id: row.id,
    openingFloat: parseDecimal(row.opening_float),
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    closingFloat: row.closing_float ? parseDecimal(row.closing_float) : null,
    notes: row.notes,
  });
});

router.patch("/shifts/:id/close", (req, res, next) => {
  const id = Number(req.params.id);
  if (closingShifts.has(id)) { res.status(409).json({ error: "This shift is already closing. Please wait." }); return; }
  closingShifts.add(id);
  next();
}, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  try {
  if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "Invalid shift" }); return; }
  const { closingFloat, notes } = req.body as { closingFloat?: number; notes?: string };
  if (closingFloat != null && (!Number.isFinite(closingFloat) || closingFloat < 0)) {
    res.status(400).json({ error: "Closing cash must be a non-negative number." }); return;
  }
  const [existing] = await db.select().from(shiftsTable).where(eq(shiftsTable.id, id)).limit(1);
  if (!existing) { res.status(404).json({ error: "Shift not found" }); return; }
  if (existing.closedAt) {
    res.json({ ...existing, openingFloat: parseDecimal(existing.openingFloat), closingFloat: existing.closingFloat ? parseDecimal(existing.closingFloat) : null,
      whatsapp: { state: "unchanged", message: "Shift was already closed. No duplicate report was queued." } });
    return;
  }
  let whatsapp = { state: "unavailable", message: "WhatsApp closing reports are managed on the shop mini PC." };
  // Persist the exact paper report BEFORE closing, but never fail a close because messaging storage failed.
  // Staged jobs are sent only after the worker confirms closedAt in the sales database.
  if (shiftWhatsAppLocal()) {
    const parsed = reportLinesSchema.safeParse(req.body.closingReportLines);
    if (!parsed.success) {
      whatsapp = { state: "not_queued", message: "Shift closed, but no valid report snapshot was available for WhatsApp. Print the Z-out as usual." };
    } else {
      try {
        const queue = getShiftQueue();
        queue.stage(id, parsed.data);
        whatsapp = queue.config().enabled
          ? { state: "queued", message: "Z-out saved for WhatsApp delivery. Printing is available now." }
          : { state: "paused", message: "Z-out saved. WhatsApp delivery is paused until enabled in Admin Settings after template approval." };
      } catch (err) {
        req.log.error({ err, shiftId: id }, "Could not save WhatsApp Z-out; continuing shift close");
        whatsapp = { state: "not_queued", message: "Shift closed, but the WhatsApp report could not be saved. Print the Z-out as usual." };
      }
    }
  }
  const [shift] = await db
    .update(shiftsTable)
    .set({ closedAt: new Date(), closingFloat: closingFloat != null ? String(closingFloat) : null, notes: notes ?? null })
    .where(and(eq(shiftsTable.id, id), isNull(shiftsTable.closedAt)))
    .returning();
  if (!shift) { res.status(409).json({ error: "This shift was already closed. Refresh the POS." }); return; }
  if (whatsapp.state === "queued" || whatsapp.state === "paused") {
    try { getShiftQueue().update(id, "queued", whatsapp.message); }
    catch (err) { req.log.warn({ err, shiftId: id }, "Z-out remains staged; worker will recover after checking shift closure"); }
  }
  res.json({ ...shift, openingFloat: parseDecimal(shift.openingFloat), closingFloat: shift.closingFloat ? parseDecimal(shift.closingFloat) : null, whatsapp });
  } finally {
    closingShifts.delete(id);
  }
});

router.get("/shifts/:id/summary", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const [shift] = await db.select().from(shiftsTable).where(eq(shiftsTable.id, id)).limit(1);
  if (!shift) { res.status(404).json({ error: "Shift not found" }); return; }

  const from = shift.openedAt;
  const to = shift.closedAt ?? new Date();

  const orders = await db
    .select()
    .from(ordersTable)
    .where(and(
      gte(ordersTable.createdAt, from),
      lte(ordersTable.createdAt, to),
      eq(ordersTable.paymentStatus, "paid"),
    ));

  const refunds = await db
    .select()
    .from(refundsTable)
    .where(and(gte(refundsTable.createdAt, from), lte(refundsTable.createdAt, to)));

  const cashTxns = await db
    .select()
    .from(cashTransactionsTable)
    .where(eq(cashTransactionsTable.shiftId, id));

  const { byMethod, totalSales } = getShiftPaymentTotals(orders, await getApprovedOnlineCodes(orders));

  const refundTotal = refunds.reduce((s, r) => s + parseDecimal(r.amount), 0);
  const payIns = cashTxns.filter(t => t.type === "pay_in").reduce((s, t) => s + parseDecimal(t.amount), 0);
  const payOuts = cashTxns.filter(t => t.type === "pay_out").reduce((s, t) => s + parseDecimal(t.amount), 0);
  const openingFloat = parseDecimal(shift.openingFloat);
  const expectedCash = openingFloat + byMethod.cash + payIns - payOuts - refunds.filter(r => r.refundMethod === "cash").reduce((s, r) => s + parseDecimal(r.amount), 0);

  res.json({
    shift: { ...shift, openingFloat, closingFloat: shift.closingFloat ? parseDecimal(shift.closingFloat) : null },
    totalOrders: orders.length,
    totalSales,
    byMethod,
    refundTotal,
    netSales: totalSales - refundTotal,
    payIns,
    payOuts,
    expectedCash,
    cashTransactions: cashTxns.map(t => ({ ...t, amount: parseDecimal(t.amount) })),
  });
});

router.get("/cash-transactions", async (req, res): Promise<void> => {
  const shiftId = req.query.shiftId ? parseInt(req.query.shiftId as string) : null;
  let query = db.select().from(cashTransactionsTable).orderBy(desc(cashTransactionsTable.createdAt)).$dynamic();
  if (shiftId) query = query.where(eq(cashTransactionsTable.shiftId, shiftId));
  const txns = await query.limit(200);
  res.json(txns.map(t => ({ ...t, amount: parseDecimal(t.amount) })));
});

router.post("/cash-transactions", async (req, res): Promise<void> => {
  const { shiftId, type, amount, note } = req.body as { shiftId?: number; type: string; amount: number; note?: string };
  if (!["pay_in", "pay_out"].includes(type)) {
    res.status(400).json({ error: "type must be pay_in or pay_out" });
    return;
  }
  const [txn] = await db.insert(cashTransactionsTable).values({
    shiftId: shiftId ?? null,
    type,
    amount: String(amount),
    note: note ?? null,
  }).returning();
  res.status(201).json({ ...txn, amount: parseDecimal(txn.amount) });
});

export default router;
