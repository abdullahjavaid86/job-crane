import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { coverLetterPath } from "../src/apply/coverLetter.ts";
import { tailoredCvPaths } from "../src/cv/tailor.ts";
import { startDashboard, type DashboardHandle } from "../src/dashboard/server.ts";
import { acquireLock } from "../src/runner/lock.ts";
import { RunManager } from "../src/runner/runs.ts";
import { Scheduler } from "../src/runner/scheduler.ts";
import { ControlStore } from "../src/store/control.ts";
import { StateStore } from "../src/store/state.ts";
import type { Job, Profile } from "../src/types.ts";
import { fakeSpawn } from "./fakeBot.ts";
import { job, testProfile } from "./helpers.ts";

let dir: string;
let store: StateStore;
let control: ControlStore;
let runs: RunManager;
let scheduler: Scheduler;
let server: DashboardHandle;
let profile: Profile | null = testProfile;
const letterCalls: Array<[string, boolean]> = [];
const base = () => `http://127.0.0.1:${server.port}`;

const send = (method: string, p: string, body?: unknown) =>
  fetch(`${base()}${p}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
const getJson = async <T = Record<string, unknown>>(p: string) =>
  (await (await fetch(`${base()}${p}`)).json()) as T;

const file = (p: string) => fetch(`${base()}/api/file?path=${encodeURIComponent(p)}`);

/** Raw request, for headers fetch will not let us set (Host, Origin). */
function raw(p: string, headers: Record<string, string>, method = "GET"): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: server.port, path: p, method, headers },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end(method === "GET" ? undefined : "{}");
  });
}

const verdict = (jobId: string, score: number, eligible = true) => ({
  jobId,
  score,
  eligible,
  eligibilityReason: eligible ? "" : "EU only",
  rateCheck: "unknown" as const,
  estimatedHourlyUsd: null,
  employmentTypeOk: true,
  workModeOk: true,
  strengths: [],
  gaps: [],
  recommendation: "skip" as const,
});

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-dash-"));
  store = new StateStore(dir);
  control = new ControlStore(dir);
  runs = new RunManager({ control, cwd: dir, dataDir: dir, spawnArgs: fakeSpawn });
  scheduler = new Scheduler(control, runs);
  store.upsertJobs([
    job({ id: "a", title: "A", company: "Acme" }),
    job({ id: "b", title: "B", company: "Acme" }),
    job({ id: "c", title: "C", company: "Acme" }),
  ]);
  store.setMatch(verdict("a", 90));
  store.setMatch(verdict("b", 65));
  store.setMatch(verdict("c", 80, false));
  fs.mkdirSync(path.join(dir, "screenshots"));
  fs.writeFileSync(path.join(dir, "screenshots", "a.png"), "png");
  fs.mkdirSync(path.join(dir, "cover-letters"));
  fs.writeFileSync(coverLetterPath(dir, "c"), "saved");
  const cv = tailoredCvPaths(dir, "a", "Ada Khan");
  fs.mkdirSync(cv.dir, { recursive: true });
  fs.writeFileSync(cv.pdf, "%PDF-1.4");
  fs.writeFileSync(path.join(dir, "cv.pdf"), "%PDF-1.4 the user's CV");
  store.recordApplication({
    jobId: "a",
    status: "login_required",
    at: "2026-01-01T00:00:00Z",
    method: "linkedin",
    notes: "Login required",
    screenshot: path.join(dir, "screenshots", "a.png"),
    coverLetterPath: null,
  });
  server = await startDashboard({
    store,
    control,
    runs,
    scheduler,
    dataDir: dir,
    cvDir: dir,
    minScore: () => 70,
    profile: () => profile,
    coverLetter: async (j: Job, regenerate: boolean) => {
      letterCalls.push([j.id, regenerate]);
      if (j.id === "b") throw new Error("model unavailable");
      return { path: coverLetterPath(dir, j.id), text: `letter for ${j.title}` };
    },
    tailoredCv: async (j: Job) => {
      if (j.id === "b") throw new Error("no CV found");
      return { pdfPath: tailoredCvPaths(dir, j.id, "Ada Khan").pdf };
    },
    port: 0,
    instanceId: "test-instance",
  });
});
afterAll(async () => {
  scheduler.stopAll();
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

describe("dashboard pages and guard", () => {
  it("serves the app shell, script, and styles", async () => {
    const page = await fetch(`${base()}/`);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain('<script src="/app.js">');
    expect((await fetch(`${base()}/app.js`)).headers.get("content-type")).toContain("javascript");
    expect((await fetch(`${base()}/app.css`)).headers.get("content-type")).toContain("text/css");
    const logo = await fetch(`${base()}/logo.svg`);
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toContain("image/svg+xml");
    expect(await logo.text()).toContain('aria-label="Jobcrane"');
  });
  it("refuses other hosts, other origins, and non-JSON changes", async () => {
    expect(await raw("/api/summary", { host: "evil.example:80" })).toBe(403);
    expect(await raw("/api/summary", { host: `localhost:${server.port}` })).toBe(200);
    expect(
      await raw(
        "/api/runs",
        {
          host: `127.0.0.1:${server.port}`,
          origin: "https://evil.example",
          "content-type": "application/json",
        },
        "POST",
      ),
    ).toBe(403);
    expect(
      await raw(
        "/api/runs",
        { host: `127.0.0.1:${server.port}`, "content-type": "text/plain" },
        "POST",
      ),
    ).toBe(415);
  });
  it("404s unknown routes and non-numeric ids", async () => {
    expect((await fetch(`${base()}/api/nope`)).status).toBe(404);
    expect((await fetch(`${base()}/api/runs/abc`)).status).toBe(404);
    expect((await fetch(`${base()}/api/runs/0`)).status).toBe(404);
  });
});

describe("jobs and applications", () => {
  it("summarises with the current threshold", async () => {
    expect(await getJson("/api/summary")).toMatchObject({
      minScore: 70,
      jobs: 3,
      matched: 3,
      queued: 1,
      applications: 1,
      needsYou: 1,
      activeRun: null,
      nextSchedule: null,
    });
  });
  it("lists matches with saved letters and tailored CVs", async () => {
    const page = await getJson<{ items: Array<Record<string, unknown>> }>("/api/matches");
    expect(
      page.items.map((x) => [
        x.jobId,
        x.qualifies,
        x.applicationStatus,
        x.hasCoverLetter,
        x.cvUrl !== null,
      ]),
    ).toEqual([
      ["a", true, "login_required", false, true],
      ["c", false, null, true, false],
      ["b", false, null, false, false],
    ]);
  });
  it("filters, sorts, and pages matches on the server", async () => {
    type Page = {
      items: Array<{ jobId: string }>;
      total: number;
      page: number;
      pages: number;
      pageSize: number;
      sources: string[];
    };
    const ids = (p: Page) => p.items.map((x) => x.jobId);
    const p1 = await getJson<Page>("/api/matches?sort=title&dir=asc&pageSize=2");
    expect([ids(p1), p1.total, p1.page, p1.pages, p1.sources]).toEqual([
      ["a", "b"],
      3,
      1,
      2,
      ["test"],
    ]);
    expect(ids(await getJson<Page>("/api/matches?sort=title&dir=asc&pageSize=2&page=2"))).toEqual([
      "c",
    ]);
    expect(ids(await getJson<Page>("/api/matches?view=queued"))).toEqual(["a"]);
    expect(ids(await getJson<Page>("/api/matches?q=B&status=none"))).toEqual(["b"]);
    expect(ids(await getJson<Page>("/api/matches?minScore=80&source="))).toEqual(["a", "c"]);
  });
  it("moves a page past the end back to the last page", async () => {
    const p = await getJson<{ page: number; items: unknown[] }>("/api/matches?pageSize=2&page=9");
    expect([p.page, p.items.length]).toEqual([2, 1]);
  });
  it("rejects bad match queries", async () => {
    for (const qs of ["sort=id", "dir=up", "view=mine", "page=0", "pageSize=500", "minScore=abc"])
      expect((await fetch(`${base()}/api/matches?${qs}`)).status, qs).toBe(400);
  });
  it("adds, edits, lists, and deletes notes on a job", async () => {
    const created = await send("POST", "/api/jobs/b/notes", { body: "  Recruiter replied  " });
    expect(created.status).toBe(201);
    const note = (await created.json()) as { id: number; body: string; jobId: string };
    expect(note).toMatchObject({ jobId: "b", body: "Recruiter replied" });
    await send("POST", "/api/jobs/b/notes", { body: "Second" });
    expect(
      (await getJson<Array<{ body: string }>>("/api/jobs/b/notes")).map((n) => n.body),
    ).toEqual(["Second", "Recruiter replied"]);
    const counted = await getJson<{ items: Array<{ noteCount: number }> }>("/api/matches?q=B");
    expect(counted.items[0]?.noteCount).toBe(2);

    const edited = await send("PUT", `/api/notes/${note.id}`, { body: "Interview on Monday" });
    expect(((await edited.json()) as { body: string }).body).toBe("Interview on Monday");
    expect((await send("DELETE", `/api/notes/${note.id}`, {})).status).toBe(200);
    expect((await send("DELETE", `/api/notes/${note.id}`, {})).status).toBe(404);
    expect((await send("PUT", `/api/notes/${note.id}`, { body: "x" })).status).toBe(404);
  });
  it("refuses empty notes and notes on unknown jobs", async () => {
    expect((await send("POST", "/api/jobs/b/notes", { body: "   " })).status).toBe(400);
    expect((await send("POST", "/api/jobs/b/notes", {})).status).toBe(400);
    expect((await send("POST", "/api/jobs/b/notes", { body: "x".repeat(5001) })).status).toBe(400);
    expect((await send("POST", "/api/jobs/zzz/notes", { body: "hi" })).status).toBe(404);
    expect((await fetch(`${base()}/api/jobs/zzz/notes`)).status).toBe(404);
    expect((await send("DELETE", "/api/notes/abc", {})).status).toBe(404);
  });
  it("lists open applications joined with job info", async () => {
    const page = await getJson<{ items: Array<Record<string, unknown>>; total: number }>(
      "/api/applications",
    );
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      jobId: "a",
      title: "A",
      status: "login_required",
      score: 90,
    });
    expect(page.items[0]!.cvUrl).toMatch(/^\/api\/file\?path=.*Ada-Khan-CV\.pdf$/);
  });
  it("serves screenshots and CVs only from the data directory", async () => {
    const png = await file(path.join(dir, "screenshots", "a.png"));
    expect(png.headers.get("content-type")).toBe("image/png");
    const pdf = await file(tailoredCvPaths(dir, "a", "Ada Khan").pdf);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect((await file(path.join(dir, "jobcrane.sqlite"))).status).toBe(404);
    expect((await file(path.join(dir, "screenshots", "..", "..", "x"))).status).toBe(404);
    expect((await file(path.join(dir, "cvs", "missing.pdf"))).status).toBe(404);
  });
  it("changes an application status with a note", async () => {
    expect(
      (await send("POST", "/api/applications/a/status", { status: "applied", note: "by hand" }))
        .status,
    ).toBe(200);
    expect(store.listApplications().find((x) => x.jobId === "a")!.notes).toMatch(
      /manual → applied\] by hand/,
    );
    expect((await send("POST", "/api/applications/zzz/status", { status: "applied" })).status).toBe(
      404,
    );
    expect((await send("POST", "/api/applications/a/status", { status: "bogus" })).status).toBe(
      400,
    );
    expect((await send("POST", "/api/applications/a/status", "{not json")).status).toBe(400);
  });
  it("serves contact details, or 404 before a profile exists", async () => {
    expect(await getJson("/api/profile")).toMatchObject({
      fullName: "Ada Khan",
      location: "Lahore, Pakistan",
    });
    profile = null;
    expect((await fetch(`${base()}/api/profile`)).status).toBe(404);
    profile = testProfile;
  });
  it("writes cover letters and tailored CVs on demand, reporting failures", async () => {
    expect(await (await send("POST", "/api/jobs/a/cover-letter", {})).json()).toEqual({
      text: "letter for A",
    });
    await send("POST", "/api/jobs/a/cover-letter", { regenerate: true });
    expect(letterCalls).toEqual([
      ["a", false],
      ["a", true],
    ]);
    const failed = await send("POST", "/api/jobs/b/cover-letter", {});
    expect([failed.status, await failed.json()]).toEqual([500, { error: "model unavailable" }]);
    const cv = (await (await send("POST", "/api/jobs/a/cv", {})).json()) as { url: string };
    expect(cv.url).toMatch(/Ada-Khan-CV\.pdf$/);
    expect((await send("POST", "/api/jobs/b/cv", {})).status).toBe(500);
    expect((await send("POST", "/api/jobs/zzz/cv", {})).status).toBe(404);
  });
});

describe("settings and criteria", () => {
  it("merges run settings and explains invalid ones", async () => {
    expect(await getJson("/api/settings")).toMatchObject({ provider: "anthropic", tailorCv: true });
    expect(await (await send("PUT", "/api/settings", { tailorCv: false })).json()).toMatchObject({
      provider: "anthropic",
      tailorCv: false,
    });
    const bad = await send("PUT", "/api/settings", { provider: "openai" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/^provider:/);
    expect((await send("PUT", "/api/settings", { nope: 1 })).status).toBe(400);
  });
  it("saves criteria to criteria.json after validating them", async () => {
    expect(await getJson("/api/criteria")).toMatchObject({ minMatchScore: 70 });
    expect((await send("PUT", "/api/criteria", { minMatchScore: 60 })).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "criteria.json"), "utf8"))).toMatchObject({
      minMatchScore: 60,
    });
    expect((await send("PUT", "/api/criteria", { minMatchScore: "high" })).status).toBe(400);
  });
});

describe("schedules", () => {
  const body = {
    name: "Mornings",
    cron: "0 9 * * 1-5",
    timezone: "Asia/Karachi",
    task: { command: "report" },
  };
  it("creates, lists with next run, updates, fires, and deletes schedules", async () => {
    const created = await send("POST", "/api/schedules", body);
    expect(created.status).toBe(201);
    const s = (await created.json()) as { id: number; nextRun: string | null; enabled: boolean };
    expect(s.enabled).toBe(true);
    expect(s.nextRun).not.toBeNull();
    expect(
      (await getJson<{ nextSchedule: { name: string } }>("/api/summary")).nextSchedule.name,
    ).toBe("Mornings");

    const paused = (await (
      await send("PUT", `/api/schedules/${s.id}`, { ...body, enabled: false })
    ).json()) as { nextRun: string | null };
    expect(paused.nextRun).toBeNull();

    const fired = (await (await send("POST", `/api/schedules/${s.id}/run`, {})).json()) as {
      run: { id: number; trigger: string };
    };
    expect(fired.run.trigger).toBe("schedule");
    await runs.wait(fired.run.id);
    const list = await getJson<Array<{ lastRun: { status: string } }>>("/api/schedules");
    expect(list[0]!.lastRun.status).toBe("succeeded");

    expect((await send("DELETE", `/api/schedules/${s.id}`, {})).status).toBe(200);
    expect((await send("DELETE", `/api/schedules/${s.id}`, {})).status).toBe(404);
    expect((await send("POST", `/api/schedules/${s.id}/run`, {})).status).toBe(404);
  });
  it("rejects bad cron expressions, tasks, and names", async () => {
    expect((await send("POST", "/api/schedules", { ...body, cron: "every morning" })).status).toBe(
      400,
    );
    expect(
      (await send("POST", "/api/schedules", { ...body, task: { command: "rm" } })).status,
    ).toBe(400);
    expect((await send("POST", "/api/schedules", { ...body, name: "" })).status).toBe(400);
    expect((await send("PUT", "/api/schedules/999", body)).status).toBe(404);
  });
  it("previews cron expressions", async () => {
    const ok = (await (await send("POST", "/api/cron/check", { cron: "0 */6 * * *" })).json()) as {
      ok: boolean;
      next: string[];
    };
    expect(ok.ok).toBe(true);
    expect(ok.next).toHaveLength(5);
    expect(await (await send("POST", "/api/cron/check", { cron: "nope" })).json()).toMatchObject({
      ok: false,
    });
  });
});

describe("runs", () => {
  it("starts a run, streams its log as server-sent events, and stores it", async () => {
    const res = await send("POST", "/api/runs", {
      task: { command: "report" },
      interactive: false,
    });
    expect(res.status).toBe(202);
    const { run } = (await res.json()) as { run: { id: number } };
    const stream = await fetch(`${base()}/api/runs/${run.id}/events`);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const text = await stream.text();
    const events = text
      .split("\n\n")
      .filter((e) => e.startsWith("data: "))
      .map((e) => JSON.parse(e.slice(6)) as { type: string; run?: { status: string } });
    expect(events[0]!.type).toBe("snapshot");
    expect(events.at(-1)).toMatchObject({ type: "status", run: { status: "succeeded" } });
    const snap = await getJson<{ log: string; run: { status: string } }>(`/api/runs/${run.id}`);
    expect(snap.log).toContain("line two");
    const list = await getJson<{ runs: Array<{ id: number }> }>("/api/runs");
    expect(list.runs[0]!.id).toBe(run.id);
  });
  it("answers the bot's question and refuses a second run while one is going", async () => {
    const { run } = (await (
      await send("POST", "/api/runs", { task: { command: "apply" } })
    ).json()) as { run: { id: number } };
    expect((await send("POST", "/api/runs", { task: { command: "report" } })).status).toBe(409);
    for (let i = 0; i < 100 && !runs.snapshot(run.id)?.question; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect((await getJson<{ question: string }>(`/api/runs/${run.id}`)).question).toBe(
      "Submit? [y]",
    );
    expect((await send("POST", `/api/runs/${run.id}/answer`, { answer: "Y" })).status).toBe(200);
    expect((await send("POST", `/api/runs/${run.id}/answer`, { answer: "y" })).status).toBe(409);
    await runs.wait(run.id);
    expect((await getJson<{ log: string }>(`/api/runs/${run.id}`)).log).toContain('got "y"');
  });
  it("stops a run", async () => {
    const { run } = (await (
      await send("POST", "/api/runs", { task: { command: "search" } })
    ).json()) as { run: { id: number } };
    expect((await send("POST", `/api/runs/${run.id}/stop`, {})).status).toBe(200);
    expect((await runs.wait(run.id))?.status).toBe("stopped");
    expect((await send("POST", `/api/runs/${run.id}/stop`, {})).status).toBe(409);
  });
  it("pages run history newest first with a total", async () => {
    type Runs = { runs: Array<{ id: number }>; total: number };
    const all = await getJson<Runs>("/api/runs");
    expect(all.total).toBeGreaterThanOrEqual(2);
    const second = await getJson<Runs>("/api/runs?limit=1&offset=1");
    expect([second.runs.map((r) => r.id), second.total]).toEqual([[all.runs[1]!.id], all.total]);
    expect((await fetch(`${base()}/api/runs?limit=0`)).status).toBe(400);
    expect((await fetch(`${base()}/api/runs?offset=-1`)).status).toBe(400);
  });
  it("validates the task", async () => {
    expect(
      (await send("POST", "/api/runs", { task: { command: "search", sources: ["--evil"] } }))
        .status,
    ).toBe(400);
    expect((await send("POST", "/api/runs", {})).status).toBe(400);
  });
});

describe("runs started from a terminal", () => {
  it("show up in the summary and block starting another run", async () => {
    const release = acquireLock(dir, "apply");
    try {
      const s = await getJson<{ lockedBy: { command: string } | null }>("/api/summary");
      expect(s.lockedBy?.command).toBe("apply");
      const res = await send("POST", "/api/runs", { task: { command: "report" } });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/Another bot run is going/);
    } finally {
      release();
    }
    expect((await getJson<{ lockedBy: unknown }>("/api/summary")).lockedBy).toBeNull();
  });
});

const userCv = () => path.join(dir, "cv.pdf");
const upload = (bytes: Buffer | string, type = "application/pdf") =>
  fetch(`${base()}/api/cv`, {
    method: "PUT",
    headers: { "content-type": type },
    body: typeof bytes === "string" ? bytes : new Uint8Array(bytes),
  });

describe("CV upload", () => {
  it("reports the CV in its own route and in the summary", async () => {
    const cv = await getJson("/api/cv");
    expect(cv).toMatchObject({ present: true, name: "cv.pdf" });
    expect((await getJson<{ cv: unknown }>("/api/summary")).cv).toEqual(cv);
  });

  it("replaces cv.pdf with an uploaded PDF", async () => {
    const before = fs.readFileSync(userCv());
    try {
      const res = await upload(Buffer.from("%PDF-1.7 new CV"));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ present: true, name: "cv.pdf", size: 15 });
      expect(fs.readFileSync(userCv(), "utf8")).toBe("%PDF-1.7 new CV");
    } finally {
      fs.writeFileSync(userCv(), before);
    }
  });

  it("refuses other files and keeps the old CV", async () => {
    const before = fs.readFileSync(userCv(), "utf8");
    const notPdf = await upload("PK zip file");
    expect(notPdf.status).toBe(400);
    expect(((await notPdf.json()) as { error: string }).error).toMatch(/not a PDF/);
    expect((await upload("%PDF-1.7", "text/plain")).status).toBe(415);
    expect((await upload("%PDF-1.7", "application/pdf; charset=x")).status).toBe(200);
    fs.writeFileSync(userCv(), before);
    const big = await upload(Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)]));
    expect(big.status).toBe(413);
    expect(fs.readFileSync(userCv(), "utf8")).toBe(before);
  });

  it("only takes PDF bodies on the CV route", async () => {
    const res = await fetch(`${base()}/api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/pdf" },
      body: "%PDF-",
    });
    expect(res.status).toBe(415);
  });

  it("refuses runs, letters, and tailored CVs without a CV", async () => {
    const aside = `${userCv()}.aside`;
    fs.renameSync(userCv(), aside);
    try {
      expect(await getJson("/api/cv")).toEqual({
        present: false,
        name: null,
        size: null,
        updatedAt: null,
      });
      for (const [p, body] of [
        ["/api/runs", { task: { command: "report" } }],
        ["/api/jobs/a/cover-letter", {}],
        ["/api/jobs/a/cv", {}],
      ] as const) {
        const res = await send("POST", p, body);
        expect(res.status, p).toBe(409);
        expect(await res.json()).toMatchObject({ code: "no_cv", error: "Upload your CV first." });
      }
      // Signing in to a job site does not read the CV.
      const login = await send("POST", "/api/runs", { task: { command: "login", site: "yc" } });
      expect(login.status).toBe(202);
      await runs.wait(((await login.json()) as { run: { id: number } }).run.id);
    } finally {
      fs.renameSync(aside, userCv());
    }
  });
});

