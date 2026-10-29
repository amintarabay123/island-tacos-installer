import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { db, shiftsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger";

export const reportLineSchema = z.object({
  text: z.string().max(300), bold: z.boolean().optional(), center: z.boolean().optional(),
  divider: z.boolean().optional(), size: z.enum(["normal", "large"]).optional(),
});
export const reportLinesSchema = z.array(reportLineSchema).min(10).max(80);
export type ReportLine = z.infer<typeof reportLineSchema>;
export const shiftConfigSchema = z.object({
  enabled: z.boolean(),
  recipient: z.string().transform(v => v.replace(/^\+/, "")).pipe(z.string().regex(/^[1-9]\d{7,14}$/)),
  language: z.enum(["en", "en_US"]),
});
export type ShiftConfig = z.infer<typeof shiftConfigSchema>;
export const defaultShiftConfig: ShiftConfig = { enabled: false, recipient: "12844991449", language: "en" };
export const shiftWhatsAppLocal = () => process.platform === "win32" && !!process.env.SYNC_TARGET_URL;

type Job = {
  shift_id: number; lines: string; recipient: string; language: string; state: string;
  attempts: number; message: string; updated_at: string; next_at: number; created_at: string;
};

// Separate from the application's sales database and outside the update/build directories.
// Only opened on the mini PC; financial snapshots are never exposed by public settings.
export class ShiftReportQueue {
  private connection: any;
  constructor(filename: string) {
    mkdirSync(path.dirname(filename), { recursive: true });
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    this.connection = new DatabaseSync(filename);
    this.connection.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reports (
        shift_id INTEGER PRIMARY KEY, lines TEXT NOT NULL, recipient TEXT NOT NULL, language TEXT NOT NULL,
        state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, next_at INTEGER NOT NULL DEFAULT 0
      );
    `);
    this.connection.prepare("INSERT OR IGNORE INTO config(id,value) VALUES(1,?)").run(JSON.stringify(defaultShiftConfig));
    // A crash during a send has an unknown outcome. Never automatically send it again.
    this.connection.prepare("UPDATE reports SET state='review', message='Sending was interrupted. Check WhatsApp before retrying.', updated_at=? WHERE state='sending'")
      .run(new Date().toISOString());
  }
  close() { this.connection.close(); }
  config(): ShiftConfig { return shiftConfigSchema.parse(JSON.parse(this.connection.prepare("SELECT value FROM config WHERE id=1").get().value)); }
  saveConfig(config: ShiftConfig) {
    const parsed = shiftConfigSchema.parse(config);
    this.connection.prepare("UPDATE config SET value=? WHERE id=1").run(JSON.stringify(parsed));
    this.connection.prepare("UPDATE reports SET recipient=?,language=? WHERE state IN ('staged','queued','retry')")
      .run(parsed.recipient, parsed.language);
  }
  stage(shiftId: number, lines: ReportLine[]) {
    const c = this.config();
    const now = new Date().toISOString();
    this.connection.prepare(`INSERT INTO reports(shift_id,lines,recipient,language,state,created_at,updated_at)
      VALUES(?,?,?,?,'staged',?,?)
      ON CONFLICT(shift_id) DO UPDATE SET lines=excluded.lines,recipient=excluded.recipient,language=excluded.language,updated_at=excluded.updated_at
      WHERE reports.state='staged'`)
      .run(shiftId, JSON.stringify(reportLinesSchema.parse(lines)), c.recipient, c.language, now, now);
  }
  get(id: number): Job | undefined { return this.connection.prepare("SELECT * FROM reports WHERE shift_id=?").get(id); }
  recent() {
    return (this.connection.prepare("SELECT shift_id,state,attempts,message,updated_at FROM reports ORDER BY shift_id DESC LIMIT 20").all() as Job[])
      .map(j => ({ shiftId: j.shift_id, state: j.state, attempts: j.attempts, message: j.message, updatedAt: j.updated_at }));
  }
  next(): Job | undefined {
    return this.connection.prepare("SELECT * FROM reports WHERE state IN ('staged','queued','retry') AND next_at<=? ORDER BY CASE WHEN state='staged' THEN 1 ELSE 0 END, next_at,shift_id LIMIT 1").get(Date.now());
  }
  update(id: number, state: string, message: string, delay = 0) {
    this.connection.prepare("UPDATE reports SET state=?,message=?,updated_at=?,next_at=? WHERE shift_id=?")
      .run(state, message, new Date().toISOString(), Date.now() + delay, id);
  }
  claim(id: number): boolean {
    return this.connection.prepare("UPDATE reports SET state='sending', attempts=attempts+1,updated_at=? WHERE shift_id=? AND state IN ('staged','queued','retry')")
      .run(new Date().toISOString(), id).changes === 1;
  }
  retry(id: number) {
    const config = this.config();
    const result = this.connection.prepare("UPDATE reports SET state='queued', recipient=?,language=?,attempts=0, next_at=0, message='Manual retry requested',updated_at=? WHERE shift_id=? AND state IN ('review','failed')")
      .run(config.recipient, config.language, new Date().toISOString(), id);
    return result.changes === 1;
  }
}

let queue: ShiftReportQueue | undefined;
export function getShiftQueue() {
  if (!shiftWhatsAppLocal()) throw new Error("Manage closing reports on the shop mini PC.");
  return queue ??= new ShiftReportQueue(path.resolve("local-install", "shift-whatsapp.sqlite"));
}

export function buildShiftPdf(lines: ReportLine[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const height = Math.max(400, lines.reduce((h, l) => h + (l.divider ? 14 : (l.size === "large" ? 20 : 15) * Math.max(1, Math.ceil(l.text.length / 36))), 35));
    const doc = new PDFDocument({ size: [227, height], margins: { top: 12, bottom: 12, left: 10, right: 10 } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    for (const line of reportLinesSchema.parse(lines)) {
      if (line.divider) {
        doc.moveTo(10, doc.y + 4).lineTo(217, doc.y + 4).strokeColor("#888").stroke();
        doc.moveDown(.8);
        continue;
      }
      doc.font(line.bold ? "Helvetica-Bold" : "Helvetica").fontSize(line.size === "large" ? 13 : 9)
        .fillColor("#111").text(line.text, { align: line.center ? "center" : "left", lineGap: 3 });
    }
    doc.end();
  });
}

export function shiftTemplateParams(closedAt: Date, shiftId: number): string[] {
  const options = { timeZone: "America/Tortola" };
  return [
    closedAt.toLocaleDateString("en-US", { ...options, year: "numeric", month: "long", day: "numeric" }),
    closedAt.toLocaleTimeString("en-US", { ...options, hour: "numeric", minute: "2-digit" }),
    String(shiftId),
  ];
}

let running = false;
export async function processShiftReports() {
  if (!shiftWhatsAppLocal() || running) return;
  running = true;
  try {
    const q = getShiftQueue();
    if (!q.config().enabled) return;
    const job = q.next();
    if (!job) return;
    const [shift] = await db.select().from(shiftsTable).where(eq(shiftsTable.id, job.shift_id)).limit(1);
    if (!shift?.closedAt) {
      q.update(job.shift_id, "staged", "Waiting for this shift to close.", 300_000);
      return;
    }
    if (job.state === "staged" && shift.closedAt.getTime() - Date.parse(job.updated_at) > 60_000) {
      q.update(job.shift_id, "review", "This saved snapshot predates the closing. Review the printed report before retrying.");
      return;
    }
    if (!process.env.SYNC_SECRET) {
      q.update(job.shift_id, "failed", "Cloud connection is not configured.");
      return;
    }
    // Check connectivity before starting a non-idempotent message send.
    // An ordinary offline shop can safely retry this probe automatically.
    try {
      const health = await fetch(`${process.env.SYNC_TARGET_URL!.replace(/\/$/, "")}/api/healthz`, { signal: AbortSignal.timeout(5000) });
      if (!health.ok) throw new Error("Cloud unavailable");
    } catch {
      q.update(job.shift_id, "retry", "Cloud is unreachable. Saved report will retry when the connection returns.", 60_000);
      return;
    }
    if (!q.claim(job.shift_id)) return;
    try {
      const response = await fetch(`${process.env.SYNC_TARGET_URL!.replace(/\/$/, "")}/api/shift-whatsapp/relay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Sync-Secret": process.env.SYNC_SECRET },
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({
          shiftId: job.shift_id, lines: JSON.parse(job.lines), recipient: job.recipient, language: job.language,
          params: shiftTemplateParams(shift.closedAt, job.shift_id),
        }),
      });
      const result = await response.json() as { accepted?: boolean; message?: string; definitelyNotSent?: boolean; retryable?: boolean };
      if (response.ok && result.accepted) {
        q.update(job.shift_id, "accepted", "Accepted by WhatsApp. This does not confirm delivery to the phone.");
      } else if (result.definitelyNotSent) {
        const retry = result.retryable && job.attempts < 5;
        q.update(job.shift_id, retry ? "retry" : "failed", result.message ?? "WhatsApp rejected the report.", Math.min(3600000, 60000 * 2 ** job.attempts));
      } else {
        q.update(job.shift_id, "review", "Delivery outcome is unknown. Check WhatsApp before retrying.");
      }
    } catch {
      // A timeout can happen AFTER Meta accepts the message. Automatic resend could duplicate it.
      q.update(job.shift_id, "review", "Connection interrupted. Check WhatsApp before retrying to avoid a duplicate.");
    }
  } catch (err) { logger.error({ err }, "Closing report delivery check failed; POS is unaffected"); }
  finally { running = false; }
}

export function startShiftReportWorker() {
  if (!shiftWhatsAppLocal()) return;
  setTimeout(() => { void processShiftReports(); }, 20_000).unref();
  setInterval(() => { void processShiftReports(); }, 60_000).unref();
}
