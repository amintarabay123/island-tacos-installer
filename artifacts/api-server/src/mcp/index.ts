import { pool } from "@workspace/db";
import type { RequestHandler } from "express";
import { shopReportingReceiverEnabled } from "../lib/shop-reporting-policy";
import { latestSnapshot } from "../routes/shop-reporting";
import { replitIdentity } from "./identity";
import { connector } from "./server";
import { Store } from "./store";

// Never derive OAuth URLs from a request's Host or forwarding headers.
const devDomain =
  process.env.NODE_ENV === "development" && process.env.REPLIT_DEV_DOMAIN;
const configured =
  process.env.MCP_ORIGIN || (devDomain ? `https://${devDomain}` : "");
const origin =
  URL.canParse(configured) &&
  new URL(configured).origin === configured &&
  configured.startsWith("https://")
    ? configured
    : "";
const owner =
  shopReportingReceiverEnabled() && process.env.REPL_ID
    ? process.env.MCP_OWNER_REPLIT_ID?.trim() || ""
    : "";
const store = new Store(pool);
export const summaryConnector = connector(
  { origin, owner, store, identity: replitIdentity(process.env.REPL_ID || "") },
  latestSnapshot,
);
export const revokeClaude: RequestHandler = async (req, res) => {
  if (
    !origin ||
    req.get("origin") !== origin ||
    req.get("x-revoke-claude") !== "confirm"
  ) {
    res.sendStatus(403);
    return;
  }
  try {
    await store.revoke();
    res.status(204).end();
  } catch {
    res.status(503).json({ error: "Could not revoke access" });
  }
};
