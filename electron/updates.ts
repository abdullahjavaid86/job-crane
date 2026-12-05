import { RELEASES_URL } from "./links.ts";

const EVERY_MS = 6 * 60 * 60 * 1000;
const RUN_CHECK_MS = 30_000;

export type UpdateMode = "install" | "notify";

const parseVersion = (v: string) => {
  const [core = "", pre] = v.replace(/^v/, "").split("-", 2);
  return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
};

/** `a` is a later version than `b` (semver order; a pre-release sorts before its release). */
export function isNewer(a: string, b: string): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  if (x.pre === y.pre) return false;
  if (x.pre === undefined) return true;
  if (y.pre === undefined) return false;
  return x.pre.localeCompare(y.pre, "en", { numeric: true }) > 0;
}
export type UpdateFormat = "dmg" | "nsis" | "AppImage" | "deb";

/**
 * macOS refuses to install updates to an unsigned app, and a .deb belongs to the package manager,
 * so those only tell the user. Windows and AppImage update in place.
 */
export function updateMode(
  platform: NodeJS.Platform,
  build: { signed: boolean; format: UpdateFormat },
): UpdateMode {
  if (platform === "darwin") return build.signed ? "install" : "notify";
  return build.format === "deb" ? "notify" : "install";
}

/** The part of electron-updater's autoUpdater this uses; tests pass a fake. */
export interface Updater {
  autoDownload: boolean;
  checkForUpdates(): Promise<{ updateInfo: { version: string } } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(): void;
}

export type UpdateNotice =
  | { kind: "available"; version: string; url: string }
  | { kind: "ready"; version: string };

export type UpdateState = UpdateNotice | { kind: "none" };

export interface UpdateControllerOptions {
  updater: Updater;
  mode: UpdateMode;
  currentVersion: string;
  /** A run is active: restarting now would cut it off. */
  isRunActive(): Promise<boolean>;
  notify(notice: UpdateNotice): void;
  log(message: string): void;
  setInterval?: (fn: () => void, ms: number) => () => void;
  waitBetweenRunChecks?: (ms: number) => Promise<void>;
  /** Called just before the app quits to install (the app marks itself as quitting). */
  beforeInstall?: () => void;
}

/** Checks for a new version on start and every 6 hours; never restarts on its own. */
export class UpdateController {
  readonly #o: UpdateControllerOptions;
  #state: UpdateState = { kind: "none" };
  #cancel: (() => void) | null = null;
  #checking = false;
  #restarting = false;

  constructor(options: UpdateControllerOptions) {
    this.#o = options;
    // Downloads only where they can be installed.
    options.updater.autoDownload = false;
  }

  state(): UpdateState {
    return this.#state;
  }

  start(): void {
    void this.check();
    const every =
      this.#o.setInterval ??
      ((fn: () => void, ms: number) => {
        const t = setInterval(fn, ms);
        return () => clearInterval(t);
      });
    this.#cancel = every(() => void this.check(), EVERY_MS);
  }

  stop(): void {
    this.#cancel?.();
    this.#cancel = null;
  }

  async check(): Promise<void> {
    if (this.#checking || this.#state.kind === "ready") return;
    this.#checking = true;
    try {
      const found = await this.#o.updater.checkForUpdates();
      const version = found?.updateInfo.version;
      if (!version || !isNewer(version, this.#o.currentVersion)) return;
      if (this.#state.kind === "available" && this.#state.version === version) return;
      if (this.#o.mode === "notify") {
        this.#state = { kind: "available", version, url: `${RELEASES_URL}/tag/v${version}` };
      } else {
        await this.#o.updater.downloadUpdate();
        this.#state = { kind: "ready", version };
      }
      this.#o.notify(this.#state);
    } catch (err) {
      // Offline, or GitHub's rate limit: try again at the next check.
      this.#o.log(`update check failed: ${(err as Error).message}`);
    } finally {
      this.#checking = false;
    }
  }

  /** Installs a downloaded update, waiting first for an active run to finish. */
  async restart(): Promise<"restarting" | "waiting" | "nothing"> {
    if (this.#state.kind !== "ready") return "nothing";
    // Already waiting for a run to end: one wait is enough.
    if (this.#restarting) return "waiting";
    this.#restarting = true;
    const wait =
      this.#o.waitBetweenRunChecks ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    while (await this.#o.isRunActive()) await wait(RUN_CHECK_MS);
    this.#o.beforeInstall?.();
    this.#o.updater.quitAndInstall();
    return "restarting";
  }
}
