import express, {
  Router,
  type ErrorRequestHandler,
  type IRouter,
  type Request,
} from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  adminWidgetSummary,
  type ShopReport,
} from "../lib/shop-reporting-policy";
import { oauth, type Config } from "./oauth";

type Snapshot = () => Promise<
  { snapshot: ShopReport; received_at: Date } | undefined
>;
const rpcNames = new Set([
  "initialize",
  "notifications/initialized",
  "ping",
  "tools/list",
  "tools/call",
]);
const allowedAccept = "application/json, text/event-stream";

// Express and the SDK's Node-to-Web adapter consult different header views.
function replaceHeader(req: Request, key: string, value?: string) {
  for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
    if (req.rawHeaders[i].toLowerCase() === key) req.rawHeaders.splice(i, 2);
  }
  if (value === undefined) delete req.headers[key];
  else {
    req.headers[key] = value;
    req.rawHeaders.push(key, value);
  }
}

function normalizePost(req: Request) {
  const accept = req.get("accept");
  if (
    accept === undefined ||
    accept
      .split(",")
      .every(
        (part) =>
          /^(?:application\/json|\*\/\*)\s*(?:;|$)/i.test(part.trim()) &&
          !/;\s*q\s*=\s*0(?:\.0*)?\s*(?:;|$)/i.test(part),
      )
  )
    replaceHeader(req, "accept", allowedAccept);

  const version = req.get("mcp-protocol-version");
  if (
    (req.body?.method === "tools/list" || req.body?.method === "tools/call") &&
    version &&
    !SUPPORTED_PROTOCOL_VERSIONS.includes(version) &&
    z.iso.date().safeParse(version).success
  )
    replaceHeader(req, "mcp-protocol-version");
}

function originHost(origin: string | undefined) {
  if (origin === undefined) return "";
  if (origin === "null") return "null";
  try {
    return new URL(origin).host || "invalid";
  } catch {
    return "invalid";
  }
}

function diagnosticHeaders(req: Request) {
  const auth = req.get("authorization");
  // Never serialize request objects. Mask reflected credentials before truncation,
  // including opaque SHA-256 base64url values, even in an unrelated header.
  const credential = auth?.trim().split(/\s+/).at(-1);
  function clean(input = "") {
    const value = input.replace(/[\p{Cc}\p{Cf}]/gu, "");
    if (
      credential &&
      (value === credential ||
        (credential.length >= 6 &&
          value.toLowerCase().includes(credential.toLowerCase())))
    )
      return "[redacted]";
    return value
      .replace(/bearer\s+\S+|mcp_[ar]_[\w-]+|[\w-]{43,}/gi, "[redacted]")
      .slice(0, 100);
  }
  return {
    httpMethod: req.method.slice(0, 100),
    authorizationPresent: auth === undefined ? "no" : "yes",
    originHost: clean(originHost(req.get("origin"))),
    accept: clean(req.get("accept")),
    protocolVersion: clean(req.get("mcp-protocol-version")),
    userAgent: clean(req.get("user-agent")),
  };
}

