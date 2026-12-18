import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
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
const diagnostics = [];
let headerViews;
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
  app.use("/api/mcp", (req, res, next) => {
    res.once("finish", () => {
      headerViews = ["accept", "mcp-protocol-version"].map((name) => [
        req.headers[name],
        req.rawHeaders.flatMap((key, i) =>
          i % 2 === 0 && key.toLowerCase() === name
            ? [req.rawHeaders[i + 1]]
            : [],
        ),
      ]);
    });
    next();
  });
  app.use(
    connector(
      { store, identity, owner, origin },
      async () => ({
        snapshot,
        received_at: now,
      }),
      (line) => diagnostics.push(line),
    ),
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
// Unlike fetch, node:http can actually omit Accept.
const standard = "application/json, text/event-stream";
const future = "2027-03-01";
async function probe(
  token,
  {
    verb = "POST",
    method = "tools/list",
    params = {},
    accept = standard,
    version,
    source,
    raw,
    agent = "widget-test",
  } = {},
) {
  const headers = { "Content-Type": "application/json", "User-Agent": agent };
  if (accept !== null) headers.Accept = accept;
  if (source !== undefined) headers.Origin = source;
  if (version !== undefined) headers["MCP-Protocol-Version"] = version;
  if (token) headers.Authorization = `Bearer ${token}`;
  const start = diagnostics.length;
  const response = await new Promise((resolve, reject) => {
    const r = httpRequest(
      base + "/api/mcp",
      { method: verb, headers },
      resolve,
    );
    r.on("error", reject);
    r.end(
      verb === "POST"
        ? (raw ??
            JSON.stringify({
              jsonrpc: "2.0",
              ...(method === "notifications/initialized" ? {} : { id: 1 }),
              method,
              params,
            }))
        : undefined,
    );
  });
  let body = "";
  for await (const chunk of response) body += chunk;
  assert.equal(diagnostics.length - start, 1);
  const line = diagnostics[start];
  assert.equal(line.split("\n").length, 2);
  if (token) assert.ok(!line.includes(token) && !line.includes(hash(token)));
  const log = JSON.parse(line);
  assert.equal(log.status, response.statusCode);
  assert.equal(log.httpMethod, verb);
  assert.equal(log.authorizationPresent, token ? "yes" : "no");
  if (response.statusCode === 200) {
    assert.match(response.headers["content-type"], /^application\/json/);
    assert.equal(log.rejectedBy, "none");
  }
  return { log, body, status: response.statusCode };
}

const acceptCases = [
  null,
  "*/*",
  "application/json",
  "application/json; charset=utf-8",
  standard,
];
const toolCases = [
  { method: "tools/list", version: future },
  {
    method: "tools/call",
    params: { name: "get_today_summary", arguments: {} },
    version: future,
  },
];
const origins = [undefined, origin, "https://claude.ai", "https://claude.com"];
const rejectedOrigins = [
  "null",
  "",
  "https://claude.com.evil.example",
  "http://claude.ai",
];
const initialize = {
  method: "initialize",
  version: future,
  params: {
    protocolVersion: future,
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};
const failures = [
  ...rejectedOrigins.map((source) => [{ source }, 403, "origin"]),
  [{ verb: "GET" }, 405, "method"],
  [{ verb: "DELETE" }, 405, "method"],
  [{ accept: "text/plain" }, 406, "accept"],
  [{ accept: "text/event-stream" }, 406, "accept"],
  [{ version: "2026-02-30" }, 400, "version"],
  [{ version: "not-a-date" }, 400, "version"],
  [{ method: "ping", version: future }, 400, "version"],
  [{ raw: "{bad-json" }, 400, "body"],
  [{ raw: "{}" }, 400, "body"],
];
test("widget POST compatibility preserves JSON and changes both header views", async () => {
  const { access_token: t } = await login();
  for (const accept of acceptCases) {
    for (const tool of toolCases) {
      const { status, log, body } = await probe(t, {
        ...tool,
        accept,
        source: "https://claude.com",
      });
      assert.equal(status, 200);
      assert.equal(log.rpcMethod, tool.method);
      assert.equal(log.accept, accept ?? "");
      assert.equal(log.protocolVersion, future);
      assert.equal(log.originHost, "claude.com");
      assert.deepEqual(headerViews, [
        [standard, [standard]],
        [undefined, []],
      ]);
      const { result } = JSON.parse(body);
      if (tool.method === "tools/list")
        assert.equal(result.tools[0].name, "get_today_summary");
      else assert.equal(result.structuredContent.netSales, snapshot.netSales);
    }
  }
  for (const source of origins) {
    assert.equal(
      (await probe(t, { source, version: "2025-11-25" })).status,
      200,
    );
    assert.deepEqual(headerViews[1], ["2025-11-25", ["2025-11-25"]]);
  }
  const init = await probe(t, initialize);
  assert.equal(init.status, 200);
  assert.equal(init.log.rpcMethod, "initialize");
  assert.deepEqual(headerViews[1], [future, [future]]);
  assert.equal(JSON.parse(init.body).result.protocolVersion, "2025-11-25");
  for (const method of ["ping", "notifications/initialized"]) {
    const r = await probe(t, { method });
    assert.equal(r.log.rpcMethod, method);
    assert.equal(r.status, method === "ping" ? 200 : 202);
  }
});
test("authenticated rejections report the failing check", async () => {
  const { access_token: t } = await login();
  for (const [options, status, reason] of failures) {
    const r = await probe(t, options);
    assert.equal(r.status, status);
    assert.equal(r.log.rejectedBy, reason);
    if (options.source === "null") assert.equal(r.log.originHost, "null");
  }
});
test("authentication precedes every compatibility change, body parse and rejection", async () => {
  const cases = [
    ...acceptCases.map((accept) => ({ accept })),
    ...toolCases,
    initialize,
    ...origins.map((source) => ({ source })),
    ...failures.map(([options]) => options),
    {
      version: future,
      accept: "application/json",
      source: "https://claude.com",
    },
  ];
  for (const token of [undefined, "mcp_a_" + random()]) {
    for (const options of cases) {
      const r = await probe(token, options);
      assert.equal(r.status, 401);
      assert.equal(r.log.rejectedBy, token ? "bad_token" : "no_token");
      assert.equal(r.log.rpcMethod, "other");
      assert.equal(
        headerViews[0][0],
        options.accept === null ? undefined : (options.accept ?? standard),
      );
      assert.equal(headerViews[1][0], options.version);
    }
  }
});
test("diagnostics allowlist fields, bound headers and mask reflected credentials", async () => {
  const { access_token: t, refresh_token: refreshValue } = await login();
  const marker = "DO_NOT_LOG";
  const { log } = await probe(t, {
    method: marker,
    params: { secret: marker },
    agent: "Widget\t" + "i ".repeat(90),
  });
  assert.equal(log.rpcMethod, "other");
  assert.equal(log.userAgent.length, 100);
  assert.ok(!log.userAgent.includes("\t"));
  assert.deepEqual(
    Object.keys(log).sort(),
    [
      "time",
      "httpMethod",
      "rpcMethod",
      "status",
      "rejectedBy",
      "authorizationPresent",
      "originHost",
      "accept",
      "protocolVersion",
      "userAgent",
    ].sort(),
  );
  await probe(t, {
    source: `https://${t}.example/${marker}`,
    agent: `Bearer ${t}`,
    accept: refreshValue,
    version: hash(t),
  });
  const text = diagnostics.join("");
  for (const value of [
    marker,
    t,
    refreshValue,
    hash(t),
    "mcp_a_",
    "mcp_r_",
    "netSales",
    "get_today_summary",
  ]) {
    assert.ok(!text.includes(value));
  }
});
test("sign-in throttling", async () => {
  let r;
  for (let i = 0; i < 13; i++) r = await request("/api/claude/authorize");
  assert.equal(r.status, 429);
});
