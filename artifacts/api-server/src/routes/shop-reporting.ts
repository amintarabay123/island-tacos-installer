import { timingSafeEqual } from "node:crypto";
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { requireAdminAuth } from "./auth";
import { isCurrentBviDay, shopReportingKey, shopReportingReceiverEnabled, shopReportSchema, type ShopReport } from "../lib/shop-reporting-policy";

const router: IRouter = Router();

router.put("/shop-reporting/snapshot", async (req, res) => {
  const key = shopReportingKey();
  const incoming = req.headers.authorization ?? "";
  const expected = key ? `Bearer ${key}` : "";
  const inputBytes = Buffer.from(incoming);
  const expectedBytes = Buffer.from(expected);
  if (!key || inputBytes.length !== expectedBytes.length || !timingSafeEqual(inputBytes, expectedBytes)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!shopReportingReceiverEnabled()) {
    res.status(404).json({ error: "Shop reporting is disabled" });
    return;
  }
  const parsed = shopReportSchema.safeParse(req.body);
  if (!parsed.success || !isCurrentBviDay(parsed.data.businessDay, new Date())) {
    res.status(400).json({ error: "Invalid shop report" });
    return;
  }
  const report = parsed.data;
  // Do not write to orders or shifts. A retry (or a later arrival of an earlier
  // snapshot) cannot overwrite or refresh a confirmed newer version.
  await pool.query(
    `INSERT INTO shop_reporting_snapshot (singleton, revision, snapshot, received_at)
     VALUES (true, $1, $2, clock_timestamp())
     ON CONFLICT (singleton) DO UPDATE SET revision = EXCLUDED.revision,
       snapshot = EXCLUDED.snapshot, received_at = EXCLUDED.received_at
     WHERE shop_reporting_snapshot.revision < EXCLUDED.revision`,
    [report.revision, JSON.stringify(report)],
  );
  res.status(204).end();
});

export async function latestSnapshot() {
  const { rows: [row] } = await pool.query<{ snapshot: ShopReport; received_at: Date }>(
    "SELECT snapshot, received_at FROM shop_reporting_snapshot WHERE singleton",
  );
  return row;
}

router.get("/admin/shop-reporting", requireAdminAuth, async (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!shopReportingReceiverEnabled()) {
    res.json({ enabled: false });
    return;
  }
  const row = await latestSnapshot();
  res.json({ enabled: true, snapshot: row?.snapshot ?? null, receivedAt: row?.received_at ?? null });
});

export default router;
