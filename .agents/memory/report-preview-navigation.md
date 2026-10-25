---
name: Report preview navigation
description: Installed iPhone admin needs an explicit way out of both Print and PDF previews.
---

**Rule:** Both report Print and Download PDF paths must retain visible in-app return controls. Do not rely on browser tabs or browser Back to exit a report.

**Why:** The owner uses the installed iPhone admin and had to quit and relaunch it when the Print path opened a bare report. Fixing Download PDF alone did not address the user's complaint; they call the printer-icon report a PDF too.

**How to apply:** Verify the actual button used, not just the document format. Keep selected dates and report state when closing. Verify phone and desktop controls, and distinguish browser print-call tests from actual iOS print-sheet verification.

**Printing constraint:** The owner reported that Print silently did nothing on the actual iPhone even after browser tests confirmed the embedded preview's print function was invoked. A print-function spy is not evidence that native printing works.

**Why:** Browser emulation did not reproduce the installed iPhone's printing restrictions.

**How to apply:** Verify the actual print-media document is nonblank and contains only the report, keep a PDF/share fallback accessible, and explicitly disclose when the native iPhone print sheet has not been tested.
