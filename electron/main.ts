import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeTheme,
  Notification,
  screen,
  session,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
} from "electron";
import electronUpdater from "electron-updater";
import { loadConfig } from "../src/config.ts";
import { canImport, importProject } from "../src/importProject.ts";
import type { Notice } from "../src/notify.ts";
import { ServerStartError, startServer, type ServerHandle } from "./server.ts";
import { runActive } from "../src/runner/lock.ts";
import { installCommand } from "./shellCommand.ts";
import { createTray } from "./tray.ts";
import { appMenuTemplate, contextMenuTemplate } from "./menu.ts";
import {
  desktopUserAgent,
  loadWindowState,
  MIN_SIZE,
  saveWindowState,
  themeSource,
  windowOptions,
} from "./window.ts";
import { UpdateController, updateMode, type UpdateFormat } from "./updates.ts";
import { COMPANY_URL, RELEASES_URL, REPO_URL, WEBSITE_URL } from "./links.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");
const CLI = path.join(import.meta.dirname, "..", "src", "cli.js");
const BUILD = path.join(ROOT, "build");
const ALLOW_DEVTOOLS = process.env.JOBCRANE_ALLOW_DEVTOOLS === "true";
const CRASH_WINDOW_MS = 60_000;

let win: BrowserWindow | null = null;
let server: ServerHandle | null = null;
/** A server being started (first launch, or after a crash); quitting waits for it. */
let starting: Promise<ServerHandle | null> | null = null;
let quitting = false;
let stopped = false;
let lastCrash = 0;
let tray: { refresh(): void } | null = null;
let updates: UpdateController | null = null;

// The app's home holds cv.pdf, instructions.txt and data/, as the project folder does for the CLI.
// Electron's own files go there too, so the one-copy lock below is per home.
process.env.JOBCRANE_HOME ||= app.getPath("userData");
app.setPath("userData", process.env.JOBCRANE_HOME);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.on("activate", () => showWindow());
  app.on("before-quit", (e) => {
    quitting = true;
    if (stopped || (!server && !starting)) return;
    e.preventDefault();
    // A server still starting is stopped once it is up, so its run is stopped, not cut off.
    const current = server ? Promise.resolve(server) : starting!;
    void current
      .then((s) => s?.stop())
      .finally(() => {
        stopped = true;
        app.quit();
      });
  });
  // Closing the window keeps the app (and its schedules) running in the tray.
  app.on("window-all-closed", () => {});
  void app.whenReady().then(start);
}

async function start(): Promise<void> {
  // Windows groups notifications and the taskbar entry by this id (the installer's appId).
  if (process.platform === "win32") app.setAppUserModelId("com.jobcrane.app");
  app.setAboutPanelOptions({
    applicationName: "Jobcrane",
    applicationVersion: app.getVersion(),
    copyright: "Copyright © 2026 Abdullah Javaid, Cranedev.io",
    credits: `Made by Cranedev.io (${COMPANY_URL}). Open source under the MIT licence.`,
    website: WEBSITE_URL,
  });
  // The dashboard needs no camera, microphone, location, or notifications from the page.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // Settings → Appearance changed in the window: the window's own theme follows at once.
  session.defaultSession.webRequest.onCompleted({ urls: ["*://127.0.0.1/*"] }, (d) => {
    if (d.method === "PUT" && d.statusCode === 200 && new URL(d.url).pathname === "/api/appearance")
      void syncTheme();
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate(process.platform, {
        navigate,
        newRun: () => navigate("#/runs"),
        openReleases: () => openOutside(RELEASES_URL),
        reportProblem: () => openOutside(`${REPO_URL}/issues/new`),
        openWebsite: () => openOutside(WEBSITE_URL),
        openCompany: () => openOutside(COMPANY_URL),
      }),
    ),
  );
  followTheme();
  tray = createTray(BUILD, {
    open: showWindow,
    quit: () => app.quit(),
    extra: () => [
      ...updateMenuItems(),
      {
        label: "Import from a project folder…",
        // Only while nothing of the user's would be replaced.
        enabled:
          Boolean(server && !server.attached) &&
          canImport(loadConfig(process.env.JOBCRANE_HOME!).dataDir),
        click: () => void importFromTray(),
      },
      { label: "Install the jobcrane command…", click: () => void installJobcraneCommand() },
    ],
  });
  // Later, so the signature check and the network request stay off the startup path.
  setTimeout(startUpdates, 10_000).unref();
  await offerImport(process.env.JOBCRANE_HOME!);
  await launchServer();
}

