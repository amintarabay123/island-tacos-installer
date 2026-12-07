---
name: PowerShell native stderr trap in UPDATE.ps1
description: Why npm/node calls in the mini PC update script must not use `2>&1` under ErrorActionPreference=Stop.
---

In Windows PowerShell 5.1 with `$ErrorActionPreference = "Stop"`, redirecting a native
command's stderr (`npm ... 2>&1`) turns ANY stderr line (npm WARN, "new npm version"
notice, Node deprecation warning) into a terminating error, even when the exit code is 0.

**Why:** a Dec 2026 update died at "Required pdfkit installation failed" after the
server was already stopped, leaving the shop POS offline mid-service. The real npm
output was swallowed by a generic `throw`.

**How to apply:** run npm through `cmd /c "... 2>&1"` (or set EAP to Continue around the
call), judge success by `$LASTEXITCODE` plus a functional probe (can Node load the
module?), and always print the captured output on failure. Never make a refresh of an
already-working dependency fatal after services are stopped.
