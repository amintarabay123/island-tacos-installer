import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { once } from "node:events";
import express from "express";
import pg from "pg";

// Resolve extensionless TypeScript imports under Node 24 without a build or production app startup.
registerHooks({
  resolve(id, ctx, next) {
    if (
      ctx.parentURL?.endsWith(".ts") &&
      id.startsWith(".") &&
      !id.endsWith(".ts")
    )
      return next(id + ".ts", ctx);
    return next(id, ctx);
  },
});
const { Store, hash, random, schema } = await import("../src/mcp/store.ts");
const { connector } = await import("../src/mcp/server.ts");
const { verifyTokenFromString } = await import("../src/lib/auth-token.ts");
const { bviDay } = await import("../src/lib/shop-reporting-policy.ts");
const origin = "https://shop.example",
  owner = "owner",
  redirect_uri = "https://claude.ai/api/mcp/auth_callback";
const resource = origin + "/api/mcp";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
// Pin every operation to one isolated connection with only temporary tables visible.
const store = new Store({
  query: (...args) => db.query(...args),
  connect: async () => ({
    query: (...args) => db.query(...args),
    release() {},
  }),
});
let base,
  server,
  subject = owner;
const now = new Date();
const identity = {
  login: async (callback, state) => `https://login.example/?state=${state}`,
  subject: async () => subject,
};
const snapshot = {
  businessDay: bviDay(now).day,
  netSales: 12.5,
  orderCount: 3,
  paidOrders: 2,
  activeOrders: [
    { status: "ready", openedAt: now.toISOString(), ticket: 99, total: 12.5 },
  ],
  shift: { expectedCash: 50 },
};
before(async () => {
  await db.connect();
  await db.query("SET search_path TO pg_temp");
  await db.query(schema.replace("CREATE TABLE", "CREATE TEMP TABLE"));
  const app = express();
  app.use(
    connector({ store, identity, owner, origin }, async () => ({
      snapshot,
      received_at: now,
    })),
  );
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server?.close();
  await db.end();
});
const request = (path, init = {}) =>
  fetch(base + path, { redirect: "manual", ...init });
const post = (path, data, headers = {}) =>
  request(path, { method: "POST", body: new URLSearchParams(data), headers });
const register = (uri = redirect_uri) =>
  request("/api/claude/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [uri],
      token_endpoint_auth_method: "none",
    }),
  });