export function connector(
  config: Config,
  latest: Snapshot,
  writeDiagnostic: (line: string) => void = (line) =>
    process.stdout.write(line),
): IRouter {
  const { origin, owner, store } = config;
  const router = Router();
  const resource = origin + "/api/mcp",
    base = origin + "/api/claude";
  const metadata = "/.well-known/oauth-protected-resource";
  const issuerMetadata = "/.well-known/oauth-authorization-server";
  const paths = [metadata, issuerMetadata, "/api/mcp", "/api/claude"];
  router.use(paths, (_req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://claude.ai",
    });
    next();
  });
  router.get([metadata, metadata + "/api/mcp"], (_req, res) => {
    if (!origin) {
      res.sendStatus(503);
      return;
    }
    res.json({
      resource,
      authorization_servers: [origin],
      scopes_supported: ["summary:read"],
      bearer_methods_supported: ["header"],
    });
  });
  router.get(issuerMetadata, (_req, res) => {
    if (!origin) {
      res.sendStatus(503);
      return;
    }
    res.json({
      issuer: origin,
      authorization_endpoint: base + "/authorize",
      registration_endpoint: base + "/register",
      token_endpoint: base + "/token",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["summary:read"],
    });
  });
  router.use("/api/claude", oauth(config));
  router.all("/api/mcp", async (req, res, next) => {
    const original = diagnosticHeaders(req);
    res.once("finish", () => {
      const status = res.statusCode;
      const method = req.body?.method;
      let rejectedBy = "none";
      switch (status) {
        case 401:
          rejectedBy =
            original.authorizationPresent === "yes" ? "bad_token" : "no_token";
          break;
        case 405:
          rejectedBy = "method";
          break;
        case 403:
          rejectedBy = "origin";
          break;
        case 406:
          rejectedBy = "accept";
          break;
        case 400:
          rejectedBy = res.locals.versionRejected ? "version" : "body";
          break;
        case 413:
        case 415:
          rejectedBy = "body";
          break;
      }
      writeDiagnostic(
        JSON.stringify({
          time: new Date().toISOString(),
          ...original,
          rpcMethod: rpcNames.has(method) ? method : "other",
          status,
          rejectedBy,
        }) + "\n",
      );
    });
    const token = /^Bearer (mcp_a_[\w-]{43})$/i.exec(
      req.get("authorization") ?? "",
    )?.[1];
    if (!origin || !token || !(await store.allowed(token, owner, resource))) {
      res.set(
        "WWW-Authenticate",
        origin
          ? `Bearer resource_metadata="${origin}${metadata}/api/mcp", scope="summary:read"`
          : "Bearer",
      );
      res.sendStatus(401);
      return;
    }
    if (req.method !== "POST") {
      res.set("Allow", "POST").sendStatus(405);
      return;
    }
    const source = req.get("origin");
    if (
      source !== undefined &&
      ![origin, "https://claude.ai", "https://claude.com"].includes(source)
    ) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  router.post("/api/mcp", express.json({ limit: "32kb" }), async (req, res) => {
    normalizePost(req);
    const server = new McpServer({ name: "shop-live", version: "1.0.0" });
    server.registerTool(
      "get_today_summary",
      {
        description:
          "Today in the British Virgin Islands: order and active status counts, net sales after refunds, last sync. Null lastSynced means no report today.",
        inputSchema: z.strictObject({}),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      async () => {
        try {
          const summary = adminWidgetSummary(await latest(), new Date());
          if (summary)
            return {
              content: [
                { type: "text" as const, text: JSON.stringify(summary) },
              ],
              structuredContent: summary,
            };
        } catch {
          /* Never forward database errors to a client. */
        }
        return {
          isError: true,
          content: [{ type: "text" as const, text: "Summary unavailable" }],
        };
      },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once("close", () => {
      void server.close().catch(() => {});
    });
    await server.connect(transport);
    // Distinguish SDK version rejections from malformed JSON-RPC (both 400).
    // Do not emit the SDK error, which may include untrusted request data.
    const onError = transport.onerror;
    transport.onerror = (error) => {
      if (
        error.message.startsWith("Bad Request: Unsupported protocol version:")
      ) {
        res.locals.versionRejected = true;
      }
      onError?.(error);
    };
    await transport.handleRequest(req, res, req.body);
  });
  router.use(paths, (_req, res) => {
    res.sendStatus(404);
  });
  // Never pass protocol errors, headers, or OIDC responses to application logs.
  const safeError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    const invalid = err?.status === 400 || err?.status === 413;
    res
      .status(invalid ? 400 : 503)
      .json({ error: invalid ? "invalid_request" : "temporarily_unavailable" });
  };
  router.use(safeError);
  return router;
}
