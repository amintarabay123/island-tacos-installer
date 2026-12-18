import express, { Router, type IRouter, type Response } from "express";
import cookieParser from "cookie-parser";
import { z } from "zod";
import { hash, random, type Flow, type Store } from "./store";
import type { replitIdentity } from "./identity";

const redirect = "https://claude.ai/api/mcp/auth_callback";
const cookie = "__Host-summary-login";
const options = {
  secure: true,
  httpOnly: true,
  sameSite: "lax",
  path: "/",
} as const;
const clientId = z.string().regex(/^[\w-]{43}$/);
const scope = z
  .string()
  .max(100)
  .refine(
    (v) =>
      v
        .split(" ")
        .every((s) => s === "summary:read" || s === "offline_access") &&
      v.split(" ").includes("summary:read"),
  )
  .optional();
const registration = z.object({
  redirect_uris: z.tuple([z.literal(redirect)]),
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z
    .array(z.enum(["authorization_code", "refresh_token"]))
    .optional(),
  response_types: z.array(z.literal("code")).optional(),
  scope,
});
const authorize = z.object({
  client_id: clientId,
  redirect_uri: z.literal(redirect),
  response_type: z.literal("code"),
  scope,
  state: z.string().min(1).max(2048),
  code_challenge: clientId,
  code_challenge_method: z.literal("S256"),
});
const exchange = z.discriminatedUnion("grant_type", [
  z.object({
    grant_type: z.literal("authorization_code"),
    client_id: clientId,
    redirect_uri: z.literal(redirect),
    code: clientId,
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    scope,
  }),
  z.object({
    grant_type: z.literal("refresh_token"),
    client_id: clientId,
    refresh_token: z.string().min(1).max(256),
    scope,
  }),
]);
function fail(res: Response, error = "invalid_request", status = 400) {
  res.status(status).json({ error });
}
export type Config = {
  origin: string;
  owner: string;
  store: Store;
  identity: ReturnType<typeof replitIdentity>;
};