const rpc = (token, method = "tools/list", params = {}) =>
  request("/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
async function login(who = owner) {
  const reg = await register();
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  const code_verifier = random();
  const auth = await request(
    "/api/claude/authorize?" +
      new URLSearchParams({
        client_id,
        redirect_uri,
        resource,
        code_challenge: hash(code_verifier),
        code_challenge_method: "S256",
        state: "abc",
        response_type: "code",
      }),
  );
  assert.equal(auth.status, 302);
  const cookie = auth.headers.get("set-cookie").split(";")[0];
  const state = new URL(auth.headers.get("location")).searchParams.get("state");
  subject = who;
  const response = await request(
    `/api/claude/callback?state=${state}&code=test`,
    { headers: { cookie } },
  );
  if (who !== owner) {
    assert.equal(response.status, 403);
    return;
  }
  assert.equal(response.status, 200);
  const csrf = (await response.text()).match(/name="csrf" value="([\w-]+)"/)[1];
  const consent = await post(
    "/api/claude/consent",
    { decision: "allow", csrf },
    { cookie, origin },
  );
  assert.equal(consent.status, 303);
  const url = new URL(consent.headers.get("location"));
  assert.equal(url.origin + url.pathname, redirect_uri);
  const code = url.searchParams.get("code");
  const fields = {
    client_id,
    code,
    code_verifier,
    grant_type: "authorization_code",
    redirect_uri,
    resource,
  };
  assert.equal(
    (await post("/api/claude/token", { ...fields, code_verifier: random() }))
      .status,
    400,
  );
  const pair = await post("/api/claude/token", fields);
  assert.equal(pair.status, 200);
  assert.equal((await post("/api/claude/token", fields)).status, 400);
  return { client_id, ...(await pair.json()) };
}
const refresh = ({ client_id, refresh_token }) =>
  post("/api/claude/token", {
    client_id,
    refresh_token,
    grant_type: "refresh_token",
  });
test("unauthorized discovery challenge and fixed Claude redirect", async () => {
  const r = await request("/api/mcp");
  assert.equal(r.status, 401);
  assert.match(r.headers.get("www-authenticate"), /resource_metadata/);
  assert.equal((await rpc("invalid")).status, 401);
  assert.equal((await register("https://not-claude.example")).status, 400);
  assert.equal(
    (
      await (
        await request("/.well-known/oauth-protected-resource/api/mcp")
      ).json()
    ).resource,
    resource,
  );
  assert.deepEqual(
    (await (await request("/.well-known/oauth-authorization-server")).json())
      .code_challenge_methods_supported,
    ["S256"],
  );
});
test("wrong account cannot authorize", () => login("staff"));
test("owner gets exactly one read-only tool, no admin session, no raw tokens stored", async () => {
  const pair = await login();
  const t = pair.access_token;
  assert.equal(await store.allowed(t, "someone-else", resource), false);
  assert.equal(await store.allowed(t, owner, origin + "/api/admin"), false);
  assert.equal(verifyTokenFromString(t), null);
  assert.equal((await rpc(pair.refresh_token)).status, 401);
  const stored = JSON.stringify(
    (await db.query("SELECT * FROM claude_summary_auth")).rows,
  );
  assert.ok(!stored.includes(t) && !stored.includes(pair.refresh_token));
  const init = await (
    await rpc(t, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "connector-test", version: "1" },
    })
  ).json();
  assert.ok(init.result.capabilities.tools);
  const listed = await (await rpc(t)).json();
  assert.equal(listed.result.tools.length, 1);
  const [tool] = listed.result.tools;
  assert.equal(tool.name, "get_today_summary");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.deepEqual(tool.inputSchema.properties, {});
  const call = await (
    await rpc(t, "tools/call", { name: tool.name, arguments: {} })
  ).json();
  const expected = {
    businessDate: snapshot.businessDay,
    lastSynced: now.toISOString(),
    orders: 3,
    paidOrders: 2,
    netSales: 12.5,
    active: { pending: 0, confirmed: 0, preparing: 0, ready: 1 },
  };
  assert.deepEqual(call.result.structuredContent, expected);
  assert.deepEqual(JSON.parse(call.result.content[0].text), expected);
  const bad = await (
    await rpc(t, "tools/call", {
      name: tool.name,
      arguments: { date: "other" },
    })
  ).json();
  assert.ok(bad.error || bad.result.isError);
});
test("expired token denied, rotation replaces both tokens, reuse invalidates family", async () => {
  const pair = await login();
  await db.query(
    "UPDATE claude_summary_auth SET expires_at=now() WHERE kind='access'",
  );
  assert.equal((await rpc(pair.access_token)).status, 401);
  const next = await (await refresh(pair)).json();
  assert.ok(next.refresh_token !== pair.refresh_token);
  assert.equal((await rpc(next.access_token)).status, 200);
  assert.equal((await (await refresh(pair)).json()).error, "invalid_grant");
  assert.equal((await rpc(next.access_token)).status, 401);
});
test("revocation invalidates access and refresh", async () => {
  const pair = await login();
  await store.revoke();
  assert.equal((await rpc(pair.access_token)).status, 401);
  assert.equal((await refresh(pair)).status, 400);
});
test("sign-in throttling", async () => {
  let r;
  for (let i = 0; i < 13; i++) r = await request("/api/claude/authorize");
  assert.equal(r.status, 429);
});
