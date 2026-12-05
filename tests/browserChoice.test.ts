import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  browserForProfile,
  chooseBrowser,
  describeBrowser,
  launchOptions,
  NoBrowserError,
  NO_BROWSER_MESSAGE,
} from "../src/browserChoice.ts";
import { isSetupTask, RunSettings, TaskSpec, taskArgs } from "../src/runner/tasks.ts";
import { ScheduleInput } from "../src/store/control.ts";

const PW = "/cache/ms-playwright/chromium-1200/chrome";
const has =
  (...paths: string[]) =>
  (p: string) =>
    paths.includes(p);

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const MAC_EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const WIN_ENV = {
  PROGRAMFILES: "C:\\Program Files",
  "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
  LOCALAPPDATA: "C:\\Users\\José Ñ\\AppData\\Local",
};
const WIN_USER_CHROME = path.win32.join(
  WIN_ENV.LOCALAPPDATA,
  "Google",
  "Chrome",
  "Application",
  "chrome.exe",
);
const WIN_EDGE = path.win32.join(
  WIN_ENV["PROGRAMFILES(X86)"],
  "Microsoft",
  "Edge",
  "Application",
  "msedge.exe",
);

describe("chooseBrowser", () => {
  it("keeps Playwright's Chromium when it is already downloaded, so saved sign-ins survive", () => {
    const deps = { platform: "darwin" as const, env: {}, playwrightPath: PW };
    expect(chooseBrowser({ ...deps, exists: has(PW, MAC_CHROME) })).toEqual({
      kind: "bundled",
      executablePath: PW,
    });
  });
  it("macOS: Chrome, then Edge, then none", () => {
    const deps = { platform: "darwin" as const, env: {}, playwrightPath: PW };
    expect(chooseBrowser({ ...deps, exists: has(MAC_CHROME, MAC_EDGE) })).toEqual({
      kind: "channel",
      channel: "chrome",
    });
    expect(chooseBrowser({ ...deps, exists: has(MAC_EDGE) })).toEqual({
      kind: "channel",
      channel: "msedge",
    });
    expect(chooseBrowser({ ...deps, exists: has() })).toEqual({ kind: "none" });
  });
  it("Windows: a per-user Chrome install counts, Edge is next", () => {
    const deps = { platform: "win32" as const, env: WIN_ENV, playwrightPath: PW };
    expect(chooseBrowser({ ...deps, exists: has(WIN_USER_CHROME, WIN_EDGE) })).toEqual({
      kind: "channel",
      channel: "chrome",
    });
    expect(chooseBrowser({ ...deps, exists: has(WIN_EDGE) })).toEqual({
      kind: "channel",
      channel: "msedge",
    });
  });
  it("Windows without the usual folder variables finds nothing rather than crashing", () => {
    const deps = { platform: "win32" as const, env: {}, playwrightPath: null };
    expect(chooseBrowser({ ...deps, exists: () => true })).toEqual({ kind: "none" });
  });
  it("Linux: Chrome under /opt, then Edge", () => {
    const deps = { platform: "linux" as const, env: {}, playwrightPath: null };
    expect(chooseBrowser({ ...deps, exists: has("/opt/google/chrome/chrome") })).toEqual({
      kind: "channel",
      channel: "chrome",
    });
    expect(chooseBrowser({ ...deps, exists: has("/opt/microsoft/msedge/msedge") })).toEqual({
      kind: "channel",
      channel: "msedge",
    });
  });
});

describe("launchOptions", () => {
  it("maps each choice to Playwright options", () => {
    expect(launchOptions({ kind: "channel", channel: "chrome" })).toEqual({ channel: "chrome" });
    // Playwright's own Chromium: no options, so headless runs get its fast headless build.
    expect(launchOptions({ kind: "bundled", executablePath: PW })).toEqual({});
  });
  it("explains how to get a browser when there is none", () => {
    expect(() => launchOptions({ kind: "none" })).toThrow(NoBrowserError);
    expect(NO_BROWSER_MESSAGE).toBe("No browser found. Settings → General → Download browser");
  });
});

describe("describeBrowser", () => {
  it("names each choice for Settings", () => {
    expect(describeBrowser({ kind: "channel", channel: "chrome" })).toBe("Google Chrome");
    expect(describeBrowser({ kind: "channel", channel: "msedge" })).toBe("Microsoft Edge");
    expect(describeBrowser({ kind: "bundled", executablePath: PW })).toBe("Downloaded Chromium");
    expect(describeBrowser({ kind: "none" })).toBe("None");
  });
});

describe("browser_install task", () => {
  it("is a setup task: passes `browser install` to the CLI and cannot be scheduled", () => {
    const task = TaskSpec.parse({ command: "browser_install" });
    expect(taskArgs(task, RunSettings.parse({})).slice(-2)).toEqual(["browser", "install"]);
    expect(isSetupTask("browser_install")).toBe(true);
    expect(isSetupTask("login")).toBe(true);
    expect(isSetupTask("search")).toBe(false);
    expect(
      ScheduleInput.safeParse({
        name: "x",
        cron: "0 2 * * *",
        task: { command: "browser_install" },
      }).success,
    ).toBe(false);
  });
});

const deps = (...installed: string[]) => ({
  platform: "darwin" as const,
  env: {},
  playwrightPath: PW,
  exists: (p: string) => installed.includes(p),
});

describe("browserForProfile", () => {
  const MAC_CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-profile-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const profile = () => path.join(dir, "browser-profile");

  it("a new profile takes the best browser and records it", () => {
    const r = browserForProfile(profile(), deps(MAC_CHROME_PATH), true);
    expect(r).toEqual({ choice: { kind: "channel", channel: "chrome" } });
    expect(
      JSON.parse(fs.readFileSync(path.join(profile(), "jobcrane-browser.json"), "utf8")),
    ).toEqual({
      browser: "chrome",
    });
  });

  it("keeps the recorded browser while it exists, even when another one would rank higher", () => {
    browserForProfile(profile(), deps(MAC_CHROME_PATH), true);
    // Playwright's Chromium appears later (another project downloaded it): stay on Chrome.
    expect(browserForProfile(profile(), deps(MAC_CHROME_PATH, PW), true).choice).toEqual({
      kind: "channel",
      channel: "chrome",
    });
  });

  it("treats a profile from before the record as Playwright's Chromium", () => {
    fs.mkdirSync(path.join(profile(), "Default"), { recursive: true });
    expect(browserForProfile(profile(), deps(PW, MAC_CHROME_PATH), true).choice).toEqual({
      kind: "bundled",
      executablePath: PW,
    });
  });

  it("says so when the recorded browser is gone, and switches", () => {
    fs.mkdirSync(path.join(profile(), "Default"), { recursive: true });
    const r = browserForProfile(profile(), deps(MAC_CHROME_PATH), true);
    expect(r.choice).toEqual({ kind: "channel", channel: "chrome" });
    expect(r.note).toBe(
      "The browser your sign-ins were saved in (Downloaded Chromium) is not available; using Google Chrome. You may need to sign in to job sites again.",
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(profile(), "jobcrane-browser.json"), "utf8")),
    ).toEqual({
      browser: "chrome",
    });
  });

  it("only looks when asked not to record (the Settings page)", () => {
    browserForProfile(profile(), deps(MAC_CHROME_PATH), false);
    expect(fs.existsSync(profile())).toBe(false);
  });
});
