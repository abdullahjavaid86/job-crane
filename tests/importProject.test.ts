import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canImport, ImportError, importProject } from "../src/importProject.ts";
import { ControlStore } from "../src/store/control.ts";
import { StateStore } from "../src/store/state.ts";

let root: string;
let from: string;
let home: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-import-"));
  from = path.join(root, "project");
  home = path.join(root, "App Home é");
  fs.mkdirSync(path.join(from, "data", "screenshots"), { recursive: true });
  fs.mkdirSync(path.join(from, "data", "logs"), { recursive: true });
  fs.mkdirSync(path.join(from, "data", "browser-profile", "Default"), { recursive: true });
  const control = new ControlStore(path.join(from, "data"));
  control.createSchedule({
    name: "nightly",
    cron: "0 2 * * *",
    timezone: "",
    enabled: true,
    task: { command: "report" },
  });
  control.close();
  new StateStore(path.join(from, "data")).close();
  fs.writeFileSync(path.join(from, "data", "screenshots", "a.png"), "png");
  fs.writeFileSync(path.join(from, "data", "logs", "dashboard.log"), "old log");
  fs.writeFileSync(path.join(from, "data", "run.lock"), "{}");
  fs.writeFileSync(path.join(from, "data", "dashboard.json"), '{"pid":1,"port":4310}');
  fs.writeFileSync(path.join(from, "data", "browser-profile", "SingletonLock"), "lock");
  fs.writeFileSync(path.join(from, "data", "browser-profile", "Default", "Cookies"), "cookies");
  fs.writeFileSync(path.join(from, "resume.pdf"), "%PDF-1.7 cv");
  fs.writeFileSync(path.join(from, "instructions.txt"), "Remote only.");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const exists = (...p: string[]) => fs.existsSync(path.join(home, ...p));

