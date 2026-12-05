import { spawn, type ChildProcess } from "node:child_process";
import { liveInstance } from "../src/dashboard/instance.ts";
import { HOST_IPC_ENV, type AppMessage, type HostMessage } from "../src/host.ts";
import type { Notice } from "../src/notify.ts";
import { pickPort } from "./port.ts";

const READY_TIMEOUT_MS = 20_000;
// Longer than the 5 s the server gives an active run when the app quits, plus its shutdown.
export const STOP_TIMEOUT_MS = 15_000;
const LOG_LINES = 50;

export interface ServerHandle {
  port: number;
  /** True when another process (the service, a terminal) already serves this home. */
  attached: boolean;
  /** Stops a server this app started; an attached one keeps running. */
  stop(): Promise<void>;
}

export interface StartServerOptions {
  home: string;
  dataDir: string;
  /** The compiled CLI, `dist/src/cli.js`. */
  cli: string;
  onNotify(notice: Notice): void;
  /** The server exited without being asked to. */
  onExit(code: number): void;
  /** A server the app attached to (the service, a terminal) stopped. */
  onGone(): void;
}

export class ServerStartError extends Error {
  readonly logTail: string;
  constructor(message: string, logTail: string) {
    super(message);
    this.name = "ServerStartError";
    this.logTail = logTail;
  }
}

/**
 * Opens the dashboard for this home: the one already running if there is one, otherwise a new
 * child process, so its synchronous database work never freezes the window. The child is
 * Electron's binary acting as Node, exactly how runs start (an Electron utility process is not
 * used: pdf.js decides it is not in Node there and fails to load).
 */
export async function startServer(opts: StartServerOptions): Promise<ServerHandle> {
  const running = await liveInstance(opts.dataDir);
  if (running !== null) {
    const unwatch = watchServer(running, { onGone: opts.onGone });
    return {
      port: running,
      attached: true,
      // It belongs to someone else (the service, a terminal): leave it running.
      stop: async () => unwatch(),
    };
  }

  const port = await pickPort();
  const child = spawn(process.execPath, [opts.cli, "dashboard", "--port", String(port)], {
    env: {
      ...process.env,
      JOBCRANE_HOME: opts.home,
      ELECTRON_RUN_AS_NODE: "1",
      [HOST_IPC_ENV]: "1",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  const lines: string[] = [];
  const keep = (chunk: Buffer) => {
    lines.push(...chunk.toString("utf8").split(/\r?\n/).filter(Boolean));
    lines.splice(0, Math.max(0, lines.length - LOG_LINES));
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);

  let stopping = false;
  let started = false;
  await new Promise<void>((resolve, reject) => {
    const fail = (why: string) => {
      clearTimeout(timer);
      child.kill();
      reject(new ServerStartError(why, lines.join("\n")));
    };
    const timer = setTimeout(
      () => fail(`The dashboard did not start within ${READY_TIMEOUT_MS / 1000} s.`),
      READY_TIMEOUT_MS,
    );
    child.on("message", (m: HostMessage) => {
      if (m.type === "ready") {
        clearTimeout(timer);
        started = true;
        resolve();
      } else if (m.type === "notify") opts.onNotify(m.notice);
    });
    child.on("error", (err) => {
      // After start, a late error (e.g. the IPC channel closing during shutdown) is only logged.
      if (!started) fail(`The dashboard could not start: ${err.message}`);
      else console.warn(`dashboard process: ${err.message}`);
    });
    child.once("exit", (code) => {
      if (!started) fail(`The dashboard stopped while starting (exit code ${code}).`);
      else if (!stopping) opts.onExit(code ?? 1);
    });
  });

  return {
    port,
    attached: false,
    stop: () => stopChild(child, () => (stopping = true)),
  };
}

/** Asks the server to stop (it ends an active run first), and kills it after 15 s. */
function stopChild(child: ChildProcess, markStopping: () => void): Promise<void> {
  markStopping();
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    const stop: AppMessage = { type: "stop" };
    if (child.connected) child.send(stop);
    else child.kill("SIGTERM");
  });
}

async function answers(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth`, {
      signal: AbortSignal.timeout(2000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Watches a dashboard the app did not start. Two missed checks in a row (10 s) mean it stopped,
 * not that it was busy; `onGone` is called once and the watch ends. Returns a function to stop.
 */
export function watchServer(
  port: number,
  o: {
    onGone(): void;
    probe?: (port: number) => Promise<boolean>;
    every?: (fn: () => void) => () => void;
  },
): () => void {
  const probe = o.probe ?? answers;
  const every =
    o.every ??
    ((fn: () => void) => {
      const t = setInterval(fn, 5000);
      return () => clearInterval(t);
    });
  let misses = 0;
  let done = false;
  let checking = false;
  const check = async () => {
    if (done || checking) return;
    checking = true;
    const ok = await probe(port);
    checking = false;
    if (done) return;
    misses = ok ? 0 : misses + 1;
    if (misses >= 2) {
      stop();
      o.onGone();
    }
  };
  const cancel = every(() => void check());
  function stop() {
    done = true;
    cancel();
  }
  return stop;
}
