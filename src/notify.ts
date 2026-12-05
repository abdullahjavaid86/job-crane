import { execFile } from "node:child_process";
import type { HostPort } from "./host.ts";
import { log } from "./log.ts";

export interface Notice {
  title: string;
  subtitle?: string;
  message: string;
}

/** An AppleScript string literal; questions come from scraped pages, so nothing is trusted. */
export const appleScriptString = (s: string) =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const oneLine = (s: string, max: number) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export function notificationScript(n: Notice): string {
  const subtitle = n.subtitle ? ` subtitle ${appleScriptString(oneLine(n.subtitle, 80))}` : "";
  return `display notification ${appleScriptString(oneLine(n.message, 220))} with title ${appleScriptString(oneLine(n.title, 60))}${subtitle} sound name "Glass"`;
}

type Run = (file: string, args: string[], done: (err: Error | null) => void) => unknown;

/** Posts a macOS notification. Never throws: a missed banner must not break a run. */
export function macNotify(n: Notice, run: Run = execFile): void {
  run("osascript", ["-e", notificationScript(n)], (err) => {
    if (err) log.warn(`notification failed: ${err.message}`);
  });
}

/** "A run is waiting for you." With a password set the question stays out: it can name jobs. */
export function waitingNotice(
  runId: number,
  port: number,
  question: string,
  hideQuestion: boolean,
): Notice {
  const url = `http://127.0.0.1:${port}`;
  return {
    title: "Jobcrane",
    subtitle: `Run #${runId} is waiting for you`,
    message: hideQuestion ? `Answer at ${url}` : `Answer at ${url}: ${question}`,
  };
}

/**
 * Inside the desktop app, the app shows the notification (on every OS). From a terminal, macOS
 * gets one through osascript; other systems get none.
 */
export function notifyWaiting(
  n: Notice,
  host: { port?: HostPort | undefined; platform: NodeJS.Platform },
  mac: (n: Notice) => void = macNotify,
): void {
  if (host.port)
    // Node's IPC channel to the app, not window.postMessage: there is no origin to target.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    host.port.postMessage({ type: "notify", notice: n });
  else if (host.platform === "darwin") mac(n);
}
