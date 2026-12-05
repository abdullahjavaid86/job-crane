import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkCron } from "../src/runner/scheduler.ts";
import { RunSettings, TaskSpec, taskArgs } from "../src/runner/tasks.ts";
import { DatabaseSync } from "node:sqlite";
import { ControlStore, MAX_LOG_CHARS } from "../src/store/control.ts";

const defaults = RunSettings.parse({});

describe("taskArgs", () => {
  it("puts global flags first and passes each option", () => {
    const task = TaskSpec.parse({
      command: "run",
      sources: ["linkedin", "remotive"],
      browser: true,
      limit: 20,
      auto: true,
      max: 3,
      apply: false,
    });
    expect(taskArgs(task, { ...defaults, model: " claude-x ", headless: true })).toEqual([
      "--provider",
      "anthropic",
      "--model",
      "claude-x",
      "--headless",
      "run",
      "--sources",
      "linkedin,remotive",
      "--browser",
      "--limit",
      "20",
      "--auto",
      "--max",
      "3",
      "--no-apply",
      "--tailor-cv",
    ]);
  });
  it("leaves out unset options and follows the CV setting", () => {
    expect(
      taskArgs(TaskSpec.parse({ command: "apply" }), { ...defaults, tailorCv: false }),
    ).toEqual(["--provider", "anthropic", "apply", "--no-tailor-cv"]);
    expect(taskArgs(TaskSpec.parse({ command: "report" }), defaults)).toEqual([
      "--provider",
      "anthropic",
      "report",
    ]);
    expect(taskArgs(TaskSpec.parse({ command: "cv", max: 2, force: true }), defaults)).toEqual([
      "--provider",
      "anthropic",
      "cv",
      "--max",
      "2",
      "--force",
    ]);
  });
  it("rejects anything that could smuggle extra arguments", () => {
    expect(TaskSpec.safeParse({ command: "search", sources: ["--headless"] }).success).toBe(false);
    expect(TaskSpec.safeParse({ command: "rm" }).success).toBe(false);
    expect(TaskSpec.safeParse({ command: "match", max: 0 }).success).toBe(false);
    expect(TaskSpec.safeParse({ command: "match", max: 1.5 }).success).toBe(false);
  });
});

describe("checkCron", () => {
  it("lists upcoming runs for valid expressions, in the given time zone", () => {
    const r = checkCron("0 9 * * 1-5", "Asia/Karachi", 3);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.next).toHaveLength(3);
      for (const iso of r.next) expect(new Date(iso).getUTCHours()).toBe(4);
    }
  });
  it("explains invalid expressions and time zones", () => {
    expect(checkCron("not a cron").ok).toBe(false);
    expect(checkCron("61 * * * *").ok).toBe(false);
    expect(checkCron("0 9 * * *", "Mars/Olympus").ok).toBe(false);
    expect(checkCron("").ok).toBe(false);
  });
});

describe("ControlStore", () => {
  let dir: string;
  let store: ControlStore;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-control-"));
    store = new ControlStore(dir);
  });
  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the appearance choice, System until one is saved or when unreadable", () => {
    expect(store.getAppearance()).toBe("system");
    store.setAppearance("light");
    expect(store.getAppearance()).toBe("light");
    const db = new DatabaseSync(path.join(dir, "jobcrane.sqlite"));
    db.prepare("UPDATE settings SET value = ? WHERE key = 'appearance'").run('"blue"');
    db.close();
    expect(store.getAppearance()).toBe("system");
  });

  it("stores the password hash and lock policy apart from run settings", () => {
    expect(store.getAuth()).toBeNull();
    const auth = { hash: "scrypt$x", idleMinutes: 5, lockOnBlur: true, blurGraceSeconds: 10 };
    store.setAuth(auth);
    expect(store.getAuth()).toEqual(auth);
    expect(() => store.updateSettings({ auth: { hash: "mine" } })).toThrow();
    expect(store.getAuth()).toEqual(auth);
    expect(store.getSettings()).toEqual(defaults);
    store.setAuth(null);
    expect(store.getAuth()).toBeNull();
  });

  it("reads a damaged auth value as no password", () => {
    const db = new DatabaseSync(path.join(dir, "jobcrane.sqlite"));
    db.prepare("INSERT INTO settings (key, value) VALUES ('auth', ?)").run("{not json");
    expect(store.getAuth()).toBeNull();
    db.prepare("UPDATE settings SET value = ? WHERE key = 'auth'").run('{"idleMinutes":5}');
    expect(store.getAuth()).toBeNull();
    db.close();
  });

  it("returns defaults, merges partial updates, and rejects bad values or keys", () => {
    expect(store.getSettings()).toEqual(defaults);
    store.updateSettings({ provider: "ollama" });
    expect(store.updateSettings({ model: "qwen3:8b" })).toEqual({
      ...defaults,
      provider: "ollama",
      model: "qwen3:8b",
    });
    expect(() => store.updateSettings({ provider: "openai" })).toThrow();
    expect(() => store.updateSettings({ surprise: true })).toThrow();
    expect(store.getSettings().provider).toBe("ollama");
  });

  it("creates, updates, lists, and deletes schedules", () => {
    const task = TaskSpec.parse({ command: "match", max: 10 });
    const s = store.createSchedule({
      name: "Daily",
      cron: "0 8 * * *",
      timezone: "",
      task,
      enabled: true,
    });
    expect(s).toMatchObject({ id: 1, name: "Daily", task: { command: "match", max: 10 } });
    const u = store.updateSchedule(s.id, {
      ...s,
      name: "Weekdays",
      cron: "0 8 * * 1-5",
      enabled: false,
    });
    expect(u).toMatchObject({ name: "Weekdays", enabled: false });
    expect(store.updateSchedule(999, { ...s })).toBeUndefined();
    expect(store.listSchedules()).toHaveLength(1);
    expect(store.deleteSchedule(s.id)).toBe(true);
    expect(store.deleteSchedule(s.id)).toBe(false);
  });

  it("records runs, keeps the newest log text, and fails runs left over from a crash", () => {
    const task = TaskSpec.parse({ command: "report" });
    const a = store.startRun(task, "manual", null);
    expect(a.status).toBe("running");
    store.finishRun(a.id, "succeeded", 0, `${"x".repeat(MAX_LOG_CHARS)}tail`);
    expect(store.getRun(a.id)).toMatchObject({ status: "succeeded", exitCode: 0 });
    expect(store.getRunLog(a.id)!.endsWith("tail")).toBe(true);
    expect(store.getRunLog(a.id)!.length).toBe(MAX_LOG_CHARS);

    const b = store.startRun(task, "schedule", 7);
    expect(store.failOrphanedRuns()).toBe(1);
    expect(store.getRun(b.id)).toMatchObject({ status: "failed", scheduleId: 7 });
    expect(store.lastRunForSchedule(7)?.id).toBe(b.id);
    expect(store.listRuns().map((r) => r.id)).toEqual([b.id, a.id]);
    expect(store.getRun(999)).toBeUndefined();
  });
});