/** First launch: bring over the data of a terminal setup (jobs, schedules, sign-ins, keys). */
/** First launch: bring over the data of a terminal setup (jobs, schedules, sign-ins, keys). */
async function offerImport(home: string): Promise<void> {
  if (!canImport(loadConfig(home).dataDir)) return;
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: "Bring over your Jobcrane data?",
    detail:
      "If you used Jobcrane from a terminal, pick its project folder to copy your jobs, schedules, sign-ins, CV, and settings. You can also do this later from the Jobcrane menu, until the app has jobs or runs of its own.",
    buttons: ["Import…", "Start fresh"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await importFromFolder(home);
}

/** Picks a project folder and imports it. The caller makes sure no server is using the data. */
async function importFromFolder(home: string): Promise<void> {
  const picked = await dialog.showOpenDialog({
    title: "Pick Jobcrane's project folder",
    properties: ["openDirectory"],
  });
  const from = picked.filePaths[0];
  if (picked.canceled || !from) return;
  try {
    const { copied, apiKey, notes } = importProject(from, home, loadConfig(home).dataDir);
    await dialog.showMessageBox({
      type: "info",
      message: "Imported",
      detail: [
        `Copied ${copied.join(", ")}${apiKey ? ", and the API key from .env" : ""}.`,
        ...notes,
      ].join("\n\n"),
    });
  } catch (err) {
    await dialog.showMessageBox({
      type: "error",
      message: "Nothing was imported",
      detail: (err as Error).message,
    });
  }
}

/** From the tray, while the app has no jobs or runs: stop the server, import, start again. */
async function importFromTray(): Promise<void> {
  const home = process.env.JOBCRANE_HOME!;
  if (!server || server.attached) return;
  if (!canImport(loadConfig(home).dataDir)) {
    await dialog.showMessageBox({
      type: "info",
      message: "Import is no longer possible",
      detail: "The app has jobs or runs of its own now, and importing would replace them.",
    });
    tray?.refresh();
    return;
  }
  const current = server;
  server = null;
  stopped = true;
  await current.stop();
  stopped = false;
  await importFromFolder(home);
  await launchServer();
  tray?.refresh();
}

async function launchServer(): Promise<void> {
  const home = process.env.JOBCRANE_HOME!;
  try {
    starting = startServer({
      home,
      dataDir: loadConfig(home).dataDir,
      cli: CLI,
      // A run is waiting for an answer.
      onNotify: (n) => {
        askAttention();
        notify(n);
      },
      onExit: (code) => void serverCrashed(code),
      // The service or terminal dashboard the app was showing stopped: run one of our own.
      onGone: () => {
        if (quitting) return;
        server = null;
        void launchServer();
      },
    }).catch((err: unknown) => {
      if (!quitting) showStartError(err);
      return null;
    });
    server = await starting;
  } finally {
    starting = null;
  }
  if (server && !quitting) openWindow(server.port);
  tray?.refresh();
}

/** Restarts once; a second crash within a minute is shown instead of looping. */
async function serverCrashed(code: number): Promise<void> {
  if (quitting) return;
  const now = Date.now();
  if (now - lastCrash < CRASH_WINDOW_MS) {
    showStartError(new Error(`The dashboard stopped twice within a minute (exit code ${code}).`));
    return;
  }
  lastCrash = now;
  server = null;
  await launchServer();
}

function origin(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** The dashboard's origin now; it changes when a crashed server restarts on another port. */
let currentOrigin = "";

const WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  devTools: ALLOW_DEVTOOLS,
  spellcheck: true,
} as const;

const stateFile = () => path.join(process.env.JOBCRANE_HOME!, "window-state.json");

function openWindow(port: number): void {
  currentOrigin = origin(port);
  void syncTheme();
  if (win) {
    void win.loadURL(`${currentOrigin}/`);
    return;
  }
  const screens = screen.getAllDisplays().map((d) => d.workArea);
  const state = loadWindowState(stateFile(), screens);
  win = new BrowserWindow({
    ...windowOptions(process.platform, nativeTheme.shouldUseDarkColors),
    ...(state.x === undefined || state.y === undefined ? {} : { x: state.x, y: state.y }),
    width: state.width,
    height: state.height,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: "Jobcrane",
    webPreferences: WEB_PREFERENCES,
  });
  if (state.maximized) win.maximize();
  guardContents(win);
  win.webContents.setUserAgent(
    desktopUserAgent(win.webContents.getUserAgent(), app.getVersion(), process.platform),
  );
  // A desktop app does not pinch-zoom; View → Zoom is still there. The limit needs a loaded page:
  // set before that, it rejects with "Render frame was disposed".
  win.webContents.on("did-finish-load", () => {
    win?.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  });
  const remember = () => {
    if (!win || win.isMinimized()) return;
    const maximized = win.isMaximized() || win.isFullScreen();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    saveWindowState(stateFile(), { ...bounds, maximized });
  };
  let timer: NodeJS.Timeout | undefined;
  const rememberSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(remember, 500);
  };
  win.on("resize", rememberSoon);
  win.on("move", rememberSoon);
  win.on("close", (e) => {
    remember();
    if (quitting) return;
    e.preventDefault();
    win?.hide();
  });
  win.on("focus", clearAttention);
  // A change made in a browser tab shows when the window comes back.
  win.on("focus", () => void syncTheme());
  win.once("ready-to-show", () => win?.show());
  void win.loadURL(`${currentOrigin}/`);
}

