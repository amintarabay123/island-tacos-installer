---
name: Watchdog must never restart itself
description: Monitor auto-repair on the mini PC must target only the API app, never the whole PM2 ecosystem config.
---

**Rule:** Any auto-repair or manual-repair command that restarts the API process must use `pm2 startOrRestart local-install/ecosystem.config.cjs --only island-tacos --update-env` — never a bare restart of the ecosystem config.

**Why:** The ecosystem config contains BOTH the API app and the monitor watchdog. A bare config restart kills the watchdog mid-repair: its in-memory failure counters reset on every boot, so the 3-consecutive-fail escalation (WhatsApp/SMS alert) never fires, and PM2 eventually marks the monitor "errored" and stops it — silent outage with zero alerts (June 2026 incident: repeating BOOT/FAIL event-log pattern with fresh PIDs is the signature).

**How to apply:** When adding any new repair/restart path (monitor, admin repair routes, scripts), restart only the named app. Keep the watchdog's `max_restarts` high (50) — if PM2 gives up on the watchdog, nobody alerts the owner. `startOrRestart --only <name> --update-env` re-runs the config's loadEnv (picks up .env changes) and works from the "errored" state.

**Related rule (memory limit):** `max_memory_restart` for the monitor must be well above Node 24's idle RSS (~64–80MB). 64M caused PM2 to memory-kill a healthy monitor every ~1 min (July 2026 boot-loop: repeating "Monitor process started" events with green statuses). Now 256M. Same trap applies to any small helper process under PM2.

**Related rule (restart coordination):** A transient PM2 `stopped` status is not proof of an application crash. Check the PM2 daemon log before diagnosing it; the watchdog can intervene during PM2's own memory-triggered restart.

**Why:** Shop logs reviewed on 2026-10-17 explicitly showed repeated API memory-limit restarts followed by a second restart a few seconds later, coinciding with watchdog repairs. The memory trigger was confirmed; the second restart was consistent with competing repair mechanisms, not proof of a separate crash.

**How to apply:** Distinguish the restart trigger from the reason memory grows. Investigate memory usage and coordinate recovery grace periods rather than blindly increasing memory limits or treating every recovery event as a root-cause fix.

**Related rule (status-query failures):** An unavailable PM2 status query is not proof of an API outage; preserve the warning without restarting solely for that failure when the independent HTTP check responds.

**Why:** Correlated shop monitor and PM2 logs showed repeated status-command failures immediately triggering API restarts, without corresponding HTTP failures. Earlier memory-limit restarts were a separate pattern; do not assume that earlier cause explains later incidents.

**How to apply:** Distinguish unknown process status from a confirmed stopped process. Log safe command metadata, never raw jlist output (it includes environment secrets). Keep actual HTTP-failure recovery intact. This narrow safeguard does not implement startup grace periods or shared restart cooldowns.

**Related rule (offline resilience):** frontends must never load fonts (or any render-blocking resource) from external CDNs — a Google Fonts link caused a blank white screen on the mini PC when shop internet was down. Fonts are self-hosted woff2 in each app's `src/fonts/` with `@font-face` in CSS (Vite rebases relative urls per base path; don't use %BASE_URL% in index.html — it doesn't get a trailing slash for sub-path apps like /cedar).
