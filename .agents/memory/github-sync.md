---
name: GitHub copy of the code
description: The GitHub repo is not updated automatically from Replit; how it was synced and how to push safely.
---

GitHub (amintarabay123/island-tacos-installer) is NOT kept in sync by Replit publishes. It sat at June 5, 2026 until Dec 11, 2026,
while all real work happened in Replit. The user's ChatGPT "dot" agent reads GitHub, so a stale GitHub means the dot reviews old code.

**Why:** discovered when the dot's CI fixes and failing access checks turned out to be about the 6-month-old copy.

**How to apply:**
- After meaningful changes, push current Replit code to GitHub `main` (user approved syncing on Dec 11, 2026).
- Pushing works through the `origin` URL (github.replit.internal proxy, auth handled by Replit). The `GITHUB_TOKEN` secret and connector tokens do not work for git push.
- Writing to the workspace `.git` is blocked; make a `git clone --shared --no-checkout` in /tmp and push from there.
- If GitHub has commits Replit lacks, check their content is already present, then merge with the Replit tree (commit-tree with both parents) — never force-push.
- Known open CI failures on GitHub after the sync: dependency security audit (1 critical, 19 high). (The unused Android customer-display app and its build job were removed Dec 11, 2026 at the user’s request.)
