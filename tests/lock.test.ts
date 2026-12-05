import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, lockPath, readLock, RunLockedError, runActive } from "../src/runner/lock.ts";
import { RunBusyError, RunManager } from "../src/runner/runs.ts";
import { Scheduler } from "../src/runner/scheduler.ts";
import { TaskSpec } from "../src/runner/tasks.ts";
import { ControlStore } from "../src/store/control.ts";
import { fakeSpawn } from "./fakeBot.ts";

const CLI = path.join(import.meta.dirname, "..", "src", "cli.ts");
/** A pid that is certainly not running. */
const DEAD_PID = 2 ** 22 + 12345;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-lock-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("run lock", () => {
  it("lets one holder in at a time and frees the lock on release", () => {
    const release = acquireLock(dir, "apply");
    expect(readLock(dir)).toMatchObject({ pid: process.pid, command: "apply" });
    expect(() => acquireLock(dir, "search")).toThrow(RunLockedError);
    release();
    expect(readLock(dir)).toBeNull();
    expect(fs.existsSync(lockPath(dir))).toBe(false);
    acquireLock(dir, "search")();
  });

  it("reclaims a lock left by a process that died", () => {
    fs.writeFileSync(
      lockPath(dir),
      JSON.stringify({ pid: DEAD_PID, command: "run", startedAt: "2026-01-01T00:00:00Z" }),
    );
    expect(readLock(dir)).toBeNull();
    const release = acquireLock(dir, "match");
    expect(readLock(dir)?.command).toBe("match");
    release();
  });

  it("treats a corrupt lock file as free", () => {
    fs.writeFileSync(lockPath(dir), "{not json");
    expect(readLock(dir)).toBeNull();
    acquireLock(dir, "cv")();
  });

  it("does not delete a lock someone else took after ours was released", () => {
    const release = acquireLock(dir, "apply");
    fs.writeFileSync(
      lockPath(dir),
      JSON.stringify({ pid: process.ppid, command: "other", startedAt: "" }),
    );
    release();
    expect(fs.existsSync(lockPath(dir))).toBe(true);
  });
});

describe("one run at a time across processes", () => {
  it("the dashboard refuses to start a run, and schedules skip, while a terminal run holds the lock", () => {
    const control = new ControlStore(dir);
    const runs = new RunManager({ control, cwd: dir, dataDir: dir, spawnArgs: fakeSpawn });
    const scheduler = new Scheduler(control, runs);
    const release = acquireLock(dir, "apply");
    try {
      expect(() =>
        runs.start(TaskSpec.parse({ command: "report" }), "manual", null, false),
      ).toThrow(RunBusyError);
      expect(() =>
        runs.start(TaskSpec.parse({ command: "report" }), "manual", null, false),
      ).toThrow(/Another bot run is going \("apply"/);
      const s = control.createSchedule({
        name: "x",
        cron: "0 2 * * *",
        timezone: "",
        task: TaskSpec.parse({ command: "report" }),
        enabled: true,
      });
      expect(scheduler.fire(s.id)?.status).toBe("skipped");
      expect(runs.activeRun()).toBeNull();
    } finally {
      release();
      control.close();
    }
  });

  it("the CLI refuses a second run with a clear message", () => {
    const release = acquireLock(dir, "run");
    try {
      const r = spawnSync(process.execPath, [CLI, "match"], {
        cwd: dir,
        env: { ...process.env, JOBCRANE_DATA_DIR: dir },
        encoding: "utf8",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Another bot run is going \("run", process \d+/);
    } finally {
      release();
    }
  });

  it("read-only commands still work during a run", () => {
    const release = acquireLock(dir, "run");
    try {
      const r = spawnSync(process.execPath, [CLI, "report"], {
        cwd: dir,
        env: { ...process.env, JOBCRANE_DATA_DIR: dir },
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
    } finally {
      release();
    }
  });
});

describe("runActive", () => {
  it("is false with no data, no lock, and no running run", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-active-"));
    try {
      expect(runActive(empty)).toBe(false);
      new ControlStore(empty).close();
      expect(runActive(empty)).toBe(false);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
  it("is true while a terminal run holds the lock", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-active-"));
    const release = acquireLock(d, "apply");
    try {
      expect(runActive(d)).toBe(true);
    } finally {
      release();
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
  it("is true while the dashboard has a run going", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-active-"));
    const control = new ControlStore(d);
    try {
      const run = control.startRun({ command: "report" }, "manual", null);
      expect(runActive(d)).toBe(true);
      control.finishRun(run.id, "succeeded", 0, "");
      expect(runActive(d)).toBe(false);
    } finally {
      control.close();
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
