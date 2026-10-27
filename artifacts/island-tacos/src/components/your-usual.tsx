import { useState, useRef } from "react";
import { useAuth } from "@clerk/react";
import { useQuery } from "@tanstack/react-query";
import { getMyUsuals, getGetMyUsualsQueryKey, type UsualSuggestion, type MenuItem } from "@workspace/api-client-react";
import { Repeat, Plus, SlidersHorizontal, Loader2, RotateCw, AlertCircle } from "lucide-react";

const CARD = "#1e1f38";
const TP = "#e8eaf6";
const TM = "#b0b8d8";
const MU = "#7077a1";
const OR = "#ff6b00";

export interface UsualActions {
  onAdd: (item: MenuItem, s: UsualSuggestion) => void;
  onCustomize: (item: MenuItem, s: UsualSuggestion) => void;
}

/** Groups repeated modifier selections: "Extra cheese x2". Preserves first-seen order. */
export function groupModifiers(mods: UsualSuggestion["modifierSelections"]) {
  const out: { key: string; name: string; price: number; count: number }[] = [];
  for (const m of mods) {
    const key = `${m.modifierId}:${m.optionId}`;
    const hit = out.find(o => o.key === key);
    if (hit) hit.count += 1;
    else out.push({ key, name: m.name, price: m.price, count: 1 });
  }
  return out;
}

export function usualUnitPrice(s: UsualSuggestion): number | null {
  if (!s.menuItem) return null;
  return s.menuItem.price + s.modifierSelections.reduce((t, m) => t + m.price, 0);
}

export function YourUsual(props: UsualActions) {
  // Local installations can run without a Clerk provider.
  if (!import.meta.env.VITE_CLERK_PUBLISHABLE_KEY) return null;
  return <SignedInUsual {...props} />;
}