describe("job site settings", () => {
  it("returns keys masked and merges changes", async () => {
    const first = await send("PUT", "/api/sources/settings", {
      adzuna: { appId: "app-1", appKey: "abcdefgh-1234", country: "de" },
      greenhouse: ["gitlab"],
    });
    expect(first.status).toBe(200);
    const saved = await getJson<Record<string, unknown>>("/api/sources/settings");
    expect(saved).toMatchObject({
      adzuna: { appId: "app-1", appKey: { set: true, last4: "1234" }, country: "de" },
      greenhouse: ["gitlab"],
    });
    expect(JSON.stringify(saved)).not.toContain("abcdefgh");
    await send("PUT", "/api/sources/settings", { greenhouse: [] });
    expect(control.getSourceSettings().adzuna.appKey).toBe("abcdefgh-1234");
    const meta = await getJson<{ sources: Array<{ name: string; setup: string }> }>("/api/meta");
    expect(meta.sources.find((s) => s.name === "adzuna")?.setup).toBe("ready");
    expect(meta.sources.find((s) => s.name === "greenhouse")?.setup).toBe("needs_companies");
  });
  it("rejects bad slugs and unknown fields", async () => {
    expect((await send("PUT", "/api/sources/settings", { lever: ["Not A Slug"] })).status).toBe(
      400,
    );
    expect((await send("PUT", "/api/sources/settings", { monster: {} })).status).toBe(400);
  });
});

