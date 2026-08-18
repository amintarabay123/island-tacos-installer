---
name: Cedar Cafe tenant setup
description: How Cedar Cafe is wired as the second tenant in this monorepo — routing, DB, store profile, and deployment architecture.
---

## Ownership context

**Island Tacos and Cedar Cafe are both the user's personal businesses — NOT SaaS tenants.**
The SaaS product (Netaurant) is a future separate repo. Never conflate these two businesses with multi-tenant SaaS architecture.

## Deployment architecture (decided Jun 2026)

- **One GitHub repo, two Replit projects, two domains.**
- This Replit (Island Tacos) → deploys `artifacts/island-tacos` + `artifacts/api-server` → `orders.islandtacosbvi.com`
- Cedar Cafe Replit (separate project) → deploys `artifacts/cedar-cafe` + `artifacts/cedar-api` → `cedarcafebvi.com`

**Cedar is CLOUD-ONLY — no mini-PC / local install (confirmed Jul 2026).** Unlike Island Tacos (cloud + in-shop mini PC), Cedar runs entirely on its cloud deployment. There is no UPDATE.bat step for Cedar. Implication: the cloud↔local sync loop (`startOnlineOrdersSync`, only active when `SYNC_TARGET_URL`/`SYNC_SECRET` are set) NEVER runs for Cedar — cedar-api logs "Online orders sync disabled". Any bug that lives in that sync path cannot occur for Cedar; cedar-api parity edits to `online-orders-sync.ts` are harmless future-proofing, not fixes Cedar needs.
- Cedar Cafe Replit pulls from branch `replit/cedar-cafe-tenant` on the same GitHub repo.
- Code is maintained here (Island Tacos Replit) and pushed to the branch; the Cedar Cafe Replit pulls updates.

**CRITICAL — Cedar Cafe Replit publish:** When publishing from the Cedar Cafe Replit project, `artifacts/island-tacos` and `artifacts/api-server` MUST be removed from that project's artifact system (delete their `artifact.toml` files and workflow entries). If they remain, Replit will deploy Island Tacos to `cedarcafebvi.com/` alongside Cedar Cafe — wrong branding on the wrong domain. The source code files can stay; only the artifact registration needs removal.

## Artifacts in this monorepo

**Artifacts**: `artifacts/cedar-cafe/` (frontend, port 18185, path `/cedar`) and `artifacts/cedar-api/` (API, port 8181, path `/cedar-api`).

## API routing

The Vite client calls `/api/…` by default. `setBaseUrl("/cedar-api")` in `artifacts/cedar-cafe/src/main.tsx` prepends `/cedar-api`, making calls go to `/cedar-api/api/store-settings` etc. The cedar-api server mounts the router at `/api`, `/cedar-api`, and `/cedar-api/api` — all three mounts live in `artifacts/cedar-api/src/app.ts`.

## STORE_PROFILE_ID

`store-settings.ts` supports a `STORE_PROFILE_ID` env var. When set, it selects that specific row from `store_profile` instead of defaulting to `ORDER BY id LIMIT 1`. Cedar-api sets `STORE_PROFILE_ID=2` in its `artifact.toml [services.env]`.

## DB layout (dev)

Cedar-api uses a dedicated local dev DB (its `DATABASE_URL` is set in `artifact.toml [services.env]` — read the actual value from there, never hardcode credentials). The shared Replit Postgres has Island Tacos at id=1 and Cedar Cafe at id=2. The dedicated Cedar dev DB has Cedar Cafe at BOTH id=1 (old boot before STORE_PROFILE_ID was introduced) and id=2 (current active row per STORE_PROFILE_ID=2).

**Why:** Because the dev environment uses a dedicated DB per tenant, but the cloud deployment shares a single Replit Postgres. STORE_PROFILE_ID allows the same code to work in both topologies.

**How to apply:** When seeding Cedar Cafe data: connect to the dev DB using the `DATABASE_URL` from cedar-api's `artifact.toml [services.env]` (via `psql "$DATABASE_URL"`), and use `executeSql()` for the shared Replit Postgres. Both need Cedar Cafe data at their respective STORE_PROFILE_ID-targeted row.

## Dev workflow rebuild requirement

Cedar-api's dev script runs `node ./dist/index.mjs` (pre-built). Changes to `src/` require `pnpm --filter @workspace/cedar-api run build` before restart_workflow takes effect.

## Self-seed env vars

`STORE_NAME`, `STORE_PHONE`, `STORE_EMAIL`, `STORE_ADDRESS`, `STORE_TIMEZONE` in `[services.env]` let the self-heal logic create a valid row if the DB is empty. Without them, self-seed creates "My Restaurant" with empty fields.

## Pushing to the cedar branch (`replit/cedar-cafe-tenant`)

The branch has its own Cedar-Replit-specific commits (serve at `/`, hardcoded `/cedar-api` API prefixes, start-prod.sh, island artifacts removed). **Never force-push main-line HEAD over it** — merge into it instead, keeping the branch's `/cedar-api/api/...` fetch prefixes when resolving conflicts in cedar files.

Direct `git push` may fail: the `GITHUB_TOKEN` secret can go stale, and the GitHub connection withholds raw credentials from the sandbox (settings = {}). Working path: `conn.proxyFetch` against the GitHub Git Data API (create blobs → tree with base_tree → commit with parent = remote tip → PATCH the ref). Local merge commits can't be a parent (SHA doesn't exist remotely) — create a single squashed commit on top of the remote tip. Also: a stale `.git/refs/remotes/origin/replit/cedar-cafe-tenant.lock` file can block fetching the branch; delete it.
