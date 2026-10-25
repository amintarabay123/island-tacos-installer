import { useRef, useState } from "react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** Keep report navigation in the app, outside the document sent to the printer. */
export function ReportPrintPreview({ html, onClose }: { html: string; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  function print() {
    const target = frame.current?.contentWindow;
    if (!target || !ready) return;
    setError("");
    try {
      target.focus();
      target.print();
    } catch {
      setError("Printing could not open. You can go back to Reports and use Download PDF instead.");
    }
  }

  return (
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
        </div>
        <DialogTitle className="shrink-0">Print report</DialogTitle>
        <DialogDescription className="shrink-0 text-gray-300">
          Print or save as PDF using your device’s print options. Back to Reports closes this preview.
        </DialogDescription>
        {error && <p role="alert" className="shrink-0 text-red-300">{error}</p>}
        <iframe ref={frame} title="Printable sales report" srcDoc={html}
          onLoad={() => setReady(true)}
          className="min-h-0 w-full flex-1 rounded bg-white" />
      </DialogContent>
    </Dialog>
  );
}