describe("instance id", () => {
  it("is reported by GET /api/auth, so the app can tell this dashboard from another", async () => {
    const auth = await getJson<{ instanceId?: string }>("/api/auth");
    expect(auth.instanceId).toBe("test-instance");
  });
});

describe("browser status", () => {
  it("says which browser runs will use", async () => {
    const b = await getJson<{ choice: string; name: string }>("/api/browser");
    expect(["chrome", "msedge", "bundled", "none"]).toContain(b.choice);
    expect(b.name.length).toBeGreaterThan(0);
  });
  it("keeps the download out of the run and schedule pickers", async () => {
    const meta = await getJson<{ commands: Array<{ command: string }> }>("/api/meta");
    expect(meta.commands.map((c) => c.command)).not.toContain("browser_install");
  });
});

describe("LLM key settings", () => {
  it("never returns the key, keeps it when absent, clears it on null", async () => {
    const key = "sk-ant-api03-secretsecret-9z9z";
    expect((await send("PUT", "/api/llm/settings", { anthropicApiKey: key })).status).toBe(200);
    const saved = await getJson<Record<string, unknown>>("/api/llm/settings");
    expect(saved).toEqual({ anthropicApiKey: { set: true, last4: "9z9z" } });
    expect((await send("PUT", "/api/llm/settings", {})).status).toBe(200);
    expect(control.getLlmSettings().anthropicApiKey).toBe(key);
    const cleared = await send("PUT", "/api/llm/settings", { anthropicApiKey: null });
    expect(JSON.stringify(await cleared.json())).not.toContain("secret");
    expect(control.getLlmSettings().anthropicApiKey).toBe("");
  });
  it("uses a saved key at once in the dashboard itself (cover letters, tailored CVs)", async () => {
    const saved = {
      key: process.env.ANTHROPIC_API_KEY,
      marker: process.env.JOBCRANE_KEY_FROM_SETTINGS,
    };
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.JOBCRANE_KEY_FROM_SETTINGS;
    try {
      await send("PUT", "/api/llm/settings", { anthropicApiKey: "sk-ant-api03-now-in-use-1234" });
      expect(process.env.ANTHROPIC_API_KEY).toBe("sk-ant-api03-now-in-use-1234");
      await send("PUT", "/api/llm/settings", { anthropicApiKey: null });
      expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    } finally {
      if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved.key;
      if (saved.marker === undefined) delete process.env.JOBCRANE_KEY_FROM_SETTINGS;
      else process.env.JOBCRANE_KEY_FROM_SETTINGS = saved.marker;
    }
  });
  it("rejects unknown fields and a non-string key", async () => {
    expect((await send("PUT", "/api/llm/settings", { openai: "x" })).status).toBe(400);
    expect((await send("PUT", "/api/llm/settings", { anthropicApiKey: 7 })).status).toBe(400);
  });
});

