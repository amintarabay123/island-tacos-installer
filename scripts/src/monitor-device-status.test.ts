import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

const source = readFileSync(resolve(process.cwd(), "../local-install/monitor.mjs"), "utf8");
const policy = source.slice(source.indexOf("function canAutoRepair("), source.indexOf("async function escalate("));
const pollCode = source.slice(source.indexOf("const state = {};"), source.indexOf("// ── Log-viewer HTTP server"));

function harness(disabled = false, pmResult: any = { ok: true }) {
  let failing = true;
  const events: any[] = [];
  const repairs = vi.fn();
  const escalation = vi.fn();
  const http = vi.fn(async (_url: string, _method?: string, _timeout?: number) => ({ ok: true }));
  const remove = vi.fn();
  const saved: any[] = [];
  const poll = runInNewContext(`${policy}\n${pollCode}\npoll`, {
    log: () => {}, API_PORT: "3001", CLOUD_URL: "https://example.test",
    PRINTER_IP: "192.0.2.1", PRINTER_PORT: 9100,
    SMS_GW_URL: "http://sms.test", SMS_DISABLED: disabled,
    checkPm2: async () => pmResult,
    checkPostgres: async () => ({ ok: true }),
    checkDisk: async () => ({ ok: true }),
    checkHttp: http,
    checkTcp: async () => ({ ok: !failing, error: failing ? "TCP timeout" : undefined }),
    appendEvent: (event: any) => events.push(event),
    attemptRepair: repairs, escalate: escalation,
    saveStatus: (status: any) => saved.push(status),
    nowIso: () => new Date().toISOString(),
    upsertMeta: { run: () => {} }, PLATFORM: "win32",
    process: { pid: 1, version: "v24" },
    db: { prepare: () => ({ run: remove }) },
  });
  return { poll, events, repairs, escalation, http, remove, saved, recover: () => { failing = false; } };
}

describe("Device monitor reporting", () => {
  it("does not restart for unavailable PM2 status when HTTP responds, but retains warnings", async () => {
    const h = harness(false, { ok: false, checkUnavailable: true, error: "pm2 query unavailable" });
    await h.poll(); await h.poll(); await h.poll();
    expect(h.repairs).not.toHaveBeenCalled();
    expect(h.events.some(e => e.service === "api-process" && e.message.includes("restart skipped"))).toBe(true);
    expect(h.saved.find(s => s.id === "api-process").ok).toBe(false);
    expect(h.escalation).toHaveBeenCalledWith("api-process", expect.stringContaining("API HTTP check passed"), true);
  });
  it("preserves recovery when HTTP also fails", async () => {
    const h = harness(false, { ok: false, checkUnavailable: true });
    h.http.mockResolvedValue({ ok: false });
    await h.poll();
    expect(h.repairs).toHaveBeenCalledWith("api-process");
    expect(h.repairs).toHaveBeenCalledWith("api-http");
  });
  it("does not suppress confirmed process-state failures", async () => {
    const h = harness(false, { ok: false, error: "PM2 status=errored" });
    await h.poll();
    expect(h.repairs).toHaveBeenCalledWith("api-process");
  });
  it("classifies command/parse failures without exposing command output", async () => {
    const checkCode = source.slice(source.indexOf("async function checkPm2()"), source.indexOf("/**\n * PostgreSQL health"));
    for (const execAsync of [
      async () => { throw Object.assign(new Error("sensitive command output"), { code: "ETIMEDOUT", killed: true, signal: "SIGTERM" }); },
      async () => ({ stdout: "sensitive invalid JSON" }),
    ]) {
      const check = runInNewContext(`${checkCode}\ncheckPm2`, { execAsync });
      const result = await check();
      expect(result.checkUnavailable).toBe(true);
      expect(result.error).not.toContain("sensitive");
      expect(result.error).toContain("timeoutMs");
    }
  });
  it("disables local SMS in both processes even with stale SMS configuration", () => {
    const config = readFileSync(resolve(process.cwd(), "../local-install/ecosystem.config.cjs"), "utf8");
    const module = { exports: {} as any };
    runInNewContext(config, {
      module, __dirname: "/test/local-install",
      require: (name: string) => name === "path"
        ? { resolve: () => "/test", join: (...parts: string[]) => parts.join("/") }
        : { existsSync: () => true, readFileSync: () => "SMS_DISABLED=false\nMETA_WHATSAPP_ENABLED=true\n" },
    });
    expect(module.exports.apps).toHaveLength(2);
    for (const app of module.exports.apps) {
      expect(app.env.SMS_DISABLED).toBe("true");
      expect(app.env.META_WHATSAPP_ENABLED).toBe("true");
    }
  });
  it("reports real printer failures without pretending to repair hardware", async () => {
    const h = harness();
    await h.poll();
    expect(h.saved.find(s => s.id === "printer").ok).toBe(false);
    expect(h.repairs).not.toHaveBeenCalled();
    h.recover();
    await h.poll();
    expect(h.events.at(-1).message).toContain("no repair was performed");
  });
  it("still escalates persistent printer failures on the third check", async () => {
    const h = harness();
    await h.poll(); await h.poll(); await h.poll();
    expect(h.repairs).not.toHaveBeenCalled();
    expect(h.escalation).toHaveBeenCalledWith("printer", "TCP timeout");
  });
  it("skips disabled SMS and removes its stale status without probing it", async () => {
    const h = harness(true);
    await h.poll();
    expect(h.http.mock.calls.some(args => String(args[0]).includes("sms.test"))).toBe(false);
    expect(h.remove).toHaveBeenCalledWith("sms-gateway");
  });
  it("preserves configured, enabled SMS monitoring", async () => {
    const h = harness();
    await h.poll();
    expect(h.http).toHaveBeenCalledWith("http://sms.test/health", "GET", 3000);
    expect(h.remove).not.toHaveBeenCalled();
  });
  it("limits automatic repair to the existing API and database services", () => {
    const canRepair = runInNewContext(`${policy}\ncanAutoRepair`);
    for (const id of ["api-process", "api-http", "postgres"]) expect(canRepair(id)).toBe(true);
    for (const id of ["printer", "sms-gateway", "disk", "internet"]) expect(canRepair(id)).toBe(false);
  });
});
