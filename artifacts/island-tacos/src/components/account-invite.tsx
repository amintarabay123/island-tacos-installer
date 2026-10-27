import { useState } from "react";
import { useUser } from "@clerk/react";
import { History, Repeat, Receipt, X, ArrowRight } from "lucide-react";

const CARD = "#1e1f38";
const TP = "#e8eaf6";
const TM = "#b0b8d8";
const MU = "#7077a1";
const OR = "#ff6b00";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
const DISMISS_KEY = "it_account_invite_dismissed";

function safeCode(code: string): string {
  return /^[A-Z0-9-]{1,32}$/i.test(code) ? code : "";
}

export function AccountInvite({ code }: { code: string }) {
  // Local installations can run without a Clerk provider.
  if (!import.meta.env.VITE_CLERK_PUBLISHABLE_KEY) return null;
  return <SignedOutAccountInvite code={code} />;
}

function SignedOutAccountInvite({ code }: { code: string }) {
  const { isLoaded, isSignedIn } = useUser();
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
  });

  const c = safeCode(code);
  if (!isLoaded || isSignedIn || dismissed || !c) return null;

  const returnTo = `${basePath}/track?code=${encodeURIComponent(c)}`;
  const href = `${basePath}/sign-up?redirect_url=${encodeURIComponent(returnTo)}`;

  const dismiss = () => {
    try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* ignore */ }
    setDismissed(true);
  };

  const perks = [
    { icon: History, text: "See your order history in one place" },
    { icon: Receipt, text: "Open past order details anytime" },
    { icon: Repeat, text: "Your usual, learned from repeat orders" },
  ];

  return (
    <section
      data-testid="card-account-invite"
      aria-label="Create an account"
      style={{
        position: "relative", width: "100%", textAlign: "left", borderRadius: 16,
        background: `linear-gradient(160deg, rgba(255,107,0,0.09), rgba(255,255,255,0.01) 55%), ${CARD}`,
        border: "1px solid rgba(255,107,0,0.18)", padding: "18px 18px 16px", marginTop: 8,
        boxSizing: "border-box",
      }}
    >
      <button
        type="button" onClick={dismiss} aria-label="Dismiss" data-testid="button-dismiss-account-invite"
        style={{
          position: "absolute", top: 8, right: 8, width: 32, height: 32, borderRadius: 999,
          border: "none", background: "transparent", color: MU, cursor: "pointer",
          display: "flex", alignItems: "center", justifyContent: "center",
        }}
      >
        <X style={{ width: 16, height: 16 }} />
      </button>

      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: OR, margin: "0 0 6px" }}>
        Optional
      </p>
      <h2 style={{ fontSize: 17, fontWeight: 800, color: TP, margin: "0 32px 6px 0", lineHeight: 1.3 }}>
        Keep track of your Island Tacos orders
      </h2>
      <p style={{ fontSize: 13, color: TM, margin: "0 0 14px", lineHeight: 1.55 }}>
        Guest ordering always works. A free account keeps past orders handy and learns your usual after repeat visits.
      </p>

      <ul style={{ listStyle: "none", padding: 0, margin: "0 0 14px", display: "flex", flexDirection: "column", gap: 8 }}>
        {perks.map(({ icon: Icon, text }) => (
          <li key={text} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: TP }}>
            <span style={{ width: 26, height: 26, borderRadius: 8, background: "rgba(255,107,0,0.12)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Icon style={{ width: 14, height: 14, color: OR }} />
            </span>
            {text}
          </li>
        ))}
      </ul>

      <p style={{ fontSize: 12, color: MU, margin: "0 0 14px", lineHeight: 1.5 }}>
        For orders placed with an email address, use that same email to find them in your account.
      </p>

      <a
        href={href} data-testid="link-account-invite-signup"
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 8, width: "100%",
          padding: "11px 18px", borderRadius: 999, border: "1px solid rgba(255,107,0,0.45)",
          color: OR, fontSize: 14, fontWeight: 700, textDecoration: "none", boxSizing: "border-box",
          background: "rgba(255,107,0,0.06)",
        }}
      >
        Create a free account <ArrowRight style={{ width: 16, height: 16 }} />
      </a>
      <p style={{ fontSize: 11, color: MU, margin: "10px 0 0", textAlign: "center" }}>
        You'll come right back to this order.
      </p>
    </section>
  );
}