describe("appearance", () => {
  it("is System by default, reported by the open auth route, and saved by PUT", async () => {
    expect(await getJson("/api/auth")).toMatchObject({ appearance: "system" });
    const res = await send("PUT", "/api/appearance", { appearance: "dark" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ appearance: "dark" });
    expect(control.getAppearance()).toBe("dark");
    expect(await getJson("/api/auth")).toMatchObject({ appearance: "dark" });
    await send("PUT", "/api/appearance", { appearance: "system" });
  });
  it("rejects other values and unknown fields", async () => {
    expect((await send("PUT", "/api/appearance", { appearance: "blue" })).status).toBe(400);
    expect((await send("PUT", "/api/appearance", { appearance: "dark", x: 1 })).status).toBe(400);
    expect((await send("PUT", "/api/appearance", {})).status).toBe(400);
    expect(control.getAppearance()).toBe("system");
  });
});

describe("sign-in runs", () => {
  it("are not offered in the run and schedule pickers", async () => {
    const meta = await getJson<{ commands: Array<{ command: string }> }>("/api/meta");
    expect(meta.commands.map((c) => c.command)).not.toContain("login");
    expect(await getJson("/api/meta")).toMatchObject({
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
    });
  });
  it("report each site's last sign-in check", async () => {
    control.setLogin("wellfound", { signedIn: true, checkedAt: "2026-12-01T00:00:00.000Z" });
    expect(await getJson("/api/sources/logins")).toMatchObject({
      sites: expect.arrayContaining([
        {
          site: "wellfound",
          label: "Wellfound",
          status: { signedIn: true, checkedAt: "2026-12-01T00:00:00.000Z" },
        },
        { site: "yc", label: "Y Combinator", status: null },
      ]),
    });
  });
});

