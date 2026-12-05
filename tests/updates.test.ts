import { describe, expect, it } from "vitest";
import {
  isNewer,
  UpdateController,
  updateMode,
  type UpdateNotice,
  type Updater,
} from "../electron/updates.ts";
import { RELEASES_URL } from "../electron/links.ts";

describe("updateMode", () => {
  it("installs where the platform allows it, otherwise only tells the user", () => {
    expect(updateMode("win32", { signed: false, format: "nsis" })).toBe("install");
    expect(updateMode("linux", { signed: false, format: "AppImage" })).toBe("install");
    expect(updateMode("linux", { signed: false, format: "deb" })).toBe("notify");
    // macOS refuses to install updates to an unsigned app.
    expect(updateMode("darwin", { signed: false, format: "dmg" })).toBe("notify");
    expect(updateMode("darwin", { signed: true, format: "dmg" })).toBe("install");
  });
});

function fakeUpdater(versions: Array<string | Error>) {
  const calls = { checks: 0, downloads: 0, installs: 0 };
  const updater: Updater = {
    autoDownload: true,
    async checkForUpdates() {
      calls.checks++;
      const next = versions.shift() ?? null;
      if (next instanceof Error) throw next;
      return next ? { updateInfo: { version: next } } : null;
    },
    async downloadUpdate() {
      calls.downloads++;
      return [];
    },
    quitAndInstall() {
      calls.installs++;
    },
  };
  return { updater, calls };
}

/** A clock the test moves by hand. */
function fakeClock() {
  let timers: Array<{ at: number; every: number; fn: () => void }> = [];
  let now = 0;
  return {
    setInterval: (fn: () => void, ms: number) => {
      const t = { at: now + ms, every: ms, fn };
      timers.push(t);
      return () => (timers = timers.filter((x) => x !== t));
    },
    async advance(ms: number) {
      now += ms;
      for (const t of timers)
        while (t.at <= now) {
          t.at += t.every;
          t.fn();
          await Promise.resolve();
        }
      for (let i = 0; i < 10; i++) await Promise.resolve();
    },
  };
}

const HOURS_6 = 6 * 60 * 60 * 1000;

function controller(
  mode: "install" | "notify",
  versions: Array<string | Error>,
  isRunActive: () => Promise<boolean> = async () => false,
) {
  const { updater, calls } = fakeUpdater(versions);
  const order: string[] = [];
  const quit = updater.quitAndInstall.bind(updater);
  updater.quitAndInstall = () => {
    order.push("install");
    quit();
  };
  const clock = fakeClock();
  const notices: UpdateNotice[] = [];
  const logs: string[] = [];
  const c = new UpdateController({
    updater,
    mode,
    currentVersion: "0.1.0",
    isRunActive,
    notify: (n) => notices.push(n),
    log: (m) => logs.push(m),
    setInterval: clock.setInterval,
    waitBetweenRunChecks: (ms) => clock.advance(ms),
    beforeInstall: () => order.push("beforeInstall"),
  });
  return { c, calls, clock, notices, logs, updater, order };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("isNewer", () => {
  it("compares versions numerically, pre-releases below their release", () => {
    expect(isNewer("0.2.0", "0.1.0")).toBe(true);
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.0.9", "0.1.0")).toBe(false);
    expect(isNewer("1.0.0", "1.0.0-beta.2")).toBe(true);
    expect(isNewer("1.0.0-beta.2", "1.0.0")).toBe(false);
    expect(isNewer("v0.2.0", "0.1.0")).toBe(true);
  });
});

describe("UpdateController", () => {
  it("checks on start and every 6 hours", async () => {
    const t = controller("notify", []);
    t.c.start();
    await settle();
    expect(t.calls.checks).toBe(1);
    await t.clock.advance(HOURS_6);
    expect(t.calls.checks).toBe(2);
    await t.clock.advance(HOURS_6);
    expect(t.calls.checks).toBe(3);
    t.c.stop();
    await t.clock.advance(HOURS_6);
    expect(t.calls.checks).toBe(3);
  });

  it("notify mode: tells the user once per version, with the release page, and downloads nothing", async () => {
    const t = controller("notify", ["0.2.0", "0.2.0", "0.1.0"]);
    t.c.start();
    await settle();
    await t.clock.advance(HOURS_6);
    await t.clock.advance(HOURS_6);
    expect(t.updater.autoDownload).toBe(false);
    expect(t.calls.downloads).toBe(0);
    expect(t.notices).toEqual([
      { kind: "available", version: "0.2.0", url: `${RELEASES_URL}/tag/v0.2.0` },
    ]);
    expect(t.c.state()).toEqual({
      kind: "available",
      version: "0.2.0",
      url: `${RELEASES_URL}/tag/v0.2.0`,
    });
  });

  it("install mode: downloads, then offers a restart", async () => {
    const t = controller("install", ["0.2.0"]);
    t.c.start();
    await settle();
    expect(t.calls.downloads).toBe(1);
    expect(t.notices).toEqual([{ kind: "ready", version: "0.2.0" }]);
    expect(t.c.state()).toEqual({ kind: "ready", version: "0.2.0" });
    expect(await t.c.restart()).toBe("restarting");
    expect(t.calls.installs).toBe(1);
    expect(t.order).toEqual(["beforeInstall", "install"]);
  });

  it("defers the restart while a run is active, then restarts when it ends", async () => {
    let active = true;
    const t = controller("install", ["0.2.0"], async () => active);
    t.c.start();
    await settle();
    const restarting = t.c.restart();
    await settle();
    expect(t.calls.installs).toBe(0);
    active = false;
    expect(await restarting).toBe("restarting");
    expect(t.calls.installs).toBe(1);
  });

  it("an offline or rate-limited check is logged only", async () => {
    const t = controller("install", [new Error("net::ERR_INTERNET_DISCONNECTED"), "0.2.0"]);
    t.c.start();
    await settle();
    expect(t.notices).toEqual([]);
    expect(t.logs).toEqual(["update check failed: net::ERR_INTERNET_DISCONNECTED"]);
    await t.clock.advance(HOURS_6);
    expect(t.notices).toEqual([{ kind: "ready", version: "0.2.0" }]);
  });

  it("ignores a 'latest' release older than the running app", async () => {
    const t = controller("install", ["0.0.9"]);
    t.c.start();
    await settle();
    expect(t.calls.downloads).toBe(0);
    expect(t.notices).toEqual([]);
  });

  it("a second Restart click while waiting for a run does not start a second wait", async () => {
    let active = true;
    let checks = 0;
    const t = controller("install", ["0.2.0"], async () => {
      checks++;
      return active;
    });
    t.c.start();
    await settle();
    const first = t.c.restart();
    const second = t.c.restart();
    await settle();
    const before = checks;
    active = false;
    expect(await first).toBe("restarting");
    expect(await second).toBe("waiting");
    expect(t.calls.installs).toBe(1);
    expect(before).toBeGreaterThan(0);
  });

  it("does nothing on restart when no update is ready", async () => {
    const t = controller("install", []);
    t.c.start();
    await settle();
    expect(await t.c.restart()).toBe("nothing");
    expect(t.calls.installs).toBe(0);
  });
});
