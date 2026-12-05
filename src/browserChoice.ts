import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright";

export type BrowserChoice =
  | { kind: "channel"; channel: "chrome" | "msedge" }
  | { kind: "bundled"; executablePath: string }
  | { kind: "none" };

export const NO_BROWSER_MESSAGE = "No browser found. Settings → General → Download browser";

export class NoBrowserError extends Error {
  constructor() {
    super(NO_BROWSER_MESSAGE);
    this.name = "NoBrowserError";
  }
}

interface ChooseDeps {
  exists(p: string): boolean;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** Where Playwright's own Chromium would be, or null when Playwright cannot say. */
  playwrightPath: string | null;
}

type Channel = "chrome" | "msedge";

/** The usual install locations, the same ones Playwright's `channel` option looks in. */
function channelPaths(
  platform: NodeJS.Platform,
  env: ChooseDeps["env"],
): Record<Channel, string[]> {
  if (platform === "darwin")
    return {
      chrome: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
      msedge: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
    };
  if (platform === "win32") {
    const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env["PROGRAMFILES(X86)"]].filter(
      (r): r is string => Boolean(r),
    );
    const under = (...rest: string[]) => roots.map((r) => path.win32.join(r, ...rest));
    return {
      chrome: under("Google", "Chrome", "Application", "chrome.exe"),
      msedge: under("Microsoft", "Edge", "Application", "msedge.exe"),
    };
  }
  return { chrome: ["/opt/google/chrome/chrome"], msedge: ["/opt/microsoft/msedge/msedge"] };
}

/**
 * Playwright's Chromium first when it is already downloaded: the bot's browser profile (and the
 * sign-ins in it) was made with it, and Chrome cannot read Chromium's encrypted cookies. Otherwise
 * an installed Chrome, then Edge, so most computers need no download (Chromium takes about 600 MB).
 */
export function chooseBrowser(deps: ChooseDeps): BrowserChoice {
  if (deps.playwrightPath && deps.exists(deps.playwrightPath))
    return { kind: "bundled", executablePath: deps.playwrightPath };
  const paths = channelPaths(deps.platform, deps.env);
  for (const channel of ["chrome", "msedge"] as const)
    if (paths[channel].some((p) => deps.exists(p))) return { kind: "channel", channel };
  return { kind: "none" };
}

function playwrightChromium(): string | null {
  try {
    return chromium.executablePath();
  } catch {
    return null;
  }
}

/** The browser on this computer, looked up now. */
export const currentBrowser = (): BrowserChoice =>
  chooseBrowser({
    exists: fs.existsSync,
    platform: process.platform,
    env: process.env,
    playwrightPath: playwrightChromium(),
  });

/**
 * Playwright options for the choice. Its own Chromium gets none: given an explicit path, Playwright
 * runs headless pages in the full browser instead of its headless build, about three times slower.
 */
export function launchOptions(choice: BrowserChoice): { channel?: Channel } {
  if (choice.kind === "channel") return { channel: choice.channel };
  if (choice.kind === "bundled") return {};
  throw new NoBrowserError();
}

const NAMES = { chrome: "Google Chrome", msedge: "Microsoft Edge" } as const;

/** How Settings names the browser. */
export function describeBrowser(choice: BrowserChoice): string {
  if (choice.kind === "channel") return NAMES[choice.channel];
  return choice.kind === "bundled" ? "Downloaded Chromium" : "None";
}

type BrowserName = "bundled" | "chrome" | "msedge";
const RECORD = "jobcrane-browser.json";

const nameOf = (c: BrowserChoice): BrowserName | null =>
  c.kind === "channel" ? c.channel : c.kind === "bundled" ? "bundled" : null;

/** The named browser if it is on this computer now. */
function available(name: BrowserName, deps: ChooseDeps): BrowserChoice | null {
  if (name === "bundled")
    return deps.playwrightPath && deps.exists(deps.playwrightPath)
      ? { kind: "bundled", executablePath: deps.playwrightPath }
      : null;
  const paths = channelPaths(deps.platform, deps.env)[name];
  return paths.some((p) => deps.exists(p)) ? { kind: "channel", channel: name } : null;
}

function readRecord(profileDir: string): BrowserName | null {
  try {
    const { browser } = JSON.parse(fs.readFileSync(path.join(profileDir, RECORD), "utf8")) as {
      browser?: unknown;
    };
    return browser === "bundled" || browser === "chrome" || browser === "msedge" ? browser : null;
  } catch {
    return null;
  }
}

const DISPLAY: Record<BrowserName, string> = {
  bundled: "Downloaded Chromium",
  chrome: "Google Chrome",
  msedge: "Microsoft Edge",
};

/**
 * The browser for the bot's profile. Sign-ins live in the profile, encrypted per browser, so the
 * browser that made it is kept while it exists; only a new profile picks the best one. A profile
 * from before this record was made by Playwright's Chromium. `record` writes the choice (when a
 * browser is about to open it); Settings only looks.
 */
export function browserForProfile(
  profileDir: string,
  deps: ChooseDeps,
  record: boolean,
): { choice: BrowserChoice; note?: string } {
  const recorded =
    readRecord(profileDir) ?? (fs.existsSync(profileDir) ? ("bundled" as const) : null);
  const kept = recorded ? available(recorded, deps) : null;
  const choice = kept ?? chooseBrowser(deps);
  const name = nameOf(choice);
  if (record && name && name !== readRecord(profileDir)) {
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, RECORD), JSON.stringify({ browser: name }));
  }
  if (recorded && !kept && name)
    return {
      choice,
      note: `The browser your sign-ins were saved in (${DISPLAY[recorded]}) is not available; using ${DISPLAY[name]}. You may need to sign in to job sites again.`,
    };
  return { choice };
}

/** browserForProfile on this computer. */
export const profileBrowser = (profileDir: string, record: boolean) =>
  browserForProfile(
    profileDir,
    {
      exists: fs.existsSync,
      platform: process.platform,
      env: process.env,
      playwrightPath: playwrightChromium(),
    },
    record,
  );