function SignedInUsual({ onAdd, onCustomize }: UsualActions) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const enabled = isLoaded && !!isSignedIn && !!userId;
  // Tracks the current account so in-flight actions from a previous user are discarded.
  const userRef = useRef<string | null>(null);
  userRef.current = enabled ? userId : null;

  const query = useQuery({
    queryKey: [...getGetMyUsualsQueryKey(), userId ?? "anon"],
    enabled,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: false,
    retry: 1,
    queryFn: async ({ signal }) => {
      const token = await getToken();
      return getMyUsuals({ signal, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    },
  });

  const [busy, setBusy] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<string | null>(null);

  if (!enabled) return null;

  const run = async (s: UsualSuggestion, mode: "add" | "customize") => {
    const startedFor = userRef.current;
    if (!startedFor) return;
    setBusy(`${mode}:${s.key}`);
    setMessages(m => { const n = { ...m }; delete n[s.key]; return n; });
    try {
      const res = await query.refetch();
      if (userRef.current !== startedFor) return;
      if (res.isError || !res.data) {
        setMessages(m => ({ ...m, [s.key]: "Couldn't recheck the menu right now. Please try again." }));
        return;
      }
      const fresh = res.data.find(x => x.key === s.key);
      if (!fresh) {
        setMessages(m => ({ ...m, [s.key]: "This usual is no longer available to repeat." }));
        return;
      }
      if (fresh.unavailableReason || !fresh.menuItem) {
        setMessages(m => ({ ...m, [fresh.key]: fresh.unavailableReason ?? "This item is no longer on the menu." }));
        return;
      }
      if (mode === "add") {
        onAdd(fresh.menuItem, fresh);
        setAdded(fresh.key);
        setTimeout(() => setAdded(a => (a === fresh.key ? null : a)), 2200);
      } else {
        onCustomize(fresh.menuItem, fresh);
      }
    } finally {
      setBusy(null);
    }
  };

  if (query.isLoading) {
    return (
      <Shell>
        <div style={{ display: "flex", gap: 14, overflow: "hidden" }}>
          {[0, 1].map(i => (
            <div key={i} style={{ flex: "0 0 300px", height: 150, borderRadius: 16, background: CARD, opacity: 0.6 }} className="animate-pulse" />
          ))}
        </div>
      </Shell>
    );
  }

  if (query.isError && !query.data) {
    return (
      <Shell>
        <div data-testid="status-usuals-error" style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: MU }}>
          <AlertCircle style={{ width: 15, height: 15 }} />
          Couldn't load your usual.
          <button
            data-testid="button-usuals-retry"
            onClick={() => query.refetch()}
            disabled={query.isFetching}
            style={{ display: "inline-flex", alignItems: "center", gap: 5, background: "none", border: "none", color: OR, fontWeight: 700, cursor: "pointer", fontSize: 13 }}
          >
            <RotateCw className={query.isFetching ? "animate-spin" : ""} style={{ width: 13, height: 13 }} /> Retry
          </button>
        </div>
      </Shell>
    );
  }

  const list = query.data ?? [];
  if (list.length === 0) return null;

  return (
    <Shell>
      <div style={{ display: "flex", gap: 14, overflowX: "auto", scrollbarWidth: "none", paddingBottom: 6 }}>
        {list.map(s => {
          const unit = usualUnitPrice(s);
          const blocked = !!s.unavailableReason || !s.menuItem;
          const mods = groupModifiers(s.modifierSelections);
          const msg = messages[s.key] ?? (blocked ? s.unavailableReason ?? "No longer on the menu." : null);
          const isBusy = busy?.endsWith(`:${s.key}`) ?? false;
          return (
            <article
              key={s.key}
              data-testid={`card-usual-${s.key}`}
              style={{
                flex: "0 0 min(320px, 86vw)", borderRadius: 16, padding: 16, boxSizing: "border-box",
                background: `linear-gradient(160deg, rgba(255,107,0,0.08), rgba(255,255,255,0.01) 60%), ${CARD}`,
                border: "1px solid rgba(255,107,0,0.16)", display: "flex", flexDirection: "column", gap: 10,
                opacity: blocked ? 0.75 : 1,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
                <h3 data-testid={`text-usual-name-${s.key}`} style={{ margin: 0, fontSize: 15, fontWeight: 800, color: TP, letterSpacing: "-0.02em" }}>
                  <span style={{ color: OR }}>{s.quantity}×</span> {s.menuItem?.name ?? s.name}
                </h3>
                {unit !== null && !blocked && (
                  <span data-testid={`text-usual-price-${s.key}`} style={{ fontSize: 16, fontWeight: 900, color: TP, whiteSpace: "nowrap" }}>
                    ${(unit * s.quantity).toFixed(2)}
                  </span>
                )}
              </div>

              {mods.length > 0 && (
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {mods.map(m => (
                    <li key={m.key} style={{ fontSize: 11, color: TM, background: "rgba(255,255,255,0.05)", borderRadius: 6, padding: "2px 7px" }}>
                      {m.name}{m.count > 1 ? ` ×${m.count}` : ""}
                    </li>
                  ))}
                </ul>
              )}
              {s.notes && (
                <p data-testid={`text-usual-notes-${s.key}`} style={{ margin: 0, fontSize: 12, color: TM, fontStyle: "italic", lineHeight: 1.45 }}>
                  "{s.notes}"
                </p>
              )}
              <p style={{ margin: 0, fontSize: 11, color: MU }}>
                Ordered {s.orderCount} times · last {new Date(s.lastOrderedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
              </p>

              {msg && (
                <p data-testid={`status-usual-${s.key}`} role="status" style={{ margin: 0, fontSize: 12, color: "#fcd34d", lineHeight: 1.4 }}>{msg}</p>
              )}

              <div style={{ display: "flex", gap: 8, marginTop: "auto" }}>
                <button
                  data-testid={`button-usual-add-${s.key}`}
                  disabled={blocked || !!busy}
                  onClick={() => run(s, "add")}
                  style={{
                    flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                    borderRadius: 999, border: "none", padding: "9px 12px", fontSize: 13, fontWeight: 800,
                    background: blocked ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg,#ff6b00,#ff9500)",
                    color: blocked ? MU : "#fff", cursor: blocked || busy ? "not-allowed" : "pointer",
                  }}
                >
                  {isBusy && busy?.startsWith("add") ? <Loader2 className="animate-spin" style={{ width: 14, height: 14 }} /> : <Plus style={{ width: 14, height: 14 }} />}
                  {added === s.key ? "Added" : "Add to cart"}
                </button>
                <button
                  data-testid={`button-usual-customize-${s.key}`}
                  disabled={blocked || !!busy}
                  onClick={() => run(s, "customize")}
                  style={{
                    display: "flex", alignItems: "center", gap: 6, borderRadius: 999, padding: "9px 14px",
                    fontSize: 13, fontWeight: 700, background: "transparent", color: blocked ? MU : TP,
                    border: "1px solid rgba(255,255,255,0.12)", cursor: blocked || busy ? "not-allowed" : "pointer",
                  }}
                >
                  {isBusy && busy?.startsWith("customize") ? <Loader2 className="animate-spin" style={{ width: 14, height: 14 }} /> : <SlidersHorizontal style={{ width: 14, height: 14 }} />}
                  Customize
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <section data-testid="section-your-usual" aria-label="Your usual" style={{ maxWidth: 1200, margin: "0 auto", padding: "40px 24px 0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <Repeat style={{ width: 16, height: 16, color: OR }} />
        <h2 style={{ fontSize: 18, fontWeight: 800, color: TP, margin: 0 }}>Your usual</h2>
        <span style={{ fontSize: 11, color: MU }}>Exactly how you order it</span>
      </div>
      {children}
    </section>
  );
}
