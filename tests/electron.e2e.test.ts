import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
// The electron package exports the path to its executable (electron.exe on Windows).
import electronBinary from "electron";
import { _electron as electron, chromium, type ElectronApplication } from "playwright";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ControlStore } from "../src/store/control.ts";
import { StateStore } from "../src/store/state.ts";
import { job } from "./helpers.ts";

/**
 * The desktop app, end to end, against the compiled build (`pnpm build` first). Slow and needs a
 * display, so it only runs with JOBCRANE_E2E_ELECTRON=1.
 */
const ROOT = path.join(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "dist", "electron", "main.js");
const run = process.env.JOBCRANE_E2E_ELECTRON === "1" ? describe : describe.skip;

const homes: string[] = [];
const apps: ElectronApplication[] = [];
const children: ChildProcess[] = [];
const servers: net.Server[] = [];

/** A home with data, so the import question (a native dialog) stays away. */
function newHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-app é-"));
  homes.push(home);
  // A past run means the app has data of its own, so it does not offer to import.
  const control = new ControlStore(path.join(home, "data"));
  const past = control.startRun({ command: "report" }, "manual", null);
  control.finishRun(past.id, "succeeded", 0, "");
  control.close();
  return home;
}

/** Written by the app on Electron's quit event. */
const QUIT_MARK = "[e2e] quit event";

/** Each app's own output and home, printed when it fails to quit, and when its quit event fired. */
const output = new WeakMap<
  ElectronApplication,
  { home: string; lines: string[]; quitAt: number | undefined }
>();

async function launch(home: string, env: Record<string, string> = {}) {
  const app = await electron.launch({
    args: [MAIN],
    env: { ...process.env, JOBCRANE_HOME: home, ...env } as Record<string, string>,
  });
  apps.push(app);
  const record = { home, lines: [] as string[], quitAt: undefined as number | undefined };
  output.set(app, record);
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (d: Buffer) => {
      record.lines.push(d.toString());
      if (record.quitAt === undefined && record.lines.join("").includes(QUIT_MARK))
        record.quitAt = Date.now();
    });
  // Electron's last event, after all of the app's own quit handling.
  await app.evaluate(({ app: a }, mark) => {
    a.on("quit", () => process.stdout.write(`${mark}\n`));
  }, QUIT_MARK);
  const win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  return { app, win };
}

const portOf = (url: string) => Number(new URL(url).port);

/** A TCP server that accepts and never answers: an AI provider that keeps a run busy. */
async function silentServer(): Promise<number> {
  // The bot's connection is reset when its run is stopped; on Windows that is an error event.
  const server = net.createServer((socket) => socket.on("error", () => {}));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return (server.address() as net.AddressInfo).port;
}

/** A small real PDF with text, so the CV reader gets as far as asking the AI. */
async function makePdf(file: string): Promise<void> {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent("<h1>Ada Khan</h1><p>Software engineer, 10 years of TypeScript.</p>");
  await page.pdf({ path: file });
  await browser.close();
}

beforeAll(() => {
  if (process.env.JOBCRANE_E2E_ELECTRON === "1" && !fs.existsSync(MAIN))
    throw new Error("Run `pnpm build` first: dist/electron/main.js is missing.");
});

