import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { authHeaders } from "@/lib/auth";

type ShopReport = {
  businessDay: string;
  grossSales: number;
  netSales: number;
  refunds: number;
  paidOrders: number;
  orderCount: number;
  byMethod: Record<"cash" | "card" | "athmovil" | "online" | "split" | "complimentary", number>;
  activeOrders: Array<{
    ticket: number;
    source: "online" | "pos" | "phone" | "other";
    status: "pending" | "confirmed" | "preparing" | "ready";
    openedAt: string;
    total: number;
  }>;
  moreActiveOrders: boolean;
  shift: {
    state: "open" | "closed";
    openedAt: string;
    expectedCash: number;
    closingCash: number | null;
    grossSales: number;
    netSales: number;
  } | null;
};

export type ShopReporting = { enabled: false } | {
  enabled: true;
  snapshot: ShopReport | null;
  receivedAt: string | null;
};

export function useShopReporting() {
  return useQuery<ShopReporting>({
    queryKey: ["admin", "shop-reporting"],
    queryFn: async ({ signal }) => {
      const r = await fetch("/api/admin/shop-reporting", {
        credentials: "include", cache: "no-store", headers: authHeaders(), signal,
      });
      // During a staged rollout, old servers do not serve this endpoint.
      if (r.status === 404 || (r.ok && !r.headers.get("content-type")?.includes("application/json"))) {
        return { enabled: false };
      }
      if (!r.ok) throw new Error("Could not check shop reporting");
      return r.json();
    },
    refetchInterval: query => query.state.data?.enabled === false ? false : 5_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const bviTime = new Intl.DateTimeFormat("en-US", { timeZone: "America/Tortola", hour: "numeric", minute: "2-digit" });
const methods = { cash: "Cash", card: "Card", athmovil: "ATH Móvil", online: "Online", split: "Split", complimentary: "Complimentary" } as const;
const sources = { online: "Website", pos: "Walk-in", phone: "Phone", other: "Other" } as const;
const statuses = { pending: "Pending", confirmed: "Confirmed", preparing: "Preparing", ready: "Ready" } as const;
const card = "rounded-2xl border border-white/10 bg-white/5 p-4";

export function ShopReportingPanel({ data, connectionError }: {
  data: Extract<ShopReporting, { enabled: true }>;
  connectionError: boolean;
}) {
  const { snapshot, receivedAt } = data;
  const now = Date.now();
  const shopDay = new Date(now - 4 * 3_600_000).toISOString().slice(0, 10);
  const stale = connectionError || !receivedAt || now - Date.parse(receivedAt) > 60_000
    || snapshot?.businessDay !== shopDay;
  return <section aria-label="Shop totals and active orders" className="space-y-4">
    <div className={card}>
      <h2 className="text-lg font-bold">Shop activity</h2>
      {!snapshot ? <p className="mt-1 text-sm">Waiting for the first update from the shop PC.</p> :
        <p className={stale ? "mt-1 text-sm text-amber-300" : "mt-1 text-sm text-emerald-300"}>
          {stale ? "Numbers may be out of date. " : ""}
          {receivedAt && <>Last synced {bviTime.format(new Date(receivedAt))} BVI.</>} Business date: {snapshot.businessDay}.
        </p>}
    </div>
    {snapshot && <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["Gross sales", money.format(snapshot.grossSales)],
          ["Net sales", money.format(snapshot.netSales)],
          ["Refunds", money.format(snapshot.refunds)],
          ["Orders", `${snapshot.orderCount} (${snapshot.paidOrders} paid)`],
        ].map(([label, value]) => <div className={card} key={label}><div className="text-sm opacity-70">{label}</div><div className="font-bold">{value}</div></div>)}
      </div>
      <div className={card}>
        <h3 className="mb-2 font-bold">Payment breakdown</h3>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {(Object.keys(methods) as Array<keyof typeof methods>).map(key => <div key={key}><dt className="text-sm opacity-70">{methods[key]}</dt><dd>{money.format(snapshot.byMethod[key])}</dd></div>)}
        </dl>
      </div>
      {snapshot.shift && <div className={card}>
        <h3 className="font-bold">{snapshot.shift.state === "open" ? "Current shift" : "Last closed shift"}</h3>
        <p className="text-sm">
          Gross {money.format(snapshot.shift.grossSales)} · Net {money.format(snapshot.shift.netSales)} ·
          {" "}Expected cash {money.format(snapshot.shift.expectedCash)}
          {snapshot.shift.closingCash !== null && <> · Counted cash {money.format(snapshot.shift.closingCash)}</>}
        </p>
      </div>}
      <div className={card}>
        <h3 className="mb-2 font-bold">Active orders at the shop</h3>
        {snapshot.moreActiveOrders && <p className="mb-2 text-sm text-amber-300">Showing the oldest 50 active tickets.</p>}
        {!snapshot.activeOrders.length ? <p className="text-sm">No active orders in the last shop update.</p> :
          <ul className="divide-y divide-white/10">
            {snapshot.activeOrders.map(order => <li key={order.ticket} className="flex justify-between gap-3 py-2 text-sm">
              <span>#{order.ticket} · {sources[order.source]} · {statuses[order.status]}</span>
              <span>{bviTime.format(new Date(order.openedAt))} · {money.format(order.total)}</span>
            </li>)}
          </ul>}
      </div>
    </>}
    <ClaudeAccess />
  </section>;
}

function ClaudeAccess() {
  const [state, setState] = useState<"idle" | "confirm" | "saving" | "done" | "error">("idle");
  async function revoke() {
    setState("saving");
    try {
      const headers = new Headers(authHeaders());
      headers.set("X-Revoke-Claude", "confirm");
      const response = await fetch("/api/admin/claude/revoke", { method: "POST", credentials: "include", headers });
      setState(response.status === 204 ? "done" : "error");
    } catch { setState("error"); }
  }
  return <div className={card}>
    <h3 className="font-bold">Claude access</h3>
    <p className="mt-1 text-sm opacity-80">Read-only access to today’s order counts, net sales and last sync time.</p>
    <div role="status" className="mt-2 text-sm">
      {state === "confirm" && "Disconnect all Claude connections? You’ll need to sign in again to reconnect."}
      {state === "done" && "Access revoked. Claude can no longer read Shop live."}
      {state === "error" && "Could not confirm revocation. Check your admin login and try again."}
    </div>
    <div className="mt-2 flex flex-wrap gap-3">
      <button type="button" disabled={state === "saving"} className="rounded-lg border border-red-300/50 px-4 py-3 text-sm font-semibold text-red-200 hover:bg-red-500/10" onClick={() => state === "confirm" ? void revoke() : setState("confirm")}>
        {state === "saving" ? "Revoking…" : state === "confirm" ? "Confirm revocation" : "Revoke Claude access"}
      </button>
      {state === "confirm" && <button type="button" className="px-3 text-sm" onClick={() => setState("idle")}>Cancel</button>}
    </div>
  </div>;
}
