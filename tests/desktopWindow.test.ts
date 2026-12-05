import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STATE,
  desktopUserAgent,
  loadWindowState,
  saveWindowState,
  themeColors,
  themeSource,
  windowOptions,
} from "../electron/window.ts";

const BASE =
  "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0 Electron/45.4.1 Safari/537.36";

describe("desktopUserAgent", () => {
  it("adds a marker the page reads, per OS", () => {
    expect(desktopUserAgent(BASE, "0.1.0", "darwin")).toBe(`${BASE} JobcraneDesktop/0.1.0 (mac)`);
    expect(desktopUserAgent(BASE, "0.1.0", "win32")).toMatch(
      /JobcraneDesktop\/0\.1\.0 \(windows\)$/,
    );
    expect(desktopUserAgent(BASE, "0.1.0", "linux")).toMatch(/JobcraneDesktop\/0\.1\.0 \(linux\)$/);
  });
});

describe("windowOptions", () => {
  it("macOS: no title bar, traffic lights over a translucent sidebar", () => {
    const o = windowOptions("darwin", false);
    expect(o.titleBarStyle).toBe("hiddenInset");
    expect(o.vibrancy).toBe("sidebar");
    expect(o.backgroundColor).toBe("#00000000");
    expect(o.trafficLightPosition).toEqual({ x: 18, y: 18 });
  });
  it("Windows: native caption buttons drawn over the app, in the theme's colours", () => {
    const light = windowOptions("win32", false);
    const dark = windowOptions("win32", true);
    expect(light.titleBarStyle).toBe("hidden");
    expect(light.titleBarOverlay).toEqual({
      color: themeColors(false).ground,
      symbolColor: themeColors(false).ink,
      height: 36,
    });
    expect(dark.titleBarOverlay).toMatchObject({ color: themeColors(true).ground });
    expect(dark.backgroundColor).toBe(themeColors(true).ground);
  });
  it("Linux: the window manager's own frame", () => {
    const o = windowOptions("linux", true);
    expect(o.titleBarStyle).toBeUndefined();
    expect(o.backgroundColor).toBe(themeColors(true).ground);
  });
  it("matches the page's palette", () => {
    const css = fs.readFileSync(
      path.join(import.meta.dirname, "..", "src", "dashboard", "public", "app.css"),
      "utf8",
    );
    expect(css).toContain(`--ground: ${themeColors(true).ground};`);
    expect(css).toContain(`--ground: ${themeColors(false).ground};`);
  });
});

describe("window state", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-win-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = () => path.join(dir, "window-state.json");
  const screens = [{ x: 0, y: 0, width: 1920, height: 1080 }];

  it("starts at the default size, centred", () => {
    expect(loadWindowState(file(), screens)).toEqual(DEFAULT_STATE);
    expect(DEFAULT_STATE.x).toBeUndefined();
  });
  it("restores size, position, and maximised", () => {
    saveWindowState(file(), { x: 100, y: 80, width: 1400, height: 900, maximized: true });
    expect(loadWindowState(file(), screens)).toEqual({
      x: 100,
      y: 80,
      width: 1400,
      height: 900,
      maximized: true,
    });
  });
  it("centres a window saved on a screen that is gone", () => {
    saveWindowState(file(), { x: 2500, y: 100, width: 1200, height: 800, maximized: false });
    expect(loadWindowState(file(), screens)).toEqual({
      width: 1200,
      height: 800,
      maximized: false,
    });
  });
  it("keeps the size within the minimum and the largest screen", () => {
    saveWindowState(file(), { x: 0, y: 0, width: 300, height: 5000, maximized: false });
    expect(loadWindowState(file(), screens)).toMatchObject({ width: 900, height: 1080 });
  });
  it("falls back to the defaults on a corrupt file", () => {
    fs.writeFileSync(file(), "{oops");
    expect(loadWindowState(file(), screens)).toEqual(DEFAULT_STATE);
    fs.writeFileSync(file(), JSON.stringify({ width: "big" }));
    expect(loadWindowState(file(), screens)).toEqual(DEFAULT_STATE);
  });
});

describe("themeSource", () => {
  it("uses the dashboard's appearance choice, and System for anything else", () => {
    expect(themeSource({ appearance: "dark" })).toBe("dark");
    expect(themeSource({ appearance: "light" })).toBe("light");
    expect(themeSource({ appearance: "system" })).toBe("system");
    for (const bad of [{ appearance: "blue" }, {}, null, "dark", undefined])
      expect(themeSource(bad)).toBe("system");
  });
});
