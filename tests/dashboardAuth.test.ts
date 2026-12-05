import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startDashboard, type DashboardHandle } from "../src/dashboard/server.ts";
import { RunManager } from "../src/runner/runs.ts";
import { Scheduler } from "../src/runner/scheduler.ts";
import { ControlStore } from "../src/store/control.ts";
import { StateStore } from "../src/store/state.ts";
import { fakeSpawn } from "./fakeBot.ts";

let dir: string;
let store: StateStore;
let control: ControlStore;
let runs: RunManager;
let scheduler: Scheduler;
let server: DashboardHandle;
const clock = { t: 1_000_000 };

const base = () => `http://127.0.0.1:${server.port}`;
function call(method: string, p: string, opts: { token?: string | null; body?: unknown } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return fetch(`${base()}${p}`, {
    method,
    headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
}
const body = async (res: Response) => (await res.json()) as Record<string, unknown>;

async function setPassword(next = "first password", token?: string, current?: string) {
  const res = await call("PUT", "/api/auth/password", {
    token: token ?? null,
    body: { next, ...(current ? { current } : {}) },
  });
  expect(res.status).toBe(200);
  return String((await body(res)).token);
}

beforeEach(async () => {
  clock.t = 1_000_000;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-auth-"));
  store = new StateStore(dir);
  control = new ControlStore(dir);
  runs = new RunManager({ control, cwd: dir, dataDir: dir, spawnArgs: fakeSpawn });
  scheduler = new Scheduler(control, runs);
  fs.mkdirSync(path.join(dir, "screenshots"));
  fs.writeFileSync(path.join(dir, "screenshots", "a.png"), "png");
  fs.writeFileSync(path.join(dir, "cv.pdf"), "%PDF-1.4");
  server = await startDashboard({
    store,
    control,
    runs,
    scheduler,
    dataDir: dir,
    cvDir: dir,
    minScore: () => 70,
    profile: () => null,
    coverLetter: () => Promise.reject(new Error("unused")),
    tailoredCv: () => Promise.reject(new Error("unused")),
    port: 0,
    now: () => clock.t,
  });
});
afterEach(async () => {
  const active = runs.activeRun();
  if (active) {
    runs.stop(active.id);
    await runs.wait(active.id);
  }
  server.close();
  store.close();
  control.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("without a password", () => {
  it("leaves every route open and reports protection off", async () => {
    expect((await call("GET", "/api/summary")).status).toBe(200);
    expect((await call("PUT", "/api/settings", { body: { headless: true } })).status).toBe(200);
    expect(await body(await call("GET", "/api/auth"))).toEqual({
      enabled: false,
      unlocked: true,
      policy: { idleMinutes: 15, lockOnBlur: false, blurGraceSeconds: 30 },
      devtoolsAllowed: false,
      appearance: "system",
    });
  });
  it("reports developer tools as not allowed unless the dashboard was started to allow them", async () => {
    expect(await body(await call("GET", "/api/auth"))).toMatchObject({ devtoolsAllowed: false });
    await setPassword();
    expect(await body(await call("GET", "/api/auth"))).toMatchObject({ devtoolsAllowed: false });
    const dev = await startDashboard({
      store,
      control,
      runs,
      scheduler,
      dataDir: dir,
      cvDir: dir,
      minScore: () => 70,
      profile: () => null,
      coverLetter: () => Promise.reject(new Error("unused")),
      tailoredCv: () => Promise.reject(new Error("unused")),
      port: 0,
      allowDevtools: true,
    });
    try {
      const res = await fetch(`http://127.0.0.1:${dev.port}/api/auth`);
      expect(await body(res)).toMatchObject({ enabled: true, devtoolsAllowed: true });
    } finally {
      dev.close();
    }
  });

  it("refuses logins, removal, and policy changes", async () => {
    expect((await call("POST", "/api/auth/login", { body: { password: "x" } })).status).toBe(409);
    expect((await call("DELETE", "/api/auth/password", { body: { current: "x" } })).status).toBe(
      409,
    );
    expect((await call("PUT", "/api/auth/policy", { body: { idleMinutes: 5 } })).status).toBe(409);
  });
  it("rejects a short password", async () => {
    const res = await call("PUT", "/api/auth/password", { body: { next: "short" } });
    expect(res.status).toBe(400);
    expect((await body(res)).error).toContain("at least 8");
    expect(control.getAuth()).toBeNull();
  });
});

describe("with a password", () => {
  it("setting one unlocks this tab and locks every other request", async () => {
    const token = await setPassword();
    expect(control.getAuth()?.hash).toMatch(/^scrypt\$/);
    const locked = await call("GET", "/api/summary");
    expect(locked.status).toBe(401);
    expect(await body(locked)).toMatchObject({ code: "locked" });
    expect((await call("GET", "/api/summary", { token: "made-up" })).status).toBe(401);
    expect((await call("GET", "/api/summary", { token })).status).toBe(200);
    expect(await body(await call("GET", "/api/auth", { token }))).toMatchObject({
      enabled: true,
      unlocked: true,
    });
    expect(await body(await call("GET", "/api/auth"))).toMatchObject({ unlocked: false });
  });

  it("reports the appearance while locked, and saves it only with a session", async () => {
    const token = await setPassword();
    expect(await body(await call("GET", "/api/auth"))).toMatchObject({ appearance: "system" });
    const put = (t?: string) =>
      call("PUT", "/api/appearance", { token: t ?? null, body: { appearance: "light" } });
    expect((await put()).status).toBe(401);
    expect(control.getAppearance()).toBe("system");
    expect((await put(token)).status).toBe(200);
    expect(control.getAppearance()).toBe("light");
  });

  it("keeps the static page open", async () => {
    await setPassword();
    expect((await fetch(`${base()}/`)).status).toBe(200);
    expect((await fetch(`${base()}/app.js`)).status).toBe(200);
  });

  it("logs in with the right password only", async () => {
    await setPassword();
    const wrong = await call("POST", "/api/auth/login", { body: { password: "nope nope" } });
    expect(wrong.status).toBe(401);
    expect(await body(wrong)).toMatchObject({ code: "bad_password" });
    const ok = await call("POST", "/api/auth/login", { body: { password: "first password" } });
    expect(ok.status).toBe(200);
    const { token } = await body(ok);
    expect((await call("GET", "/api/summary", { token: String(token) })).status).toBe(200);
  });

  it("throttles guessing after 5 wrong passwords", async () => {
    await setPassword();
    for (let i = 0; i < 5; i++)
      expect(
        (await call("POST", "/api/auth/login", { body: { password: "wrong one" } })).status,
      ).toBe(401);
    const held = await call("POST", "/api/auth/login", { body: { password: "first password" } });
    expect(held.status).toBe(429);
    expect(await body(held)).toMatchObject({ code: "throttled", retryAfter: 30 });
    clock.t += 30_000;
    expect(
      (await call("POST", "/api/auth/login", { body: { password: "first password" } })).status,
    ).toBe(200);
  });

  it("lock ends the session", async () => {
    const token = await setPassword();
    expect((await call("POST", "/api/auth/lock", { token })).status).toBe(200);
    expect((await call("GET", "/api/summary", { token })).status).toBe(401);
  });

  it("locks after the idle time even while the page keeps polling", async () => {
    const token = await setPassword();
    for (let i = 0; i < 14; i++) {
      clock.t += 60_000;
      expect((await call("GET", "/api/summary", { token })).status).toBe(200);
    }
    expect((await call("POST", "/api/auth/activity", { token })).status).toBe(200);
    for (let i = 0; i < 15; i++) {
      clock.t += 60_000;
      expect((await call("GET", "/api/summary", { token })).status).toBe(200);
    }
    clock.t += 60_001;
    expect((await call("GET", "/api/summary", { token })).status).toBe(401);
  });

  it("asks for the password again before sensitive changes, for 5 minutes", async () => {
    const token = await setPassword();
    // Setting the password counts as confirming it; wait that window out.
    expect((await call("PUT", "/api/settings", { token, body: {} })).status).toBe(200);
    for (let i = 0; i < 6; i++) {
      clock.t += 60_000;
      await call("POST", "/api/auth/activity", { token });
    }
    for (const [method, p, b] of [
      ["PUT", "/api/settings", { headless: true }],
      ["PUT", "/api/criteria", { minMatchScore: 60 }],
      ["POST", "/api/schedules", { name: "x", cron: "0 2 * * *", task: { command: "report" } }],
      ["PUT", "/api/auth/policy", { idleMinutes: 5 }],
      ["PUT", "/api/sources/settings", { lever: ["palantir"] }],
      ["PUT", "/api/llm/settings", { anthropicApiKey: "sk-ant-api03-new-key-0000" }],
    ] as const) {
      const res = await call(method, p, { token, body: b });
      expect(res.status, p).toBe(403);
      expect(await body(res)).toMatchObject({ code: "confirm" });
    }
    expect((await call("GET", "/api/settings", { token })).status).toBe(200);
    const bad = await call("POST", "/api/auth/confirm", { token, body: { password: "nope nope" } });
    expect(bad.status).toBe(401);
    const ok = await call("POST", "/api/auth/confirm", {
      token,
      body: { password: "first password" },
    });
    expect(ok.status).toBe(200);
    expect((await call("PUT", "/api/settings", { token, body: { headless: true } })).status).toBe(
      200,
    );
    const policy = await call("PUT", "/api/auth/policy", {
      token,
      body: { idleMinutes: 5, lockOnBlur: true },
    });
    expect(await body(policy)).toEqual({ idleMinutes: 5, lockOnBlur: true, blurGraceSeconds: 30 });
    expect(control.getAuth()).toMatchObject({ idleMinutes: 5, lockOnBlur: true });
    for (let i = 0; i < 5; i++) {
      clock.t += 60_000;
      await call("POST", "/api/auth/activity", { token });
    }
    clock.t += 1;
    expect((await call("PUT", "/api/settings", { token, body: {} })).status).toBe(403);
  });

  it("asks for the password again before replacing the CV", async () => {
    const token = await setPassword();
    for (let i = 0; i < 6; i++) {
      clock.t += 60_000;
      await call("POST", "/api/auth/activity", { token });
    }
    const upload = () =>
      fetch(`${base()}/api/cv`, {
        method: "PUT",
        headers: { "content-type": "application/pdf", authorization: `Bearer ${token}` },
        body: "%PDF-1.7 replaced",
      });
    const refused = await upload();
    expect(refused.status).toBe(403);
    expect(await body(refused)).toMatchObject({ code: "confirm" });
    expect(fs.readFileSync(path.join(dir, "cv.pdf"), "utf8")).toBe("%PDF-1.4");
    await call("POST", "/api/auth/confirm", { token, body: { password: "first password" } });
    expect((await upload()).status).toBe(200);
    expect(fs.readFileSync(path.join(dir, "cv.pdf"), "utf8")).toBe("%PDF-1.7 replaced");
  });

  it("rejects unknown policy keys and bad values", async () => {
    const token = await setPassword();
    await call("POST", "/api/auth/confirm", { token, body: { password: "first password" } });
    expect((await call("PUT", "/api/auth/policy", { token, body: { hash: "x" } })).status).toBe(
      400,
    );
    expect(
      (await call("PUT", "/api/auth/policy", { token, body: { idleMinutes: -3 } })).status,
    ).toBe(400);
  });

  it("changing the password needs the current one and ends other sessions", async () => {
    const tab1 = await setPassword();
    const tab2 = String(
      (await body(await call("POST", "/api/auth/login", { body: { password: "first password" } })))
        .token,
    );
    const wrong = await call("PUT", "/api/auth/password", {
      token: tab1,
      body: { current: "wrong pass", next: "second password" },
    });
    expect(wrong.status).toBe(401);
    expect(
      (await call("PUT", "/api/auth/password", { body: { next: "second password" } })).status,
    ).toBe(401);
    const tab1New = await setPassword("second password", tab1, "first password");
    expect((await call("GET", "/api/summary", { token: tab2 })).status).toBe(401);
    expect((await call("GET", "/api/summary", { token: tab1 })).status).toBe(401);
    expect((await call("GET", "/api/summary", { token: tab1New })).status).toBe(200);
    expect(
      (await call("POST", "/api/auth/login", { body: { password: "second password" } })).status,
    ).toBe(200);
  });

  it("keeps the lock policy when the password changes", async () => {
    const token = await setPassword();
    await call("POST", "/api/auth/confirm", { token, body: { password: "first password" } });
    await call("PUT", "/api/auth/policy", { token, body: { idleMinutes: 3 } });
    await setPassword("second password", token, "first password");
    expect(control.getAuth()?.idleMinutes).toBe(3);
  });

  it("removing it needs the current password and opens everything again", async () => {
    const token = await setPassword();
    expect(
      (await call("DELETE", "/api/auth/password", { token, body: { current: "wrong pass" } }))
        .status,
    ).toBe(401);
    expect(
      (await call("DELETE", "/api/auth/password", { token, body: { current: "first password" } }))
        .status,
    ).toBe(200);
    expect(control.getAuth()).toBeNull();
    expect((await call("GET", "/api/summary")).status).toBe(200);
  });

  it("follows a password reset from the terminal at once", async () => {
    await setPassword();
    expect((await call("GET", "/api/summary")).status).toBe(401);
    control.setAuth(null);
    expect((await call("GET", "/api/summary")).status).toBe(200);
  });

  it("accepts the token in the URL only for files and live logs", async () => {
    const token = await setPassword();
    const shot = encodeURIComponent(path.join(dir, "screenshots", "a.png"));
    expect((await fetch(`${base()}/api/file?path=${shot}`)).status).toBe(401);
    expect((await fetch(`${base()}/api/file?path=${shot}&t=${token}`)).status).toBe(200);
    expect((await fetch(`${base()}/api/summary?t=${token}`)).status).toBe(401);
  });

  it("closes a live log stream when its session is locked", async () => {
    const token = await setPassword();
    await call("POST", "/api/auth/confirm", { token, body: { password: "first password" } });
    const started = await call("POST", "/api/runs", {
      token,
      body: { task: { command: "search" }, interactive: false },
    });
    const { run } = (await started.json()) as { run: { id: number } };
    expect((await fetch(`${base()}/api/runs/${run.id}/events`)).status).toBe(401);
    const stream = await fetch(`${base()}/api/runs/${run.id}/events?t=${token}`);
    expect(stream.status).toBe(200);
    const text = stream.text();
    await call("POST", "/api/auth/lock", { token });
    await expect(text).resolves.toContain('"type":"snapshot"');
  });
});
