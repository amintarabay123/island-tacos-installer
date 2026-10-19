import { useEffect, useState } from "react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

export type ReportPdf = { blob: Blob; filename: string };

export function ReportPdfPreview({ report, onClose }: { report: ReportPdf | null; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
    if (!report) { setUrl(""); return; }
    const objectUrl = URL.createObjectURL(report.blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [report]);

  async function save() {
    if (!report || !url) return;
    setError("");
    const file = new File([report.blob], report.filename, { type: "application/pdf" });
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: "Sales report" });
      } else {
        const link = document.createElement("a");
        link.href = url;
        link.download = report.filename;
        // Browsers that preview instead of downloading must not replace Reports.
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setError("Could not save this PDF. Please try again.");
      }
    }
  }

  return (
    <Dialog open={!!report} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="flex h-[100dvh] w-full max-w-none flex-col gap-3 rounded-none border-0 bg-[#16172b] p-4 text-[#e8eaf6] sm:rounded-none">
        <div className="flex shrink-0 flex-wrap items-center gap-3 pr-8">
          <DialogClose className="rounded-lg border border-white/30 px-4 py-2 font-semibold">
            Back to Reports
          </DialogClose>
          <button onClick={save} disabled={!url} className="rounded-lg bg-orange-600 px-4 py-2 font-semibold text-white disabled:opacity-50">
            Download / Share
          </button>
        </div>
        <DialogTitle className="shrink-0">Sales report PDF</DialogTitle>
        <DialogDescription className="shrink-0 text-gray-300">
          Close this preview to return to your reports. If your device cannot display the PDF, use Download / Share.
        </DialogDescription>
        {error && <p role="alert" className="text-red-300">{error}</p>}
        {url && <iframe title="Sales report PDF preview" src={url} className="min-h-0 w-full flex-1 rounded bg-white" />}
      </DialogContent>
    </Dialog>
  );
}