export function oauth({ origin, owner, store, identity }: Config): IRouter {
  const router = Router();
  const resource = origin + "/api/mcp",
    callback = origin + "/api/claude/callback";
  router.use(
    express.json({ limit: "12kb" }),
    express.urlencoded({ extended: false, limit: "12kb" }),
    cookieParser(),
  );
  router.use(async (req, res, next) => {
    if (!owner || !origin) return fail(res, "temporarily_unavailable", 503);
    if (req.body?.resource !== undefined && req.body.resource !== resource)
      return fail(res, "invalid_target");
    const action = req.path.toLowerCase().replace(/\/$/, "");
    if (
      !["/register", "/authorize", "/consent", "/callback", "/token"].includes(
        action,
      )
    )
      return fail(res);
    const limit = action === "/token" ? 120 : action === "/register" ? 20 : 12;
    // The global ceiling remains enforced even on deployments with many proxy hops.
    const ip =
      req.get("x-forwarded-for")?.split(",").pop()?.trim() ||
      req.socket.remoteAddress;
    const ok = await store.write(
      async (tx) =>
        (await tx.limit("global:" + action, limit * 5)) &&
        (await tx.limit(`${ip}:${action}`, limit)),
    );
    if (!ok) return fail(res, "temporarily_unavailable", 429);
    next();
  });
  router.post("/register", async (req, res) => {
    if (!registration.safeParse(req.body).success)
      return fail(res, "invalid_client_metadata");
    const client_id = random();
    await store.write((tx) =>
      tx.put("client", client_id, { resource }, 365 * 86400),
    );
    res
      .status(201)
      .json({
        client_id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: "summary:read",
      });
  });
  router.get("/authorize", async (req, res) => {
    const parsed = authorize.safeParse(req.query);
    if (!parsed.success) return fail(res);
    if (req.query.resource !== undefined && req.query.resource !== resource)
      return fail(res, "invalid_target");
    const input = parsed.data;
    const state = random(),
      verifier = random(),
      nonce = random();
    const ok = await store.write(async (tx) => {
      const record = await tx.get<{ resource: string }>(
        "client",
        input.client_id,
      );
      if (record?.resource !== resource) return false;
      const flow: Flow = {
        client: input.client_id,
        challenge: input.code_challenge,
        state: input.state,
        owner,
        resource,
        nonce,
        binding: hash(verifier),
      };
      await tx.put("login", state, flow, 600);
      return true;
    });
    if (!ok) return fail(res, "invalid_client");
    const url = await identity.login(callback, state, nonce, verifier);
    res.cookie(cookie, verifier, { ...options, maxAge: 600000 }).redirect(url);
  });
  router.get("/callback", async (req, res) => {
    const state = req.query.state,
      verifier = req.cookies[cookie];
    if (
      typeof state !== "string" ||
      typeof verifier !== "string" ||
      typeof req.query.code !== "string"
    )
      return fail(res);
    const flow = await store.write((tx) => tx.get<Flow>("login", state));
    if (
      !flow ||
      flow.binding !== hash(verifier) ||
      flow.owner !== owner ||
      flow.resource !== resource
    )
      return fail(res);
    const url = new URL(callback);
    url.search = new URL(req.originalUrl, origin).search;
    const subject = await identity.subject(url, state, flow.nonce, verifier);
    const csrf = random();
    const approved = await store.write(async (tx) => {
      // Recheck after network round trip: revoke invalidates pending logins too.
      if (!(await tx.get("login", state))) return false;
      await tx.remove("login", state);
      if (!subject || subject !== owner) return false;
      await tx.put("consent", csrf, flow, 180);
      return true;
    });
    if (!approved) return fail(res, "access_denied", 403);
    res.type("html")
      .send(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shop live access</title>
      <style>body{font:17px/1.5 system-ui;color:#1f2346;background:#f6f6fc;padding:8vw}main{max-width:28rem;margin:auto;padding:2rem;background:white;border-radius:1rem}h1{font-size:1.5rem}button{font:inherit;padding:.6rem 1rem;border:0;border-radius:.6rem;cursor:pointer}button:first-of-type{color:white;background:#4842ad}</style>
      <main><h1>Allow Claude to read Shop live?</h1><p>Share today’s order counts, net sales and last sync time. No individual orders or customer details. Claude cannot make changes.</p><p>Only approve if you started this connection in your Claude account. You can revoke it from the admin dashboard.</p>
      <form method="post" action="/api/claude/consent"><input type="hidden" name="csrf" value="${csrf}"><button name="decision" value="allow">Allow access</button> <button name="decision" value="deny">Cancel</button></form></main></html>`);
  });
  router.post("/consent", async (req, res) => {
    const csrf = req.body?.csrf,
      verifier = req.cookies[cookie];
    if (
      req.get("origin") !== origin ||
      typeof csrf !== "string" ||
      typeof verifier !== "string"
    )
      return fail(res, "access_denied", 403);
    const code = random(),
      allow = req.body.decision === "allow";
    const state = await store.write(async (tx) => {
      const flow = await tx.get<Flow>("consent", csrf);
      if (
        !flow ||
        flow.binding !== hash(verifier) ||
        flow.owner !== owner ||
        flow.resource !== resource
      )
        return;
      await tx.remove("consent", csrf);
      if (allow) await tx.put("code", code, flow, 90);
      return flow.state;
    });
    if (!state) return fail(res, "access_denied", 403);
    const url = new URL(redirect);
    url.searchParams.set("state", state);
    url.searchParams.set(
      allow ? "code" : "error",
      allow ? code : "access_denied",
    );
    res.clearCookie(cookie, options).redirect(303, url.href);
  });
  router.post("/token", async (req, res) => {
    if (!req.is("application/x-www-form-urlencoded")) return fail(res);
    const parsed = exchange.safeParse(req.body);
    if (!parsed.success) return fail(res);
    const p = parsed.data,
      client = p.client_id;
    const pair = await store.write(async (tx) => {
      if (p.grant_type === "refresh_token") {
        const result = await tx.rotate(
          p.refresh_token,
          client,
          owner,
          resource,
        );
        if (!result) await tx.invalidateReplay(p.refresh_token, client);
        return result;
      }
      const flow = await tx.get<Flow>("code", p.code);
      if (
        !flow ||
        flow.owner !== owner ||
        flow.resource !== resource ||
        flow.client !== client ||
        hash(p.code_verifier) !== flow.challenge
      )
        return;
      await tx.remove("code", p.code);
      return tx.issue({ client, owner, resource, family: random() });
    });
    if (!pair) return fail(res, "invalid_grant");
    res.json(pair);
  });
  return router;
}