// Last: it adds jobs and applications that the tests above don't expect.
describe("open applications, paged", () => {
  type Page = {
    items: Array<{ jobId: string }>;
    total: number;
    next: string | null;
    prev: string | null;
  };
  it("pages three at a time with cursors, forward and back", async () => {
    store.upsertJobs(Array.from({ length: 6 }, (_, i) => job({ id: `p${i}`, title: `P${i}` })));
    for (let i = 0; i < 6; i++)
      store.recordApplication({
        jobId: `p${i}`,
        status: "needs_manual",
        at: new Date(Date.UTC(2030, 0, 1, 0, 10 - i)).toISOString(),
        method: "auto",
        notes: "",
        screenshot: null,
        coverLetterPath: null,
      });
    const ids = (p: Page) => p.items.map((a) => a.jobId);
    const first = await getJson<Page>("/api/applications");
    expect(ids(first)).toEqual(["p0", "p1", "p2"]);
    // Six: "a" was marked applied by a test above, so it is no longer waiting.
    expect(first.total).toBe(6);
    expect(first.prev).toBeNull();
    const second = await getJson<Page>(`/api/applications?after=${first.next}`);
    expect(ids(second)).toEqual(["p3", "p4", "p5"]);
    expect(second.next).toBeNull();
    const back = await getJson<Page>(`/api/applications?before=${second.prev}`);
    expect(ids(back)).toEqual(["p0", "p1", "p2"]);
    expect(ids(await getJson<Page>("/api/applications?limit=5"))).toHaveLength(5);
  });
  it("rejects a bad cursor, both directions at once, and limits out of range", async () => {
    const first = await getJson<Page>("/api/applications");
    for (const q of [
      "after=nope",
      `after=${first.next}&before=${first.next}`,
      "limit=0",
      "limit=51",
    ])
      expect((await fetch(`${base()}/api/applications?${q}`)).status).toBe(400);
  });
});
