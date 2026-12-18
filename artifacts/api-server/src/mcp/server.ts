import express, {
  Router,
  type ErrorRequestHandler,
  type IRouter,
} from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  adminWidgetSummary,
  type ShopReport,
} from "../lib/shop-reporting-policy";
import { oauth, type Config } from "./oauth";

type Snapshot = () => Promise<
  { snapshot: ShopReport; received_at: Date } | undefined
>;
export function connector(config: Config, latest: Snapshot): IRouter {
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
      "Referrer-Policy": "no-referrer",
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
    if (
      req.get("origin") &&
      ![origin, "https://claude.ai"].includes(req.get("origin")!)
    ) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  router.post("/api/mcp", express.json({ limit: "32kb" }), async (req, res) => {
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