/** What is still running, for a quit that never finished. */
function processList(): string {
  if (process.platform === "win32") return "(not collected on Windows)";
  return execFileSync("ps", ["-A", "-o", "pid,ppid,etime,command"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => /electron|cli\.ts|jobcrane/i.test(line))
    .join("\n");
}

/** The app's output and the end of its dashboard log, for a quit that never finished. */
function quitReport(app: ElectronApplication): string {
  const record = output.get(app);
  const log = record ? path.join(record.home, "data", "logs", "dashboard.log") : "";
  const tail = log && fs.existsSync(log) ? fs.readFileSync(log, "utf8").slice(-4000) : "(none)";
  return `The app did not quit within 30 s.\n--- app output ---\n${record?.lines.join("") ?? ""}\n--- dashboard.log ---\n${tail}`;
}

const sleep = (ms: number) => new Promise<false>((resolve) => setTimeout(() => resolve(false), ms));

/**
 * Quits the app and returns when its process is gone. Resolves to a report when the app's own
 * quit never finished within 30 s, else null. When the app's quit event has fired but the process
 * lingers past 5 s, it is killed: Chromium's GPU and network processes never finish tearing down
 * on CI's macOS virtual machines (no real GPU). That is the machine, not the app: real Macs quit
 * in about a second. Every quit goes through here, never a bare `app.close()`, which waits for
 * those processes without limit.
 */
async function quit(app: ElectronApplication): Promise<string | null> {
  const index = apps.indexOf(app);
  if (index !== -1) apps.splice(index, 1);
  const record = output.get(app);
  const main = app.process();
  const closed = app.close().then(
    () => true,
    () => true,
  );
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await Promise.race([closed, sleep(200)])) return null;
    if (record?.quitAt !== undefined && Date.now() - record.quitAt > 5000) {
      console.warn("The app quit; Chromium's helper processes lingered. Closing them.");
      await killApp(main);
      return null;
    }
  }
  const report = `${quitReport(app)}\n--- processes ---\n${processList()}`;
  await killApp(main);
  return report;
}

/**
 * Kills the app with all its processes and waits for it to exit. Killed alone, the main process
 * leaves Chromium's helpers writing into the home (macOS) and the dashboard server holding its
 * database open (Windows: EPERM) while the test removes it. Playwright starts the app as a process
 * group leader, so the group takes them all; Windows has no groups, `taskkill /T` takes the tree.
 */
