# Private Shop live connector

For the hosted Claude apps (web, desktop and mobile), not Claude Code loopback clients. The only tool is `get_today_summary`, with no parameters. The response is today's BVI counts, net sales after refunds and receipt time. Null `lastSynced` means the shop hasn't synced today. The old widget HTTP routes are not served.

## Configuration before release

- The cloud API needs `MCP_OWNER_REPLIT_ID`: the exact immutable subject (`sub`) of the owner's Replit Auth account. Configure it privately in production, not a username, email, staff PIN, project ID or Claude ID. Verify this independently; never automatically trust the first login. Without this setting, the Replit app ID or the Shop live receiver role, access stays disabled. Keep the mini PC on its existing sender role.
- `MCP_ORIGIN` in the production API configuration must match the public HTTPS ordering origin with no trailing slash. The Replit Auth callback is `/api/claude/callback` on that origin. Verify this callback with the identity provider before connecting. Discovery requires the two `/.well-known/oauth-*` routes in the API artifact.
- After an approved release add the URL ending in `/api/mcp` to Claude as a custom connector. Leave client credentials blank for dynamic registration. Start only from your own Claude account, sign in to your owner account and approve the summary-only permission. OAuth identifies the consenting Replit owner, not the identity of the Claude account. Never share a connection or authorization link.
- On the cloud admin dashboard, open Shop live, select **Revoke Claude access**, then **Confirm revocation**. This revokes every connection and pending approval. It does not delete already shared summaries from Claude. Sign in again to reconnect.

The dedicated PostgreSQL table is initialized lazily. Access lasts 15 minutes; a rotating refresh token expires after 30 days without refresh. Reusing a spent refresh token revokes that grant family. Access codes and credentials are stored as SHA-256 digests; expired records are rejected at read time and removed during writes. The hosted Claude callback is fixed; the owner sign-in uses a separate PKCE exchange, browser-bound state and nonce, and signed ID token verification. Neither PIN sessions nor customer accounts grant MCP access.

Run `node --test artifacts/api-server/test/{shop-reporting,claude}.test.mjs` with Node 24 and a development PostgreSQL database. The connector tests use a temporary table, short-lived local HTTP listener and a simulated identity provider, never live Claude or owner credentials.
