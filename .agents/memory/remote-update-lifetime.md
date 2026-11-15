---
name: Remote update lifetime
description: Why remote POS updates need an independent Windows task and explicit results.
---

Remote updating must run outside the API/monitor process tree and use the same latest production updater as the manual BAT.

**Why:** The updater stops both the API and watchdog. A reachable API, or an accepted launch request, is not proof that installation succeeded.

**How to apply:** Use the fixed Windows task, retain result records across API restarts, and require a terminal updater result before calling an update successful. Do not replace this with health-only polling or blind retries.

Task setup deliberately uses the POS owner's signed-in Windows session and PM2 environment, rather than storing a Windows password or running under SYSTEM.

**Why:** PM2 process ownership is account/environment-specific. A different account can control a different PM2 instance.

**How to apply:** Verify account and PM2 ownership during one-time local setup. The signed-in requirement is intentional; logged-out operation requires a separately designed installation approach.

The user says: "I always use update.bat" for mini PC updates.

**Why:** This is the user's stated update practice, not proof of a fresh installation or credential refresh.

**How to apply:** Do not assume a reinstall or cloud configuration download occurred when the user reports updating the mini PC.
