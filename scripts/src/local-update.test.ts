import { beforeEach, afterEach, expect, test, vi } from "vitest";
const mocks = vi.hoisted(() => ({ files: new Map<string, string>(), command: vi.fn(), locked: false }));
vi.mock("node:fs", () => ({
  existsSync: (p: string) => mocks.files.has(p),
  mkdirSync: vi.fn(),
  readFileSync: (p: string) => { if (!mocks.files.has(p)) throw Error("missing"); return mocks.files.get(p); },
  writeFileSync: (p: string, data: string) => mocks.files.set(p, data),
  openSync: (p: string) => { if (mocks.locked) throw Error("locked"); mocks.files.set(p, ""); return 1; },
  closeSync: vi.fn(),
  unlinkSync: (p: string) => mocks.files.delete(p),
}));
vi.mock("node:child_process", () => ({ execFile: (...args: any[]) => mocks.command(...args) }));
vi.mock("../../artifacts/api-server/src/routes/auth", () => ({ requireAdminAuth: (_req: any, res: any) => res.status(403).json({ error: "Admin access required" }) }));
import router from "../../artifacts/api-server/src/routes/local-update";
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const dir = `${process.cwd()}/local-install/update-state`;
beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  mocks.files.clear(); mocks.locked = false; mocks.command.mockReset();
  mocks.command.mockImplementation((_file, _args, _options, cb) => cb(null, { stdout: "Ready\n" }));
});
afterEach(() => Object.defineProperty(process, "platform", platform));
async function request(method: string, path: string, body: unknown = {}, auth = true) {
  const route = (router as any).stack.find((r: any) => r.route?.path === path && r.route.methods[method]).route;
  const result: any = { code: 200, body: null };
  const res: any = { status: (code: number) => { result.code = code; return res; }, set: () => res, json: (body: unknown) => { result.body = body; return res; } };
  await route.stack[auth ? route.stack.length - 1 : 0].handle({ body }, res, () => {});
  return result;
}
test("both routes have direct admin guards and anonymous requests never launch", async () => {
  expect((await request("post", "/admin/run-update", { confirm: true }, false)).code).toBe(403);
  expect((await request("get", "/admin/update-status", {}, false)).code).toBe(403);
  expect(mocks.command).not.toHaveBeenCalled();
});
test("cloud and unconfirmed requests never launch", async () => {
  expect((await request("post", "/admin/run-update")).code).toBe(400);
  Object.defineProperty(process, "platform", { value: "linux" });
  expect((await request("post", "/admin/run-update", { confirm: true })).code).toBe(501);
  expect(mocks.command).not.toHaveBeenCalled();
});
test("writes unique pending request before invoking fixed task", async () => {
  const response = await request("post", "/admin/run-update", { confirm: true, command: "untrusted" });
  expect(response.code).toBe(202);
  expect(JSON.parse(mocks.files.get(`${dir}/request.json`)!)).toMatchObject({ id: response.body.id });
  expect(JSON.stringify(mocks.command.mock.calls)).not.toContain("untrusted");
  expect(JSON.stringify(mocks.command.mock.calls)).toContain("Start-ScheduledTask");
  expect((await request("get", "/admin/update-status")).body.job.state).toBe("queued");
});
test("pending or ambiguous result blocks repeat launch, even if task is ready", async () => {
  mocks.files.set(`${dir}/request.json`, JSON.stringify({ id: "pending" }));
  mocks.files.set(`${dir}/status.json`, JSON.stringify({ id: "older", state: "succeeded" }));
  expect((await request("post", "/admin/run-update", { confirm: true })).code).toBe(409);
  expect(mocks.command).toHaveBeenCalledTimes(1);
});
test("task startup errors preserve request for inspection", async () => {
  mocks.command.mockImplementationOnce((_f, _a, _o, cb) => cb(null, { stdout: "Ready" }))
    .mockImplementationOnce((_f, _a, _o, cb) => cb(Error("timeout")));
  expect((await request("post", "/admin/run-update", { confirm: true })).code).toBe(503);
  expect(mocks.files.has(`${dir}/request.json`)).toBe(true);
});
test("missing task returns setup instructions without writing a request", async () => {
  mocks.command.mockImplementation((_f, _a, _o, cb) => cb(Error("missing")));
  const response = await request("post", "/admin/run-update", { confirm: true });
  expect(response.code).toBe(503);
  expect(response.body.error).toContain("-Install");
  expect(mocks.files.has(`${dir}/request.json`)).toBe(false);
});
test("a running task and concurrent launcher are rejected", async () => {
  mocks.command.mockImplementation((_f, _a, _o, cb) => cb(null, { stdout: "Running" }));
  expect((await request("post", "/admin/run-update", { confirm: true })).code).toBe(409);
  mocks.locked = true;
  expect((await request("post", "/admin/run-update", { confirm: true })).code).toBe(409);
});
test("status returns the actual matching terminal result", async () => {
  mocks.files.set(`${dir}/request.json`, JSON.stringify({ id: "job" }));
  mocks.files.set(`${dir}/status.json`, JSON.stringify({ id: "job", state: "failed", message: "Inspect PC" }));
  expect((await request("get", "/admin/update-status")).body.job).toMatchObject({ id: "job", state: "failed" });
});