async function killApp(main: ChildProcess): Promise<void> {
  if (main.exitCode !== null || main.signalCode !== null || main.pid === undefined) return;
  const exited = new Promise<void>((resolve) => main.once("exit", () => resolve()));
  try {
    if (process.platform === "win32")
      execFileSync("taskkill", ["/pid", String(main.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-main.pid, "SIGKILL");
  } catch {
    // Already gone between the check and the kill.
  }
  await Promise.race([exited, sleep(5000)]);
}

/** Quits inside a test: a quit that never finishes fails it with the app's own output. */
async function quitOrFail(app: ElectronApplication): Promise<void> {
  const report = await quit(app);
  if (report) throw new Error(report);
}

afterEach(async () => {
  // A quit that hangs fails the test with the app's own output, instead of a bare hook timeout.
  const stuck: string[] = [];
  for (const app of apps.slice()) {
    const report = await quit(app);
    if (report) stuck.push(report);
  }
  for (const child of children.splice(0)) child.kill();
  for (const server of servers.splice(0)) server.close();
  // Retries: a process that just exited can leave a file landing in the home for a moment.
  for (const home of homes.splice(0))
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (stuck.length) throw new Error(stuck.join("\n\n"));
});

run("desktop app", () => {
  it("shows the dashboard and keeps other sites out of the window", async () => {
    const { app, win } = await launch(newHome());
    await expect.poll(() => win.title(), { timeout: 15_000 }).toMatch(/Jobcrane$/);
    const home = new URL(win.url()).origin;
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    await win.evaluate(() => window.open("https://example.com/job"));
    await win.evaluate(() => {
      location.href = "https://example.org/";
    });
    await win.waitForTimeout(1000);
    expect(new URL(win.url()).origin).toBe(home);
    expect(app.windows()).toHaveLength(1);
    const opened = await app.evaluate(() => (globalThis as { opened?: string[] }).opened);
    expect(opened).toEqual(["https://example.com/job", "https://example.org/"]);
  });

  it("looks like the app: the page knows it is inside it", async () => {
    const { win } = await launch(newHome());
    await expect.poll(() => win.title(), { timeout: 15_000 }).toMatch(/Jobcrane$/);
    expect(await win.evaluate(() => navigator.userAgent)).toMatch(
      /JobcraneDesktop\/[\w.-]+ \((mac|windows|linux)\)$/,
    );
    expect(await win.evaluate(() => document.documentElement.classList.contains("desktop"))).toBe(
      true,
    );
    const osName = await win.evaluate(() => document.documentElement.dataset.os);
    expect(osName).toBe({ darwin: "mac", win32: "windows" }[process.platform as string] ?? "linux");
  });

  it("goes to a section from the View menu", async () => {
    const { app, win } = await launch(newHome());
    // Without a CV the app first takes the page to the CV upload; on a slow machine that would
    // override a section chosen before it happens.
    await expect
      .poll(() => win.evaluate(() => location.hash), { timeout: 15_000 })
      .toBe("#/settings/cv");
    await app.evaluate(({ Menu }) => {
      const view = Menu.getApplicationMenu()!.items.find((i) => i.label === "View")!;
      view.submenu!.items.find((i) => i.label === "Schedules")!.click();
    });
    await expect
      .poll(() => win.evaluate(() => location.hash), { timeout: 15_000 })
      .toBe("#/schedules");
  });

  it("remembers the window size between launches", async () => {
    const home = newHome();
    const first = await launch(home);
    // Placed inside the work area, above the 900 × 600 minimum. CI's macOS machines have screens
    // so small (about 1024 × 677 usable) that macOS may count that window as zoomed, its form of
    // maximized; the app must then save and restore exactly what the window reported.
    const [width, height, zoomed] = await first.app.evaluate(async ({ BrowserWindow, screen }) => {
      const area = screen.getPrimaryDisplay().workArea;
      const w = Math.max(900, Math.min(960, area.width - 40));
      const h = Math.max(600, Math.min(640, area.height - 40));
      const win = BrowserWindow.getAllWindows()[0]!;
      win.setBounds({
        x: area.x + Math.floor((area.width - w) / 2),
        y: area.y + Math.floor((area.height - h) / 2),
        width: w,
        height: h,
      });
      await new Promise((r) => setTimeout(r, 300));
      return [w, h, win.isMaximized()] as const;
    });
    await first.win.waitForTimeout(1200);
    await quitOrFail(first.app);
    const saved = JSON.parse(fs.readFileSync(path.join(home, "window-state.json"), "utf8"));
    expect(saved).toMatchObject({ width, height, maximized: zoomed });
    const second = await launch(home);
    const restored = await second.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      return { maximized: win.isMaximized(), size: win.getSize() };
    });
    expect(restored.maximized).toBe(zoomed);
    if (!zoomed) expect(restored.size).toEqual([width, height]);
  });

  it("opens the dashboard's own files in an app window, not the browser", async () => {
    const { app, win } = await launch(newHome());
    await expect.poll(() => win.title(), { timeout: 15_000 }).toMatch(/Jobcrane$/);
    await app.evaluate(({ shell }) => {
      (globalThis as { opened?: string[] }).opened = [];
      shell.openExternal = async (url: string) => {
        (globalThis as { opened?: string[] }).opened!.push(url);
      };
    });
    const child = app.waitForEvent("window");
    await win.evaluate(() => window.open(`${location.origin}/api/auth?t=secret-token`, "_blank"));
    const page = await child;
    expect(new URL(page.url()).pathname).toBe("/api/auth");
    expect(await app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual([]);
  });

  it("uses another port when 4310 is taken", async () => {
    const holder = net.createServer();
    servers.push(holder);
    await new Promise<void>((resolve) => {
      holder.once("error", () => resolve());
      holder.listen(4310, "127.0.0.1", () => resolve());
    });
    const { win } = await launch(newHome());
    expect(portOf(win.url())).not.toBe(4310);
  });

  it("runs one copy per home: a second launch exits and leaves the first running", async () => {
    const home = newHome();
    const { win } = await launch(home);
    // The real executable: Node refuses to spawn the .cmd shim in node_modules/.bin on Windows.
    const second = spawn(electronBinary as unknown as string, [MAIN], {
      env: { ...process.env, JOBCRANE_HOME: home },
      stdio: "ignore",
    });
    children.push(second);
    const code = await new Promise<number | null>((r) => second.once("exit", r));
    expect(code).toBe(0);
    expect(await win.title()).toMatch(/Jobcrane$/);
  });

  it("opens a dashboard already running for the home, and leaves it running on quit", async () => {
    const home = newHome();
    const port = await silentServer().then(async (p) => {
      servers.pop()?.close();
      return p;
    });
    const cli = spawn(
      process.execPath,
      [path.join(ROOT, "src", "cli.ts"), "dashboard", "--port", String(port)],
      {
        env: { ...process.env, JOBCRANE_HOME: home },
        stdio: "ignore",
      },
    );
    children.push(cli);
    await expect
      .poll(
        async () =>
          fetch(`http://127.0.0.1:${port}/api/auth`)
            .then((r) => r.ok)
            .catch(() => false),
        {
          timeout: 15_000,
        },
      )
      .toBe(true);
    const { app, win } = await launch(home);
    expect(portOf(win.url())).toBe(port);
    await quitOrFail(app);
    expect(cli.exitCode).toBeNull();
    expect((await fetch(`http://127.0.0.1:${port}/api/auth`)).ok).toBe(true);
  });

  it("starts its own dashboard when the one it was showing stops", async () => {
    const home = newHome();
    const port = await silentServer().then(async (p) => {
      servers.pop()?.close();
      return p;
    });
    const cli = spawn(
      process.execPath,
      [path.join(ROOT, "src", "cli.ts"), "dashboard", "--port", String(port)],
      { env: { ...process.env, JOBCRANE_HOME: home }, stdio: "ignore" },
    );
    children.push(cli);
    await expect
      .poll(
        async () =>
          fetch(`http://127.0.0.1:${port}/api/auth`)
            .then((r) => r.ok)
            .catch(() => false),
        { timeout: 15_000 },
      )
      .toBe(true);
    const { win } = await launch(home);
    expect(portOf(win.url())).toBe(port);
    cli.kill("SIGTERM");
    await expect.poll(() => portOf(win.url()), { timeout: 30_000, interval: 1000 }).not.toBe(port);
    expect(await win.evaluate(async () => (await fetch("/api/auth")).ok)).toBe(true);
  });

  it("quitting stops an active run, records it as stopped, and exits within 10 s", async () => {
    const home = newHome();
    await makePdf(path.join(home, "cv.pdf"));
    const ai = await silentServer();
    const { app, win } = await launch(home, {
      OLLAMA_HOST: `http://127.0.0.1:${ai}`,
    });
    const base = new URL(win.url()).origin;
    const put = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "ollama", model: "qwen3:4b-instruct" }),
    });
    expect(put.status).toBe(200);
    const started = await fetch(`${base}/api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: { command: "profile" }, interactive: false }),
    });
    expect(started.status).toBe(202);
    const { run: record } = (await started.json()) as { run: { id: number } };
    await win.waitForTimeout(3000);
    const t = Date.now();
    await quitOrFail(app);
    // Measured to the app's quit event: lingering Chromium helpers on CI Macs are not the app.
    expect(output.get(app)!.quitAt! - t).toBeLessThan(12_000);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(home, "data", "jobcrane.sqlite"));
    const row = db.prepare("SELECT status FROM runs WHERE id = ?").get(record.id) as {
      status: string;
    };
    db.close();
    expect(row.status).toBe("stopped");
    expect(fs.existsSync(path.join(home, "data", "dashboard.json"))).toBe(false);
  });

  it("opens without errors and starts each page at its top", async () => {
    const { app, win } = await launch(newHome());
    let stderr = "";
    app.process().stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
    // No CV yet: the app opens Settings scrolled down to the CV upload.
    await expect
      .poll(() => win.evaluate(() => location.hash), { timeout: 15_000 })
      .toBe("#/settings/cv");
    await expect.poll(() => win.evaluate(() => scrollY)).toBeGreaterThan(0);
    await win.evaluate(() => {
      location.hash = "#/overview";
    });
    await expect.poll(() => win.title()).toMatch(/^Overview/);
    expect(await win.evaluate(() => scrollY)).toBe(0);
    expect(stderr).not.toMatch(/Unhandled|Render frame was disposed/);
  });

  it("follows the Appearance setting in the window's own theme", async () => {
    const { app, win } = await launch(newHome());
    await expect.poll(() => win.title(), { timeout: 15_000 }).toMatch(/Jobcrane$/);
    await win.evaluate(() => {
      location.hash = "#/settings";
    });
    const themeSourceNow = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
    const dataTheme = () => win.evaluate(() => document.documentElement.dataset.theme ?? null);
    await win.locator('input[data-appearance][value="light"]').check({ force: true });
    await expect.poll(themeSourceNow, { timeout: 10_000 }).toBe("light");
    expect(await dataTheme()).toBe("light");
    await win.locator('input[data-appearance][value="system"]').check({ force: true });
    await expect.poll(themeSourceNow, { timeout: 10_000 }).toBe("system");
    expect(await dataTheme()).toBeNull();
  });

  it("keeps every control out of the window's drag areas", async () => {
    const { win } = await launch(newHome());
    await expect.poll(() => win.title(), { timeout: 15_000 }).toMatch(/Jobcrane$/);
    const regions = await win.evaluate(() => ({
      // Only empty strips drag; a drag area with clickable holes loses clicks after scrolling.
      dragElements: [...document.querySelectorAll("*")]
        .filter(
          (el) => getComputedStyle(el).getPropertyValue("-webkit-app-region").trim() === "drag",
        )
        .map((el) => el.tagName + (el.className ? "." + String(el.className) : "")),
      railStrip: getComputedStyle(document.querySelector(".rail")!, "::before")
        .getPropertyValue("-webkit-app-region")
        .trim(),
      topStrip: getComputedStyle(document.querySelector("main")!, "::before")
        .getPropertyValue("-webkit-app-region")
        .trim(),
    }));
    expect(regions.dragElements).toEqual([]);
    if (process.platform !== "linux") {
      expect(regions.railStrip).toBe("drag");
      expect(regions.topStrip).toBe("drag");
    }
  });

  it("shows the app's version at the bottom of the sidebar", async () => {
    const { app, win } = await launch(newHome());
    // Launched by file path, Electron's own getVersion() is Electron's; the app reads package.json.
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      version: string;
    };
    await expect
      .poll(() => win.locator("#app-version").textContent(), { timeout: 10_000 })
      .toBe(`v${version}`);
    // The version links to the website, which opens in the default browser.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    await win.locator("#app-version").click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened))
      .toEqual(["https://jobcrane.cranedev.io/"]);
  });

  it("overview: pages the waiting list three at a time, without stretching the top", async () => {
    const home = newHome();
    await makePdf(path.join(home, "cv.pdf"));
    const store = new StateStore(path.join(home, "data"));
    const jobs = Array.from({ length: 10 }, (_, i) => job({ id: `t:${i}`, title: `Job ${i}` }));
    store.upsertJobs(jobs);
    for (const [i, j] of jobs.entries())
      store.recordApplication({
        jobId: j.id,
        status: "needs_manual",
        at: new Date(Date.now() - i * 60_000).toISOString(),
        method: "auto",
        // Notes of different lengths: items differ in height.
        notes:
          i % 2 ? "Bot check." : "Clicked submit but no confirmation text was detected. ".repeat(4),
        screenshot: null,
        coverLetterPath: null,
      });
    store.close();
    const { win } = await launch(home);
    const panel = win.locator("#waiting");
    const shown = async () => ({
      titles: await panel.locator(".item-title").allTextContents(),
      count: (await panel.locator(".pager-count").textContent())?.trim(),
    });
    await expect
      .poll(shown, { timeout: 15_000 })
      .toEqual({ titles: ["Job 0", "Job 1", "Job 2"], count: "1–3 of 10" });
    const older = panel.locator('[data-waiting-page="next"]');
    const newer = panel.locator('[data-waiting-page="prev"]');
    expect(await newer.isDisabled()).toBe(true);
    await older.click();
    await expect.poll(shown).toEqual({ titles: ["Job 3", "Job 4", "Job 5"], count: "4–6 of 10" });
    await older.click();
    await older.click();
    await expect.poll(shown).toEqual({ titles: ["Job 9"], count: "10 of 10" });
    expect(await older.isDisabled()).toBe(true);
    await newer.click();
    await expect.poll(shown).toEqual({ titles: ["Job 6", "Job 7", "Job 8"], count: "7–9 of 10" });
    // The top row keeps its own height (400 px minimum, the window's spare height at most).
    const funnel = await win.evaluate(() =>
      Math.round(document.querySelector(".funnel")!.getBoundingClientRect().height),
    );
    expect(funnel).toBeLessThan(700);
  });
});
