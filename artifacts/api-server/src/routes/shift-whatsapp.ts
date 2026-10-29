import { Router } from "express";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { requireAdminAuth } from "./auth";
import { buildShiftPdf, defaultShiftConfig, getShiftQueue, reportLinesSchema, shiftConfigSchema, shiftWhatsAppLocal } from "../lib/shift-whatsapp";

const router = Router();
const relaySchema = shiftConfigSchema.omit({ enabled: true }).extend({
  shiftId: z.number().int().positive(), lines: reportLinesSchema,
  params: z.tuple([z.string().max(60), z.string().max(30), z.string().max(20)]),
});

// Only the trusted mini-PC sync connection may relay a confidential closing report.
// Upload directly to Meta: no public financial-report URL is created.
router.post("/shift-whatsapp/relay", async (req, res): Promise<void> => {
  const expected = process.env.SYNC_SECRET;
  const supplied = req.get("X-Sync-Secret") ?? "";
  if (!expected || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    res.status(401).json({ definitelyNotSent: true, retryable: false, message: "Cloud authorization failed." }); return;
  }
  const parsed = relaySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ definitelyNotSent: true, retryable: false, message: "Closing report format is invalid." }); return;
  }
  const phoneId = process.env.META_PHONE_NUMBER_ID;
  const token = process.env.META_ACCESS_TOKEN;
  if (!phoneId || !token) {
    res.status(503).json({ definitelyNotSent: true, retryable: true, message: "WhatsApp is not configured on the cloud server." }); return;
  }
  const job = parsed.data;
  let sending = false;
  try {
    const pdf = await buildShiftPdf(job.lines);
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", "application/pdf");
    form.set("file", new Blob([new Uint8Array(pdf)], { type: "application/pdf" }), `Island-Tacos-Z-Out-${job.shiftId}.pdf`);
    const upload = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/media`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(15000),
    });
    const media = await upload.json() as { id?: string };
    if (!upload.ok || !media.id) {
      res.status(502).json({ definitelyNotSent: true, retryable: upload.status === 429 || upload.status >= 500, message: "WhatsApp could not accept the PDF upload." }); return;
    }
    sending = true;
    const result = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: "POST", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: job.recipient, type: "template",
        template: {
          name: "island_tacos_shift_close", language: { code: job.language },
          components: [
            { type: "header", parameters: [{ type: "document", document: { id: media.id, filename: `Island-Tacos-Z-Out-${job.shiftId}.pdf` } }] },
            { type: "body", parameters: job.params.map(text => ({ type: "text", text })) },
          ],
        },
      }),
    });
    const body = await result.json() as { messages?: { id: string }[]; error?: { code?: number } };
    if (!result.ok) {
      res.status(502).json({
        definitelyNotSent: result.status < 500, retryable: result.status === 429,
        message: `WhatsApp rejected the report (code ${body.error?.code ?? result.status}). Check template approval, language and recipient.`,
      }); return;
    }
    if (!body.messages?.[0]?.id) {
      res.status(502).json({ definitelyNotSent: false, message: "WhatsApp acceptance could not be confirmed." }); return;
    }
    res.json({ accepted: true });
  } catch {
    res.status(502).json({
      definitelyNotSent: !sending, retryable: !sending,
      message: sending ? "WhatsApp send outcome is unknown. Check before retrying." : "PDF upload interrupted; waiting to retry.",
    });
  }
});

router.get("/shift-whatsapp", requireAdminAuth, (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  if (!shiftWhatsAppLocal()) { res.json({ local: false, config: { ...defaultShiftConfig, recipient: "" }, jobs: [] }); return; }
  try {
    const q = getShiftQueue();
    res.json({ local: true, config: q.config(), jobs: q.recent() });
  } catch { res.status(503).json({ error: "Closing report storage could not be opened." }); }
});
router.patch("/shift-whatsapp", requireAdminAuth, (req, res) => {
  if (!shiftWhatsAppLocal()) { res.status(409).json({ error: "Configure this on the shop mini PC." }); return; }
  const parsed = shiftConfigSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a valid international number and template language." }); return; }
  try { getShiftQueue().saveConfig(parsed.data); res.json(parsed.data); }
  catch { res.status(503).json({ error: "Could not save closing report settings." }); }
});
router.post("/shift-whatsapp/:shiftId/retry", requireAdminAuth, (req, res) => {
  if (!shiftWhatsAppLocal()) { res.status(409).json({ error: "Retry from the shop mini PC." }); return; }
  if (req.body.confirmPossibleDuplicate !== true) { res.status(400).json({ error: "Confirm that you checked WhatsApp for a possible duplicate." }); return; }
  try {
    if (!getShiftQueue().retry(Number(req.params.shiftId))) { res.status(409).json({ error: "This report cannot be retried in its current state." }); return; }
    res.json({ queued: true });
  } catch { res.status(503).json({ error: "Could not queue the report." }); }
});
export default router;
