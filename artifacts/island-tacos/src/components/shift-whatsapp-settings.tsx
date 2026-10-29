import { useState, useEffect, useCallback } from "react";
import { MessageCircle, RefreshCw, Save, AlertTriangle } from "lucide-react";
import type { ShiftWhatsAppState, ShiftWhatsAppConfig, ShiftWhatsAppJob } from "@workspace/api-client-react";
import { authHeaders } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";

const API = import.meta.env.BASE_URL.replace(/\/$/, "");
const TEMPLATE = "island_tacos_shift_close";

const CARD = "#1e1f38", BORD = "rgba(255,255,255,0.06)";
const TP = "#e8eaf6", TM = "#b0b8d8", MU = "#7077a1";
const PUR = "#7c6af7", GREEN = "#30d158", OR = "#ff6b00", RED = "#ff453a", AMBER = "#ff9f0a";
const GLOW: React.CSSProperties = {
  background: CARD, border: `1px solid ${BORD}`, borderRadius: 16,
  boxShadow: "0 0 0 1px rgba(255,255,255,0.04), 0 4px 24px rgba(0,0,0,0.35), 0 0 20px rgba(124,106,247,0.06)",
};
const INP: React.CSSProperties = {
  background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)",
  borderRadius: 8, padding: "8px 12px", fontSize: 14, color: TP, outline: "none",
  width: "100%", boxSizing: "border-box", fontFamily: "inherit",
};
const LBL: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: TM, display: "block", marginBottom: 6 };
const BTN: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "7px 14px", borderRadius: 8, background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.1)", color: TM, cursor: "pointer", fontSize: 13, fontWeight: 600, fontFamily: "inherit" };

function stateColor(s: string) {
  if (s === "accepted" || s === "sent") return GREEN;
  if (s === "failed") return RED;
  if (s === "review") return AMBER;
  return MU;
}
function stateLabel(s: string) {
  if (s === "accepted") return "Accepted (not confirmed delivered)";
  return s.replace(/_/g, " ");
}

async function readError(r: Response) {
  const d = await r.json().catch(() => ({})) as { error?: string };
  return d.error ?? `Request failed (${r.status})`;
}

