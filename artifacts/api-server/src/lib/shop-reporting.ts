import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { cashTransactionsTable as cash, db, ordersTable as orders, pool, refundsTable as refunds, shiftsTable as shifts } from "@workspace/db";
import { logger } from "./logger";
import { getApprovedOnlineCodes } from "./report-payment-evidence";
import { getShiftPaymentTotals } from "./shift-payment-totals";
import { ACTIVE_ORDER_LIMIT, ACTIVE_ORDER_STATES, bviDay, shopReportSchema, type ShopReport } from "./shop-reporting-policy";

const round = (n: number) => Math.round(n * 100) / 100;
const sum = (rows: { amount: string }[]) => round(rows.reduce((total, row) => total + Number(row.amount), 0));
const selection = {
  id: orders.id, confirmationCode: orders.confirmationCode, source: orders.source,
  total: orders.total, paymentStatus: orders.paymentStatus, paymentMethod: orders.paymentMethod,
};

async function readShopReport(): Promise<ShopReport> {
  // One worker, one request at a time. A persistent sequence rejects delayed
  // delivery and survives process restarts. Regenerate from durable local sales
  // on every attempt; there are no transient per-ticket events to lose or replay.
  const { rows: [{ revision }] } = await pool.query<{ revision: string }>(
    "SELECT nextval('shop_reporting_revision')::text AS revision",
  );
  const at = new Date();
  const { day, start, end } = bviDay(at);
  return db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout = '3000ms'`);
    const dailyFilter = and(gte(orders.createdAt, start), lt(orders.createdAt, end));
    const todayOrders = await tx.select(selection).from(orders).where(dailyFilter);
    const todayRefunds = await tx.select({ amount: refunds.amount }).from(refunds)
      .where(and(gte(refunds.createdAt, start), lt(refunds.createdAt, end)));
    const active = await tx.select({
      ticket: orders.id, source: orders.source, status: orders.status, openedAt: orders.createdAt, total: orders.total,
    }).from(orders).where(inArray(orders.status, ACTIVE_ORDER_STATES))
      .orderBy(asc(orders.createdAt), asc(orders.id)).limit(ACTIVE_ORDER_LIMIT + 1);
    const [current] = await tx.select({
      id: shifts.id, openedAt: shifts.openedAt, closedAt: shifts.closedAt,
      openingFloat: shifts.openingFloat, closingFloat: shifts.closingFloat,
    }).from(shifts).where(or(isNull(shifts.closedAt), gte(shifts.closedAt, start)))
      .orderBy(desc(isNull(shifts.closedAt)), desc(shifts.openedAt)).limit(1);
    const shiftOrders = current ? await tx.select(selection).from(orders).where(and(
      gte(orders.createdAt, current.openedAt), lte(orders.createdAt, current.closedAt ?? at),
      eq(orders.paymentStatus, "paid"),
    )) : [];
    const approvals = await getApprovedOnlineCodes(
      [...new Map([...todayOrders, ...shiftOrders].map(o => [o.id, o])).values()], tx,
    );
    const { byMethod, totalSales: grossSales } = getShiftPaymentTotals(todayOrders, approvals);
    const refundTotal = sum(todayRefunds);
    let shift: ShopReport["shift"] = null;
    if (current) {
      const shiftRefunds = await tx.select({ amount: refunds.amount, method: refunds.refundMethod }).from(refunds)
        .where(and(gte(refunds.createdAt, current.openedAt), lte(refunds.createdAt, current.closedAt ?? at)));
      const cashChanges = await tx.select({ type: cash.type, amount: cash.amount }).from(cash)
        .where(eq(cash.shiftId, current.id));
      const paid = getShiftPaymentTotals(shiftOrders, approvals);
      shift = {
        state: current.closedAt ? "closed" : "open", openedAt: current.openedAt.toISOString(),
        expectedCash: round(Number(current.openingFloat) + paid.byMethod.cash
          + sum(cashChanges.filter(t => t.type === "pay_in")) - sum(cashChanges.filter(t => t.type === "pay_out"))
          - sum(shiftRefunds.filter(r => r.method === "cash"))),
        closingCash: current.closingFloat == null ? null : Number(current.closingFloat),
        grossSales: paid.totalSales, netSales: round(paid.totalSales - sum(shiftRefunds)),
      };
    }
    return shopReportSchema.parse({
      revision, businessDay: day, grossSales, netSales: round(grossSales - refundTotal),
      refunds: refundTotal, paidOrders: todayOrders.filter(o => o.paymentStatus === "paid").length,
      orderCount: todayOrders.length, byMethod, shift,
      activeOrders: active.slice(0, ACTIVE_ORDER_LIMIT).map(o => ({
        ...o, openedAt: o.openedAt.toISOString(), total: Number(o.total),
        source: ["online", "pos", "phone"].includes(o.source) ? o.source : "other",
      })),
      moreActiveOrders: active.length > ACTIVE_ORDER_LIMIT,
    });
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export function shopReportingKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.SHOP_REPORTING_KEY;
  return key && /^[A-Za-z0-9_-]{43,128}$/.test(key) ? key : undefined;
}

export function shopReportingReceiverEnabled(env: NodeJS.ProcessEnv = process.env) {
  return !env.SYNC_TARGET_URL && env.SHOP_REPORTING_RECEIVER === "1";
}

export function startShopReporting() {
  const key = shopReportingKey();
  if (!key || !process.env.SYNC_TARGET_URL || process.env.SHOP_REPORTING_RECEIVER === "1") return;
  let endpoint: URL;
  try {
    const base = new URL(process.env.SYNC_TARGET_URL);
    if (base.protocol !== "https:" || base.username || base.password) return;
    endpoint = new URL("/api/shop-reporting/snapshot", base);
  } catch { return; }
  let failures = 0;
  async function publish() {
    try {
      const report = await readShopReport();
      const response = await fetch(endpoint, {
        method: "PUT", redirect: "error", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(report), signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error("Shop reporting upload not accepted");
      failures = 0;
    } catch {
      failures++;
      if (failures === 1 || failures % 20 === 0) logger.warn("Shop dashboard reporting is delayed; will retry");
    } finally {
      setTimeout(publish, failures ? Math.min(60_000, 5_000 * 2 ** Math.min(failures, 4)) : 5_000).unref();
    }
  }
  void publish();
}
