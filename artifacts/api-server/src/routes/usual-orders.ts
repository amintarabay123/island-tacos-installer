import { Router, type IRouter } from "express";
import { clerkClient, getAuth } from "@clerk/express";
import { and, desc, eq, gte, inArray, notExists, sql } from "drizzle-orm";
import { db, ordersTable, orderItemsTable, refundsTable, menuItemsTable, modifiersTable } from "@workspace/db";
import { learnUsuals, resolveUsual } from "../lib/usual-orders";
import { GetMyUsualsResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/account/usuals", async (req, res): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  res.set("Vary", "Cookie, Authorization");
  if (!process.env.CLERK_SECRET_KEY) {
    res.status(503).json({ error: "Account suggestions are unavailable on this installation." });
    return;
  }
  try {
    const { userId } = getAuth(req);
    if (!userId) {
      res.status(401).json({ error: "Sign in to see your usual orders." });
      return;
    }
    // Never accept an email, phone or customer ID supplied by the browser.
    const user = await clerkClient.users.getUser(userId);
    const primary = user.emailAddresses.find(e => e.id === user.primaryEmailAddressId);
    if (!primary || primary.verification?.status !== "verified") {
      res.status(403).json({ error: "Verify your primary email to see your usual orders." });
      return;
    }
    const email = primary.emailAddress.trim().toLowerCase();
    const history = await db.select({ id: ordersTable.id, createdAt: ordersTable.createdAt })
      .from(ordersTable)
      .where(and(
        sql`lower(trim(${ordersTable.customerEmail})) = ${email}`,
        eq(ordersTable.source, "online"),
        eq(ordersTable.status, "completed"),
        eq(ordersTable.paymentStatus, "paid"),
        gte(ordersTable.createdAt, new Date(Date.now() - 180 * 86400000)),
        notExists(db.select({ id: refundsTable.id }).from(refundsTable).where(eq(refundsTable.orderId, ordersTable.id))),
      ))
      .orderBy(desc(ordersTable.createdAt), desc(ordersTable.id)).limit(100);
    if (history.length < 2) { res.json([]); return; }
    const dates = new Map(history.map(o => [o.id, o.createdAt]));
    const lines = await db.select().from(orderItemsTable)
      .where(inArray(orderItemsTable.orderId, history.map(o => o.id)));
    const usuals = learnUsuals(lines.map(line => ({ ...line, createdAt: dates.get(line.orderId)! })));
    if (!usuals.length) { res.json([]); return; }
    const menu = await db.select().from(menuItemsTable)
      .where(inArray(menuItemsTable.id, usuals.map(u => u.menuItemId)));
    const modifierIds = [...new Set(menu.flatMap(m => m.loyverseModifierIds ?? []))];
    const modifiers = modifierIds.length
      ? await db.select().from(modifiersTable).where(inArray(modifiersTable.loyverseId, modifierIds))
      : [];
    res.json(GetMyUsualsResponse.parse(
      usuals.map(u => resolveUsual(u, menu.find(m => m.id === u.menuItemId), modifiers)),
    ));
  } catch (err) {
    req.log.error({ err }, "Could not load account usuals");
    res.status(503).json({ error: "Your usuals are temporarily unavailable. You can still order from the menu." });
  }
});

export default router;
