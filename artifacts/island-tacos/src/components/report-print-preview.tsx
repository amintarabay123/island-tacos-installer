import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** Keep report navigation in the app, outside the document sent to the printer. */
export function ReportPrintPreview({ html, onClose, onPdf }: { html: string; onClose: () => void; onPdf: () => void }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const documentParts = useMemo(() => {
    const report = new DOMParser().parseFromString(html, "text/html");
    return {
      body: report.body.innerHTML,
      css: Array.from(report.querySelectorAll("style")).map(style => style.textContent).join("\n"),
    };
  }, [html]);

  function print() {
    if (!ready) return;
    setError("");
    try {
      // Call synchronously in the click handler. iOS can ignore print() on a
      // child iframe; the report-only portal below supplies the main page's
      // print layout without navigating away or removing the dialog.
      window.print();
    } catch {
      setError("Printing could not open. Use PDF / Share to print or save the report instead.");
    }
  }

  return (
    <>
    {createPortal(
      <div id="sales-report-print-document" style={{ display: "none" }} aria-hidden="true">
        <style media="print">{documentParts.css + `
          html, body { height: auto !important; overflow: visible !important; }
          body { margin: 0 !important; padding: 0 !important; position: static !important; }
          body > :not(#sales-report-print-document) { display: none !important; }
          body > #sales-report-print-document {
            display: block !important; position: static !important;
            width: 100% !important; color: #1a1a1a; background: white;
            print-color-adjust: exact; -webkit-print-color-adjust: exact;
          }
        `}</style>
        <div dangerouslySetInnerHTML={{ __html: documentParts.body }} />
      </div>, document.body)}
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        className="flex h-[100dvh] w-full max-w-none flex-col gap-3 overflow-hidden rounded-none border-0 bg-[#16172b] p-4 text-[#e8eaf6] sm:rounded-none"
        style={{ paddingTop: "max(1rem, env(safe-area-inset-top))", paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-3 pr-8">
          <DialogClose className="min-h-11 rounded-lg border border-white/30 px-4 py-2 font-semibold">
            Back to Reports
          </DialogClose>
          <button type="button" onClick={print} disabled={!ready}
            className="min-h-11 rounded-lg bg-orange-600 px-5 py-2 font-semibold text-white disabled:opacity-50">
            Print
          </button>
          <button type="button" onClick={onPdf}
            className="min-h-11 rounded-lg border border-white/30 px-4 py-2 font-semibold">
            PDF / Share
          </button>
        </div>
        <DialogTitle className="shrink-0">Print report</DialogTitle>
        <DialogDescription className="shrink-0 text-gray-300">
          If Print does not open on your device, use PDF / Share, then Download / Share for your device’s options.
        </DialogDescription>
        {error && <p role="alert" className="shrink-0 text-red-300">{error}</p>}
        <iframe title="Printable sales report" srcDoc={html}
          onLoad={() => setReady(true)}
          className="min-h-0 w-full flex-1 rounded bg-white" />
      </DialogContent>
    </Dialog>
    </>
  );
}