export default function ShiftWhatsAppSettings() {
  const { toast } = useToast();
  const [data, setData] = useState<ShiftWhatsAppState | null>(null);
  const [form, setForm] = useState<ShiftWhatsAppConfig>({ enabled: false, recipient: "", language: "en" });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [approved, setApproved] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [dupAck, setDupAck] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async (initial: boolean) => {
    if (initial) setLoading(true); else setRefreshing(true);
    try {
      const r = await fetch(`${API}/api/shift-whatsapp`, { credentials: "include", headers: authHeaders() });
      if (!r.ok) throw new Error(await readError(r));
      const d = await r.json() as ShiftWhatsAppState;
      setData(d);
      if (initial) { setForm(d.config); setApproved(d.config.enabled); }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load WhatsApp settings");
    } finally { setLoading(false); setRefreshing(false); }
  }, []);

  useEffect(() => { load(true); }, [load]);

  const save = async () => {
    if (form.enabled && !approved) { toast({ title: "Confirm Meta approval before enabling", variant: "destructive" }); return; }
    if (form.enabled && !form.recipient.trim()) { toast({ title: "Recipient number is required", variant: "destructive" }); return; }
    setSaving(true);
    try {
      const r = await fetch(`${API}/api/shift-whatsapp`, {
        method: "PATCH", credentials: "include",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ ...form, recipient: form.recipient.trim() }),
      });
      if (!r.ok) throw new Error(await readError(r));
      toast({ title: "Shift WhatsApp settings saved" });
      await load(false);
    } catch (e) {
      toast({ title: e instanceof Error ? e.message : "Save failed", variant: "destructive" });
    } finally { setSaving(false); }
  };

  const retry = async (job: ShiftWhatsAppJob) => {
    if (!dupAck) return;
    setRetrying(true);
    try {
      const r = await fetch(`${API}/api/shift-whatsapp/${job.shiftId}/retry`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ confirmPossibleDuplicate: true }),
      });
      if (!r.ok) throw new Error(await readError(r));
      toast({ title: `Retry queued for shift #${job.shiftId}` });
      setConfirmId(null); setDupAck(false);
      await load(false);
    } catch (e) {
      toast({ title: e instanceof Error ? e.message : "Retry failed", variant: "destructive" });
    } finally { setRetrying(false); }
  };

  const header = (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <MessageCircle style={{ width: 15, height: 15, color: MU }} />
        <h2 style={{ fontWeight: 700, fontSize: 15, color: TP, margin: 0 }}>Shift Close WhatsApp</h2>
      </div>
      {data?.local && (
        <button data-testid="button-wa-refresh" onClick={() => load(false)} disabled={refreshing} style={BTN}>
          <RefreshCw style={{ width: 14, height: 14, animation: refreshing ? "spin 1s linear infinite" : "none" }} /> Refresh
        </button>
      )}
    </div>
  );

  return (
    <section style={GLOW} data-testid="section-shift-whatsapp">
      <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 16 }}>
        {header}
        <p style={{ fontSize: 12, color: MU, margin: 0, lineHeight: 1.5 }}>
          Sends a PDF copy of the printed Z-out to one number when a shift closes. WhatsApp delivery does not block closing or printing.
        </p>

        {loading ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {[0, 1, 2].map(i => <div key={i} className="animate-pulse" style={{ height: 36, borderRadius: 8, background: "rgba(255,255,255,0.05)" }} />)}
          </div>
        ) : error ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: 12, borderRadius: 10, background: "rgba(255,69,58,0.08)", border: "1px solid rgba(255,69,58,0.25)" }}>
            <span data-testid="text-wa-error" style={{ fontSize: 13, color: "#ffa5a1" }}>{error}</span>
            <button data-testid="button-wa-retry-load" onClick={() => load(true)} style={BTN}>Try again</button>
          </div>
        ) : data && !data.local ? (
          <div data-testid="text-wa-cloud" style={{ padding: 14, borderRadius: 10, background: "rgba(124,106,247,0.08)", border: "1px solid rgba(124,106,247,0.25)", fontSize: 13, color: TM, lineHeight: 1.5 }}>
            This is the cloud site. Shift WhatsApp is managed on the shop mini PC — open Settings there to change it.
          </div>
        ) : (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0,2fr) minmax(0,1fr)", gap: 14 }}>
              <div>
                <label htmlFor="wa-recipient" style={LBL}>Recipient (WhatsApp number)</label>
                <input id="wa-recipient" data-testid="input-wa-recipient" value={form.recipient} placeholder="e.g. 12845448088"
                  onChange={e => setForm(f => ({ ...f, recipient: e.target.value }))} style={INP} />
              </div>
              <div>
                <label style={LBL}>Language</label>
                <div style={{ display: "flex", gap: 6 }}>
                  {(["en", "en_US"] as const).map(l => (
                    <button key={l} data-testid={`button-wa-lang-${l}`} onClick={() => setForm(f => ({ ...f, language: l }))}
                      style={{ ...BTN, flex: 1, justifyContent: "center", padding: "8px 6px", ...(form.language === l ? { background: PUR, borderColor: PUR, color: "#fff" } : {}) }}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div style={{ fontSize: 12, color: MU }}>
              Template <span style={{ fontFamily: "ui-monospace, monospace", color: TM, background: "rgba(255,255,255,0.05)", padding: "2px 6px", borderRadius: 5 }}>{TEMPLATE}</span> (fixed)
            </div>

            <label style={{ display: "flex", alignItems: "flex-start", gap: 10, fontSize: 13, color: TM, cursor: "pointer" }}>
              <input type="checkbox" data-testid="checkbox-wa-approved" checked={approved}
                onChange={e => { setApproved(e.target.checked); if (!e.target.checked) setForm(f => ({ ...f, enabled: false })); }} style={{ marginTop: 3, accentColor: PUR }} />
              <span>Meta has approved the <b>{TEMPLATE}</b> template for this language.</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: approved ? TP : MU, cursor: approved ? "pointer" : "not-allowed", fontWeight: 600 }}>
              <input type="checkbox" data-testid="checkbox-wa-enabled" disabled={!approved} checked={form.enabled}
                onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} style={{ accentColor: GREEN }} />
              Send on shift close {!approved && <span style={{ fontWeight: 400, fontSize: 12 }}>(confirm approval first)</span>}
            </label>
            <p style={{ fontSize: 12, color: MU }}>
              Enabling also sends saved, waiting reports. Pending reports use the saved recipient and language.
              Accepted reports are not resent. If a connection breaks during sending, check WhatsApp before a manual retry.
            </p>

            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button data-testid="button-wa-save" onClick={save} disabled={saving}
                style={{ ...BTN, background: OR, border: "none", color: "#fff", fontWeight: 700, opacity: saving ? 0.6 : 1 }}>
                <Save style={{ width: 14, height: 14 }} /> {saving ? "Saving…" : "Save WhatsApp"}
              </button>
            </div>

            <div style={{ borderTop: `1px solid ${BORD}`, paddingTop: 14 }}>
              <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase", color: MU, margin: "0 0 10px" }}>Recent sends</p>
              {(data?.jobs.length ?? 0) === 0 ? (
                <p data-testid="text-wa-empty" style={{ fontSize: 13, color: MU, margin: 0 }}>No shift summaries sent yet. They appear here after the next close.</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {data!.jobs.map(job => {
                    const canRetry = job.state === "review" || job.state === "failed";
                    const c = stateColor(job.state);
                    return (
                      <div key={job.shiftId} data-testid={`row-wa-job-${job.shiftId}`} style={{ padding: "10px 12px", borderRadius: 10, background: "rgba(255,255,255,0.03)", border: `1px solid ${BORD}` }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 700, fontSize: 13, color: TP }}>Shift #{job.shiftId}</span>
                          <span style={{ fontSize: 11, fontWeight: 700, textTransform: "capitalize", color: c, background: `${c}1f`, padding: "2px 8px", borderRadius: 6 }}>{stateLabel(job.state)}</span>
                          <span style={{ fontSize: 11, color: MU }}>{job.attempts} attempt{job.attempts === 1 ? "" : "s"} · {new Date(job.updatedAt).toLocaleString()}</span>
                          {canRetry && confirmId !== job.shiftId && (
                            <button data-testid={`button-wa-retry-${job.shiftId}`} onClick={() => { setConfirmId(job.shiftId); setDupAck(false); }} style={{ ...BTN, marginLeft: "auto", padding: "4px 10px", fontSize: 12 }}>Retry</button>
                          )}
                        </div>
                        {job.message && <p style={{ fontSize: 12, color: TM, margin: "6px 0 0" }}>{job.message}</p>}
                        {confirmId === job.shiftId && (
                          <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "rgba(255,159,10,0.08)", border: "1px solid rgba(255,159,10,0.3)" }}>
                            <div style={{ display: "flex", gap: 8, fontSize: 12, color: TM, lineHeight: 1.5 }}>
                              <AlertTriangle style={{ width: 14, height: 14, color: AMBER, flexShrink: 0, marginTop: 2 }} />
                              The first attempt may already have reached WhatsApp. Retrying can send a duplicate report.
                            </div>
                            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: TP, margin: "8px 0", cursor: "pointer" }}>
                              <input type="checkbox" data-testid={`checkbox-wa-dup-${job.shiftId}`} checked={dupAck} onChange={e => setDupAck(e.target.checked)} style={{ accentColor: AMBER }} />
                              I accept a possible duplicate message
                            </label>
                            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                              <button onClick={() => { setConfirmId(null); setDupAck(false); }} style={{ ...BTN, padding: "4px 10px", fontSize: 12 }}>Cancel</button>
                              <button data-testid={`button-wa-confirm-retry-${job.shiftId}`} disabled={!dupAck || retrying} onClick={() => retry(job)}
                                style={{ ...BTN, padding: "4px 10px", fontSize: 12, background: AMBER, border: "none", color: "#1e1f38", fontWeight: 700, opacity: !dupAck || retrying ? 0.5 : 1 }}>
                                {retrying ? "Retrying…" : "Send again"}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