/**
 * The window shows only the dashboard. Its own pages that open a new window (a PDF, a cover
 * letter) open in an app window, so session tokens in their links never reach a browser's
 * history; other sites open in the default browser.
 */
function guardContents(w: BrowserWindow): void {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).origin === currentOrigin)
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 960,
          height: 1000,
          backgroundColor: windowOptions(process.platform, nativeTheme.shouldUseDarkColors)
            .backgroundColor,
          webPreferences: WEB_PREFERENCES,
        },
      };
    openOutside(url);
    return { action: "deny" };
  });
  w.webContents.on("did-create-window", (child) => guardContents(child));
  w.webContents.on("will-navigate", (e, url) => {
    if (new URL(url).origin === currentOrigin) return;
    e.preventDefault();
    openOutside(url);
  });
  w.webContents.on("context-menu", (_e, params) => contextMenu(w, params));
}

/**
 * The window's own theme (sidebar material, title bar, the page's light or dark) follows
 * Settings → Appearance, read from the dashboard's open `GET /api/auth`.
 */
async function syncTheme(): Promise<void> {
  if (!currentOrigin) return;
  try {
    const res = await fetch(`${currentOrigin}/api/auth`);
    nativeTheme.themeSource = themeSource(await res.json());
  } catch {
    // The dashboard is restarting; the next start or focus catches up.
  }
}

/** Windows: the caption buttons follow a theme change while the app is open. */
function followTheme(): void {
  nativeTheme.on("updated", () => {
    if (!win || process.platform !== "win32") return;
    const { titleBarOverlay } = windowOptions("win32", nativeTheme.shouldUseDarkColors);
    if (titleBarOverlay) win.setTitleBarOverlay(titleBarOverlay);
  });
}

const SECTION_HASHES = new Set(["#/overview", "#/jobs", "#/runs", "#/schedules", "#/settings"]);

