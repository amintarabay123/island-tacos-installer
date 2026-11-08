# Remote update activation

Publish first, then manually run the existing UPDATE.bat as Administrator once.
This downloads the new server/UI and `local-install/update-task.ps1`.

Outside service hours, in an elevated PowerShell window **using the same Windows
account that runs the POS/PM2**, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\IslandTacos\local-install\update-task.ps1 -Install
```

Keep that account signed in; locking the screen is OK. The task deliberately uses
an interactive token so setup never requests or saves a Windows password.
It does not support logged-out execution. Confirm the task account uses the same
PM2 home and PATH as the working manual updater before the first remote update.

System Monitor → Update → confirm starts the fixed Windows task. It downloads
the latest UPDATE.ps1 from the same production endpoint as UPDATE.bat and runs
it without the terminal-only prompts. Windows owns the task, independently of
the API and monitor that the update stops.

The authenticated status endpoint reports saved queued/running/succeeded/failed
results. Success requires the updater's successful exit, including migration,
downloads, PM2 start/save, and its post-restart health check. Merely seeing a
healthy API is not enough. Refresh the browser after success.

Failures require local inspection; there is **no automatic rollback**. The
updater still overwrites files and applies schema changes. Do not update during
service. Some failures deliberately leave the POS stopped rather than start a
potentially incompatible mixture of files/schema.

Logs: `local-install/update-state/last-update.log` (local only, not served by API).
The request and status JSON files survive API restarts. A missing terminal result
blocks another remote attempt. A technician should inspect Windows task state,
logs, PM2 and installed files before clearing a stale request/launch lock; do not
delete them blindly or rerun an update during an uncertain outcome.

Task Scheduler/Windows end-to-end operation must be verified on a non-trading
Windows installation. Linux development checks cannot establish live PC
permissions, account identity, or Task Scheduler behavior.
