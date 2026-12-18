import { z } from "zod";

export const ACTIVE_ORDER_LIMIT = 50;
export const ACTIVE_ORDER_STATES = ["pending", "confirmed", "preparing", "ready"] as const;
const money = z.number().finite();
const counts = z.number().int().nonnegative();
const byMethod = z.strictObject({ cash: money, card: money, athmovil: money, online: money, split: money, complimentary: money });

export const shopReportSchema = z.strictObject({
  revision: z.string().regex(/^[1-9][0-9]{0,17}$/),
  businessDay: z.iso.date(),
  grossSales: money,
  netSales: money,
  refunds: money,
  paidOrders: counts,
  orderCount: counts,
  byMethod,
  activeOrders: z.array(z.strictObject({
    ticket: z.number().int().positive(),
    source: z.enum(["online", "pos", "phone", "other"]),
    status: z.enum(ACTIVE_ORDER_STATES),
    openedAt: z.iso.datetime(),
    total: money,
  })).max(ACTIVE_ORDER_LIMIT),
  moreActiveOrders: z.boolean(),
  // Older senders provide only the first 50 tickets.
  dailyActiveCounts: z.strictObject({
    pending: counts, confirmed: counts, preparing: counts, ready: counts,
  }).optional(),
  shift: z.strictObject({
    state: z.enum(["open", "closed"]),
    openedAt: z.iso.datetime(),
    expectedCash: money,
    closingCash: money.nullable(),
    grossSales: money,
    netSales: money,
  }).nullable(),
});

export type ShopReport = z.infer<typeof shopReportSchema>;

export function countActive(orders: readonly { status: string }[]) {
  const active = { pending: 0, confirmed: 0, preparing: 0, ready: 0 };
  for (const { status } of orders) {
    if (status === "pending" || status === "confirmed" || status === "preparing" || status === "ready") {
      active[status]++;
    }
  }
  return active;
}

export function widgetSummary(row: { snapshot: ShopReport; received_at: Date } | undefined, now: Date) {
  const { day, start, end } = bviDay(now);
  if (!row || row.snapshot.businessDay !== day) {
    return { businessDate: day, lastSynced: null, orders: 0, paidOrders: 0, active: countActive([]) };
  }
  const report = row.snapshot;
  const active = report.moreActiveOrders ? report.dailyActiveCounts : countActive(
    report.activeOrders.filter(({ openedAt }) => {
      const opened = new Date(openedAt);
      return opened >= start && opened < end;
    }),
  );
  if (!active) return null;
  return {
    businessDate: day, lastSynced: row.received_at.toISOString(),
    orders: report.orderCount, paidOrders: report.paidOrders,
    active: { pending: active.pending, confirmed: active.confirmed, preparing: active.preparing, ready: active.ready },
  };
}

export function bviDay(at: Date) {
  const day = new Date(at.getTime() - 4 * 3_600_000).toISOString().slice(0, 10);
  const start = new Date(day + "T04:00:00.000Z");
  return { day, start, end: new Date(start.getTime() + 86_400_000) };
}

export function adminWidgetSummary(row: { snapshot: ShopReport; received_at: Date } | undefined, now: Date) {
  const counts = widgetSummary(row, now);
  if (!counts) return null;
  return { ...counts, netSales: counts.lastSynced && row ? row.snapshot.netSales : null };
}

export function isCurrentBviDay(day: string, now: Date) {
  return bviDay(now).day === day;
}

export function shopReportingKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.SHOP_REPORTING_KEY;
  return key && /^[A-Za-z0-9_-]{43,128}$/.test(key) ? key : undefined;
}

export function shopReportingReceiverEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // SYNC_TARGET_URL is shared in some deployments; it does not identify a role.
  return env.SHOP_REPORTING_RECEIVER === "1" && env.SHOP_REPORTING_SENDER !== "1"
    && shopReportingKey(env) !== undefined;
}

export function shopReportingSenderConfig(env: NodeJS.ProcessEnv = process.env): { key: string; endpoint: URL } | undefined {
  // Reporting is off by default, even when credentials and the legacy
  // sync URL are shared with a development workspace.
  if (env.SHOP_REPORTING_SENDER !== "1" || env.SHOP_REPORTING_RECEIVER === "1") return;
  const key = shopReportingKey(env);
  if (!key || !env.SYNC_TARGET_URL) return;
  try {
    const base = new URL(env.SYNC_TARGET_URL);
    if (base.protocol !== "https:" || base.username || base.password) return;
    return { key, endpoint: new URL("/api/shop-reporting/snapshot", base) };
  } catch { return; }
}
