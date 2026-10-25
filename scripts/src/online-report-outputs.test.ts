import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

const source = readFileSync(resolve(process.cwd(), "../artifacts/island-tacos/src/pages/admin-reports.tsx"), "utf8");
const backend = readFileSync(resolve(process.cwd(), "../artifacts/api-server/src/routes/reports.ts"), "utf8");
describe("Online payments across report outputs", () => {
  it("opens Print inside Reports instead of navigating to an unclosable window", () => {
    const handler = source.slice(source.indexOf("const handlePrint ="), source.indexOf("const handleDownloadPDF ="));
    const setPrintPreview = (html: string) => { result = html; };
    let result: string | null = null;
    runInNewContext(`${handler}\nhandlePrint();`, {
      buildSummaryHTML: () => "<html>unchanged report</html>", setPrintPreview,
      window: { open: () => { throw new Error("Must not open a new window"); } },
    });
    expect(result).toBe("<html>unchanged report</html>");
    expect(source).toContain('onClose={() => setPrintPreview(null)}');
    const preview = readFileSync(resolve(process.cwd(), "../artifacts/island-tacos/src/components/report-print-preview.tsx"), "utf8");
    expect(preview).toContain("Back to Reports");
    expect(preview).toContain("window.print()");
    expect(preview).not.toContain("target.print()");
    expect(preview).toContain('media="print"');
    expect(preview).toContain("body > :not(#sales-report-print-document)");
    expect(preview).toContain("PDF / Share");
    expect(preview).toContain("srcDoc={html}");
    expect(preview).toContain("disabled={!ready}");
  });
  it("uses the same reporting buckets as the Z-out", () => {
    expect(backend).toContain("getShiftPaymentTotals(paidOrders, await getApprovedOnlineCodes(paidOrders))");
    const shifts = readFileSync(resolve(process.cwd(), "../artifacts/api-server/src/routes/shifts.ts"), "utf8");
    expect(shifts).toContain("getShiftPaymentTotals(orders, await getApprovedOnlineCodes(orders))");
  });
  it("includes Online payments in HTML print and PDF method lists, even at zero", () => {
    const lists = [...source.matchAll(/const methods = (\[[\s\S]*?\]\.filter\(m => .*?\));/g)];
    expect(lists).toHaveLength(2);
    for (const [, expression] of lists) {
      for (const online of [0, 27.99]) {
        const methods = runInNewContext(stripTypeScriptTypes(expression), {
          report: { byMethod: { cash: 10, card: 20, athmovil: 5, online } },
          green: [0, 0, 0], blue: [0, 0, 0], purple: [0, 0, 0],
        });
        expect(methods.find((m: { label: string }) => m.label === "Online payments")?.value).toBe(online);
      }
    }
  });
  it("includes the line in on-screen, HTML, PDF and receipt summaries", () => {
    expect(source).toContain('["Online payments", fmt(report.byMethod.online ?? 0)]');
    expect(source).toContain('["  Online payments", fmt(report.byMethod.online ?? 0), false, mid]');
    expect(source).toContain('<span class="sum-label">Online payments</span>');
    expect(source).toContain('{ label:"Online payments", value:report.byMethod.online ?? 0');
  });
});
