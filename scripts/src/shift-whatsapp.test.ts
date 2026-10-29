import { it, expect, describe } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { mkdirSync } from "node:fs";

const require = createRequire(path.resolve("../artifacts/api-server/package.json"));
const source = readFileSync(path.resolve("../artifacts/api-server/src/lib/shift-whatsapp.ts"), "utf8");
const js = stripTypeScriptTypes(source).replace(/^import .*;\n/gm, "").replace(/\bexport /g, "")
  .replace(/import\.meta\.url/g, JSON.stringify(import.meta.url));
const api = runInNewContext(`${js}\n({ShiftReportQueue, buildShiftPdf, shiftTemplateParams, reportLinesSchema})`, {
  createRequire, mkdirSync, path, z: require("zod").z, PDFDocument: require("pdfkit"),
  Buffer, process, setTimeout, setInterval, logger: { error() {} },
});
const lines = Array.from({ length: 12 }, (_, i) => ({ text: i === 0 ? "ISLAND TACOS" : `Report line ${i}: $10.00`, bold: i === 0 }));
function fixture(fn: (q: any, filename: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "shift-report-test-"));
  const filename = path.join(dir, "queue.sqlite");
  const q = new api.ShiftReportQueue(filename);
  try { fn(q, filename); } finally { try { q.close(); } catch {} rmSync(dir, { recursive: true, force: true }); }
}

describe("Closing report queue", () => {
  it("starts disabled and saves report snapshots without sending", () => fixture(q => {
    expect(q.config().enabled).toBe(false);
    q.stage(12, lines);
    expect(q.get(12).state).toBe("staged");
    expect(JSON.parse(q.get(12).lines)).toEqual(lines);
  }));
  it("retains the snapshot after closure and refuses a duplicate claim", () => fixture(q => {
    q.stage(12, lines);
    q.update(12, "queued", "saved");
    q.stage(12, lines.map(l => ({ ...l, text: "changed" })));
    expect(JSON.parse(q.get(12).lines)).toEqual(lines);
    expect(q.claim(12)).toBe(true);
    expect(q.claim(12)).toBe(false);
    expect(q.get(12).attempts).toBe(1);
  }));
  it("survives restart and quarantines an interrupted send instead of duplicating it", () => fixture((q, filename) => {
    q.stage(12, lines); q.claim(12); q.close();
    const restarted = new api.ShiftReportQueue(filename);
    try {
      expect(restarted.get(12).state).toBe("review");
      expect(restarted.next()).toBeUndefined();
      expect(restarted.retry(12)).toBe(true);
      expect(restarted.get(12).state).toBe("queued");
    } finally { restarted.close(); }
  }));
  it("never retries an accepted report", () => fixture(q => {
    q.stage(12, lines); q.update(12, "accepted", "accepted");
    expect(q.retry(12)).toBe(false);
    expect(q.next()).toBeUndefined();
  }));
  it("applies corrected destination/language to unsent reports only", () => fixture(q => {
    q.stage(12, lines); q.stage(13, lines);
    q.update(13, "accepted", "accepted");
    const oldRecipient = q.get(13).recipient;
    q.saveConfig({ enabled: false, recipient: "15555550123", language: "en_US" });
    expect(q.get(12).recipient).toBe("15555550123");
    expect(q.get(12).language).toBe("en_US");
    expect(q.get(13).recipient).toBe(oldRecipient);
  }));
  it("bounds report input", () => {
    expect(api.reportLinesSchema.safeParse([]).success).toBe(false);
    expect(api.reportLinesSchema.safeParse(Array(81).fill({ text: "x" })).success).toBe(false);
  });
  it("formats template date and time in BVI time", () => {
    expect(api.shiftTemplateParams(new Date("2026-10-30T00:15:00Z"), 125))
      .toEqual(["October 29, 2026", "8:15 PM", "125"]);
  });
  it("generates an actual PDF from the saved paper-report lines", async () => {
    const pdf = await api.buildShiftPdf(lines);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.length).toBeGreaterThan(1000);
  });
});

describe("Closing report integration boundaries", () => {
  it("uses private Meta media upload and authenticates the relay", () => {
    const relay = readFileSync(path.resolve("../artifacts/api-server/src/routes/shift-whatsapp.ts"), "utf8");
    expect(relay).toContain("timingSafeEqual");
    expect(relay).toContain('req.get("X-Sync-Secret")');
    expect(relay).toContain('form.set("file"');
    expect(relay).toContain('document: { id: media.id');
    expect(relay).not.toContain('document: { link:');
    expect(relay).toContain("requireAdminAuth");
  });
  it("captures before close; database closure must be confirmed before worker sends", () => {
    const close = readFileSync(path.resolve("../artifacts/api-server/src/routes/shifts.ts"), "utf8");
    expect(close.indexOf("queue.stage(id")).toBeLessThan(close.indexOf(".set({ closedAt"));
    expect(source.indexOf("if (!shift?.closedAt)")).toBeLessThan(source.indexOf("if (!q.claim"));
    expect(source).toContain("if (!q.config().enabled) return");
    expect(source).toContain('q.update(job.shift_id, "review"');
  });
});
