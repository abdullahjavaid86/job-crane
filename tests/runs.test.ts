import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cliPath, cliSpawn, RunBusyError, RunManager, type RunEvent } from "../src/runner/runs.ts";
import { Scheduler } from "../src/runner/scheduler.ts";
import { TaskSpec, type TaskCommand } from "../src/runner/tasks.ts";
import { fakeSpawn } from "./fakeBot.ts";
import { ControlStore } from "../src/store/control.ts";

const t = (command: TaskCommand) => TaskSpec.parse({ command });

let dir: string;
let control: ControlStore;
let runs: RunManager;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-runs-"));
  control = new ControlStore(dir);
  runs = new RunManager({ control, cwd: dir, dataDir: dir, spawnArgs: fakeSpawn });
});
afterEach(async () => {
  const active = runs.activeRun();
  if (active) {
    runs.stop(active.id);
    await runs.wait(active.id);
  }
  control.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("RunManager", () => {
  it("streams stdout and stderr lines and stores the log when the run ends", async () => {
    const run = runs.start(t("report"), "manual", null, false);
    const events: RunEvent[] = [];
    runs.subscribe(run.id, (e) => events.push(e));
    const done = await runs.wait(run.id);
    expect(done).toMatchObject({ status: "succeeded", exitCode: 0 });
    const lines = events.flatMap((e) => (e.type === "line" ? [e.text] : []));
    expect(lines).toEqual(expect.arrayContaining(["line one", "line two", "WARN on stderr"]));
    expect(events.at(-1)).toMatchObject({ type: "status", run: { status: "succeeded" } });
    expect(control.getRunLog(run.id)).toContain("line two");
    expect(runs.activeRun()).toBeNull();
  });

  it("runs one at a time", async () => {
    const run = runs.start(t("search"), "manual", null, false);
    expect(() => runs.start(t("report"), "manual", null, false)).toThrow(RunBusyError);
    runs.stop(run.id);
    expect((await runs.wait(run.id))?.status).toBe("stopped");
    const next = runs.start(t("report"), "manual", null, false);
    expect((await runs.wait(next.id))?.status).toBe("succeeded");
  });

  it("passes a question to the dashboard and the answer back to the bot", async () => {
    const run = runs.start(t("apply"), "manual", null, true);
    const asked = new Promise<string>((resolve) =>
      runs.subscribe(run.id, (e) => e.type === "ask" && resolve(e.question)),
    );
    expect(await asked).toBe("Submit? [y]");
    expect(runs.snapshot(run.id)?.question).toBe("Submit? [y]");
    expect(runs.answer(run.id, "y\nextra")).toBe(true);
    expect(runs.answer(run.id, "again")).toBe(false);
    await runs.wait(run.id);
    expect(control.getRunLog(run.id)).toContain('got "y extra"');
  });

  it("tells onQuestion when a run starts waiting, even with nobody subscribed", async () => {
    const seen: Array<[number, string]> = [];
    const notifying = new RunManager({
      control,
      cwd: dir,
      dataDir: dir,
      spawnArgs: fakeSpawn,
      onQuestion: (run, question) => seen.push([run.id, question]),
    });
    const run = notifying.start(t("apply"), "manual", null, true);
    await expect.poll(() => seen).toEqual([[run.id, "Submit? [y]"]]);
    notifying.answer(run.id, "n");
    await notifying.wait(run.id);
  });

  it("marks non-zero exits failed and keeps output without a trailing newline", async () => {
    const failed = runs.start(t("match"), "manual", null, false);
    expect(await runs.wait(failed.id)).toMatchObject({ status: "failed", exitCode: 3 });
    const partial = runs.start(t("profile"), "manual", null, false);
    await runs.wait(partial.id);
    expect(control.getRunLog(partial.id)).toContain("no newline at end");
  });

  it("reports carriage-return progress without storing every frame", async () => {
    const run = runs.start(t("search"), "manual", null, false);
    const progress = await new Promise<string>((resolve) =>
      runs.subscribe(run.id, (e) => e.type === "progress" && resolve(e.text)),
    );
    expect(progress).toBe("50%");
    runs.stop(run.id);
    await runs.wait(run.id);
    expect(control.getRunLog(run.id)!.split("\n").slice(1).join("\n")).not.toContain("50%");
  });

  it("refuses answers, stops, and subscriptions for runs that are not live", () => {
    expect(runs.answer(42, "y")).toBe(false);
    expect(runs.stop(42)).toBe(false);
    expect(runs.subscribe(42, () => {})).toBeNull();
    expect(runs.snapshot(42)).toBeUndefined();
  });
});

describe("Scheduler", () => {
  it("starts the schedule's task non-interactively, or records a skip while busy", async () => {
    const scheduler = new Scheduler(control, runs);
    const s = control.createSchedule({
      name: "Nightly",
      cron: "0 2 * * *",
      timezone: "",
      task: t("report"),
      enabled: true,
    });
    scheduler.reload();
    expect(scheduler.nextRun(s.id)).not.toBeNull();

    const blocker = runs.start(t("search"), "manual", null, false);
    expect(scheduler.fire(s.id)).toMatchObject({ status: "skipped", trigger: "schedule" });
    expect(control.getRunLog(control.lastRunForSchedule(s.id)!.id)).toContain(
      `Skipped at the scheduled time: Run #${blocker.id} is still going`,
    );
    runs.stop(blocker.id);
    await runs.wait(blocker.id);

    const fired = scheduler.fire(s.id)!;
    expect(fired).toMatchObject({ status: "running", scheduleId: s.id });
    expect((await runs.wait(fired.id))?.status).toBe("succeeded");
    expect(scheduler.fire(999)).toBeUndefined();
    scheduler.stopAll();
    expect(scheduler.nextRun(s.id)).toBeNull();
  });

  it("records a skip instead of starting when something blocks runs", () => {
    const scheduler = new Scheduler(control, runs, () => "no CV uploaded");
    const s = control.createSchedule({
      name: "Nightly",
      cron: "0 2 * * *",
      timezone: "",
      task: t("report"),
      enabled: true,
    });
    expect(scheduler.fire(s.id)).toMatchObject({ status: "skipped", trigger: "schedule" });
    expect(runs.activeRun()).toBeNull();
    expect(control.getRunLog(control.lastRunForSchedule(s.id)!.id)).toContain(
      "Skipped at the scheduled time: no CV uploaded",
    );
  });

  it("does not schedule disabled or invalid entries", () => {
    const scheduler = new Scheduler(control, runs);
    const off = control.createSchedule({
      name: "Off",
      cron: "0 2 * * *",
      timezone: "",
      task: t("report"),
      enabled: false,
    });
    const bad = control.createSchedule({
      name: "Bad",
      cron: "nope",
      timezone: "",
      task: t("report"),
      enabled: true,
    });
    scheduler.reload();
    expect(scheduler.nextRun(off.id)).toBeNull();
    expect(scheduler.nextRun(bad.id)).toBeNull();
  });

  it("fires on its own when the cron time comes", async () => {
    const scheduler = new Scheduler(control, runs);
    const s = control.createSchedule({
      name: "Every second",
      cron: "* * * * * *",
      timezone: "",
      task: t("report"),
      enabled: true,
    });
    scheduler.reload();
    await new Promise((r) => setTimeout(r, 2100));
    scheduler.stopAll();
    const last = control.lastRunForSchedule(s.id);
    expect(last?.trigger).toBe("schedule");
    if (last) await runs.wait(last.id);
  });
});

describe("cliSpawn", () => {
  it("runs the CLI with Node as is", () => {
    expect(
      cliSpawn(
        "/usr/bin/node",
        { ...process.versions, electron: undefined } as unknown as NodeJS.ProcessVersions,
        "/a/cli.ts",
      ),
    ).toEqual({
      command: "/usr/bin/node",
      args: ["/a/cli.ts"],
      env: {},
    });
  });
  it("makes Electron's binary act as Node inside the desktop app", () => {
    const versions = { ...process.versions, electron: "45.4.1" };
    expect(
      cliSpawn(
        "/Applications/Jobcrane.app/Contents/MacOS/Jobcrane",
        versions,
        "/r/app.asar/dist/src/cli.js",
      ),
    ).toEqual({
      command: "/Applications/Jobcrane.app/Contents/MacOS/Jobcrane",
      args: ["/r/app.asar/dist/src/cli.js"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
  });
});

describe("cliPath", () => {
  it("keeps the extension of the module asking, so compiled code runs compiled code", () => {
    expect(cliPath("/repo/src/runner/runs.ts")).toBe(path.join("/repo/src", "cli.ts"));
    expect(cliPath("/repo/dist/src/runner/runs.js")).toBe(path.join("/repo/dist/src", "cli.js"));
  });
});

describe("stop grace", () => {
  it("kills a run that ignores SIGTERM after the given grace period", async () => {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-grace-"));
    const control2 = new ControlStore(dir2);
    const runs2 = new RunManager({
      control: control2,
      cwd: dir2,
      dataDir: dir2,
      spawnArgs: () => ({
        command: process.execPath,
        args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
      }),
    });
    try {
      const rec = runs2.start(TaskSpec.parse({ command: "report" }), "manual", null, false);
      await new Promise((r) => setTimeout(r, 300));
      const askedAt = Date.now();
      runs2.stop(rec.id, 500);
      const done = await runs2.wait(rec.id);
      expect(Date.now() - askedAt).toBeLessThan(3000);
      expect(done?.status).toBe("stopped");
    } finally {
      control2.close();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });
});