describe("importProject", () => {
  it("copies the data, CV, and instructions, and the API key from .env", () => {
    fs.writeFileSync(
      path.join(from, ".env"),
      'ANTHROPIC_API_KEY="sk-ant-api03-from-dotenv-1234"\n',
    );
    const result = importProject(from, home);
    expect(result.apiKey).toBe(true);
    expect(result.copied).toEqual(["data", "resume.pdf", "instructions.txt"]);
    const control = new ControlStore(path.join(home, "data"));
    expect(control.listSchedules().map((s) => s.name)).toEqual(["nightly"]);
    expect(control.getLlmSettings().anthropicApiKey).toBe("sk-ant-api03-from-dotenv-1234");
    control.close();
    expect(fs.readFileSync(path.join(home, "resume.pdf"), "utf8")).toBe("%PDF-1.7 cv");
    expect(fs.readFileSync(path.join(home, "instructions.txt"), "utf8")).toBe("Remote only.");
    expect(exists("data", "screenshots", "a.png")).toBe(true);
    expect(exists("data", "browser-profile", "Default", "Cookies")).toBe(true);
  });

  it("skips locks, logs, and the running server's note", () => {
    importProject(from, home);
    expect(exists("data", "run.lock")).toBe(false);
    expect(exists("data", "dashboard.json")).toBe(false);
    expect(exists("data", "browser-profile", "SingletonLock")).toBe(false);
    expect(exists("data", "logs")).toBe(false);
    expect(fs.readdirSync(path.join(home, "data")).filter((f) => /-(wal|shm)$/.test(f))).toEqual(
      [],
    );
  });

  it("copies a database another process has open, with its latest writes", () => {
    const control = new ControlStore(path.join(from, "data"));
    control.createSchedule({
      name: "late",
      cron: "0 3 * * *",
      timezone: "",
      enabled: true,
      task: { command: "report" },
    });
    try {
      importProject(from, home);
    } finally {
      control.close();
    }
    const copy = new ControlStore(path.join(home, "data"));
    expect(copy.listSchedules().map((s) => s.name)).toEqual(["nightly", "late"]);
    copy.close();
  });

  it("works without a .env or a key in it", () => {
    fs.writeFileSync(path.join(from, ".env"), "JOBCRANE_PROVIDER=ollama\n");
    expect(importProject(from, home).apiKey).toBe(false);
  });

  it("refuses when the app already has data, and changes nothing", () => {
    fs.mkdirSync(path.join(home, "data"), { recursive: true });
    const c = new ControlStore(path.join(home, "data"));
    c.startRun({ command: "report" }, "manual", null);
    c.close();
    const before = fs.readFileSync(path.join(home, "data", "jobcrane.sqlite"));
    expect(() => importProject(from, home)).toThrow(
      new ImportError("This app already has data; nothing was copied."),
    );
    expect(fs.readFileSync(path.join(home, "data", "jobcrane.sqlite")).equals(before)).toBe(true);
    expect(exists("resume.pdf")).toBe(false);
  });

  it("refuses a folder without Jobcrane data", () => {
    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    expect(() => importProject(empty, home)).toThrow(
      new ImportError("No Jobcrane data in that folder."),
    );
    expect(fs.existsSync(home)).toBe(false);
  });

  it("imports into an app that started but has no jobs and no runs yet", () => {
    fs.mkdirSync(path.join(home, "data"), { recursive: true });
    new ControlStore(path.join(home, "data")).close();
    new StateStore(path.join(home, "data")).close();
    expect(canImport(path.join(home, "data"))).toBe(true);
    importProject(from, home);
    const c = new ControlStore(path.join(home, "data"));
    expect(c.listSchedules().map((x) => x.name)).toEqual(["nightly"]);
    c.close();
    expect(canImport(path.join(home, "data"))).toBe(true);
  });

  it("is atomic: a failure halfway leaves the home as it was, so it can be tried again", () => {
    fs.writeFileSync(path.join(from, "data", "jobcrane.sqlite"), "not a database");
    expect(() => importProject(from, home)).toThrow();
    expect(fs.existsSync(path.join(home, "data"))).toBe(false);
    expect(fs.readdirSync(home).filter((f) => f.startsWith("data"))).toEqual([]);
  });

  it("keeps a CV and instructions already in the app", () => {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "cv.pdf"), "%PDF-1.7 newer");
    fs.writeFileSync(path.join(home, "instructions.txt"), "Mine.");
    const result = importProject(from, home);
    expect(fs.readFileSync(path.join(home, "cv.pdf"), "utf8")).toBe("%PDF-1.7 newer");
    expect(fs.readFileSync(path.join(home, "instructions.txt"), "utf8")).toBe("Mine.");
    expect(fs.existsSync(path.join(home, "resume.pdf"))).toBe(false);
    expect(result.copied).toEqual(["data"]);
  });

  it("uses the data folder the app is set to (JOBCRANE_DATA_DIR)", () => {
    const custom = path.join(root, "elsewhere", "data");
    importProject(from, home, custom);
    expect(fs.existsSync(path.join(custom, "jobcrane.sqlite"))).toBe(true);
    expect(fs.existsSync(path.join(home, "data"))).toBe(false);
  });

  it("brings over the Ollama setup from .env and says what it cannot", () => {
    fs.writeFileSync(
      path.join(from, ".env"),
      "JOBCRANE_PROVIDER=ollama\nJOBCRANE_MODEL=qwen3:8b\nOLLAMA_HOST=http://10.0.0.5:11434\n",
    );
    const result = importProject(from, home);
    const c = new ControlStore(path.join(home, "data"));
    expect(c.getSettings()).toMatchObject({ provider: "ollama", model: "qwen3:8b" });
    c.close();
    expect(result.notes).toEqual([
      "OLLAMA_HOST (http://10.0.0.5:11434) was not imported: the app uses http://localhost:11434 unless OLLAMA_HOST is set for it.",
    ]);
  });
});

describe("canImport", () => {
  it("is true for no data and for data without jobs or runs, false once used", () => {
    const d = path.join(root, "fresh", "data");
    expect(canImport(d)).toBe(true);
    fs.mkdirSync(d, { recursive: true });
    const c = new ControlStore(d);
    expect(canImport(d)).toBe(true);
    c.startRun({ command: "report" }, "manual", null);
    c.close();
    expect(canImport(d)).toBe(false);
  });
});
