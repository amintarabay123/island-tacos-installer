import { Router } from "express";
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { requireAdminAuth } from "./auth";

const router = Router();
const exec = promisify(execFile);
const stateDir = join(process.cwd(), "local-install", "update-state");
function read(name: string) {
  try { return JSON.parse(readFileSync(join(stateDir, name), "utf8").replace(/^\uFEFF/, "")); }
  catch { return null; }
}
const task = "IslandTacosUpdate";
router.get("/admin/update-status", requireAdminAuth, (_req, res) => {
  res.set("Cache-Control", "no-store");
  const request = read("request.json");
  const status = read("status.json");
  const latest = request && request.id !== status?.id ? { ...request, state: "queued", message: "Waiting for Windows to start the updater." } : status;
  res.json({ local: process.platform === "win32", job: latest });
});
router.post("/admin/run-update", requireAdminAuth, async (req, res) => {
  if (process.platform !== "win32") { res.status(501).json({ error: "Update from the local Windows admin." }); return; }
  if (req.body?.confirm !== true) { res.status(400).json({ error: "Confirm that updating will interrupt the POS." }); return; }
  mkdirSync(stateDir, { recursive: true });
  let lock: number | undefined;
  try {
    lock = openSync(join(stateDir, "launch.lock"), "wx");
  } catch { res.status(409).json({ error: "Another update launch is in progress. If this persists, inspect the PC." }); return; }
  try {
    // Fixed command only. Task Scheduler owns the updater, not the POS process it stops.
    const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; (Get-ScheduledTask -TaskName '${task}').State.ToString()`], { timeout: 10000, windowsHide: true });
    if (stdout.trim() !== "Ready") { res.status(409).json({ error: "The update task is running, disabled, or not ready. Check the PC." }); return; }
    const previous = read("request.json");
    const result = read("status.json");
    if (previous && (result?.id !== previous.id || !["succeeded", "failed"].includes(result?.state))) {
      res.status(409).json({ error: "The previous update has no confirmed result. Inspect it locally before another update." }); return;
    }
    const id = randomUUID();
    writeFileSync(join(stateDir, "request.json"), JSON.stringify({ id, createdAt: new Date().toISOString() }));
    // The durable pending request now prevents duplicate launches. Release this
    // short-lived lock before Windows can stop this API during task startup.
    closeSync(lock!);
    unlinkSync(join(stateDir, "launch.lock"));
    lock = undefined;
    try {
      await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; Start-ScheduledTask -TaskName '${task}'`], { timeout: 10000, windowsHide: true });
    } catch {
      // It might have started despite a timeout; do not mark it safe to retry.
      res.status(503).json({ error: "Task launch could not be confirmed. Check update status; do not retry blindly.", id }); return;
    }
    res.status(202).json({ ok: true, id });
  } catch {
    res.status(503).json({ error: "Remote update setup is required. On the PC, run local-install/update-task.ps1 -Install as Administrator using the POS Windows account." });
  } finally {
    if (lock !== undefined) {
      closeSync(lock);
      if (existsSync(join(stateDir, "launch.lock"))) unlinkSync(join(stateDir, "launch.lock"));
    }
  }
});
export default router;