/** Shows a dashboard section from the menu. */
function navigate(hash: string): void {
  if (!win || !SECTION_HASHES.has(hash)) return;
  showWindow();
  void win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`);
}

function contextMenu(w: BrowserWindow, params: ContextMenuParams): void {
  const template = contextMenuTemplate(params, (word) => w.webContents.replaceMisspelling(word));
  if (template.length) Menu.buildFromTemplate(template).popup({ window: w });
}

/** A run waits for an answer and the window is not in front: dock badge and bounce, taskbar flash. */
function askAttention(): void {
  if (!win || win.isFocused()) return;
  if (process.platform === "darwin") {
    app.dock?.setBadge("1");
    app.dock?.bounce("informational");
  } else {
    app.setBadgeCount(1);
    win.flashFrame(true);
  }
}

function clearAttention(): void {
  if (process.platform === "darwin") app.dock?.setBadge("");
  else app.setBadgeCount(0);
  win?.flashFrame(false);
}

function openOutside(url: string): void {
  const { protocol } = new URL(url);
  if (protocol === "https:" || protocol === "http:") void shell.openExternal(url);
}

function showWindow(): void {
  if (!win) return;
  win.show();
  win.focus();
}

function notify(n: Notice): void {
  if (!Notification.isSupported()) return;
  const note = new Notification({
    title: n.title,
    ...(n.subtitle ? { subtitle: n.subtitle } : {}),
    body: n.message,
  });
  note.on("click", showWindow);
  note.show();
}

/** Checks GitHub Releases for new versions; only in the installed app, never in development. */
function startUpdates(): void {
  if (!app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  const format: UpdateFormat =
    process.platform === "darwin"
      ? "dmg"
      : process.platform === "win32"
        ? "nsis"
        : process.env.APPIMAGE
          ? "AppImage"
          : "deb";
  updates = new UpdateController({
    updater: autoUpdater,
    mode: updateMode(process.platform, { signed: macSigned(), format }),
    currentVersion: app.getVersion(),
    isRunActive: async () => runActive(loadConfig(process.env.JOBCRANE_HOME!).dataDir),
    notify: (n) => {
      tray?.refresh();
      notify(
        n.kind === "ready"
          ? {
              title: "Jobcrane",
              message: `Version ${n.version} is ready. Restart Jobcrane from its menu to update.`,
            }
          : {
              title: "Jobcrane",
              message: `Version ${n.version} is available. Download it from the Jobcrane menu.`,
            },
      );
    },
    log: (m) => console.warn(m),
    // Installing quits the app; without this the hide-on-close handler would cancel the quit.
    beforeInstall: () => {
      quitting = true;
    },
  });
  updates.start();
}

function updateMenuItems(): MenuItemConstructorOptions[] {
  const state = updates?.state();
  if (state?.kind === "ready")
    return [
      {
        label: `Restart to update to ${state.version}`,
        click: () => void restartToUpdate(),
      },
    ];
  if (state?.kind === "available")
    return [{ label: `Download version ${state.version}…`, click: () => openOutside(state.url) }];
  return [];
}

async function restartToUpdate(): Promise<void> {
  if (await runActive(loadConfig(process.env.JOBCRANE_HOME!).dataDir))
    notify({
      title: "Jobcrane",
      message: "Jobcrane will restart to update when the current run ends.",
    });
  await updates?.restart();
}

/** Signed with a Developer ID: only then can macOS install updates in place. */
function macSigned(): boolean {
  if (process.platform !== "darwin") return false;
  // codesign prints its report on stderr.
  const r = spawnSync("codesign", ["-dv", "--verbose=2", process.execPath], { encoding: "utf8" });
  return `${r.stderr}`.includes("Authority=Developer ID Application");
}

/** Lets any terminal run this app's bot (`jobcrane report`, `jobcrane service install`, …). */
async function installJobcraneCommand(): Promise<void> {
  const result = await installCommand(process.platform, {
    home: os.homedir(),
    pathEnv: process.env.PATH ?? "",
    ...(process.env.LOCALAPPDATA ? { localAppData: process.env.LOCALAPPDATA } : {}),
    tmpDir: os.tmpdir(),
    target: {
      exe: process.execPath,
      cli: CLI,
      home: process.env.JOBCRANE_HOME!,
    },
    writeFile: (file, text, mode) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text, { mode });
    },
    removeFile: (file) => fs.rmSync(file, { force: true }),
    ...(process.env.APPIMAGE ? { appImage: process.env.APPIMAGE } : {}),
    run: (file, args, env) =>
      new Promise((resolve) =>
        execFile(
          file,
          args,
          { encoding: "utf8", env: { ...process.env, ...env } },
          (err, stdout, stderr) =>
            resolve({ ok: !err, out: `${stdout}${stderr}` || (err?.message ?? "") }),
        ),
      ),
  });
  await dialog.showMessageBox(
    "error" in result
      ? { type: "error", message: "The jobcrane command was not installed", detail: result.error }
      : {
          type: "info",
          message: "The jobcrane command is installed",
          detail: `Installed at ${result.path}. Try \`jobcrane report\` in a terminal.${result.note ? ` ${result.note}` : ""}`,
        },
  );
}

function showStartError(err: unknown): void {
  const detail = err instanceof ServerStartError && err.logTail ? err.logTail : "";
  dialog.showMessageBoxSync({
    type: "error",
    message: (err as Error).message,
    detail: detail || "No output from the dashboard.",
    buttons: ["Quit"],
  });
  app.quit();
}
