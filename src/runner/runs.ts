import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import process from "node:process";
import type { ControlStore, RunRecord, RunStatus } from "../store/control.ts";
import { MAX_LOG_CHARS } from "../store/control.ts";
import { ASK_PREFIX } from "../prompt.ts";
import { readLock, RunLockedError } from "./lock.ts";
import { taskArgs, type RunSettings, type TaskSpec } from "./tasks.ts";

export type RunEvent =
  | { type: "line"; text: string }
  | { type: "progress"; text: string }
  | { type: "ask"; question: string }
  | { type: "answered"; answer: string }
  | { type: "status"; run: RunRecord };

interface LiveRun {
  record: RunRecord;
  child: ChildProcess;
  log: string;
  question: string | null;
  stopRequested: boolean;
  listeners: Set<(e: RunEvent) => void>;
  done: Promise<RunRecord>;
}

export class RunBusyError extends Error {
  /** The dashboard run in the way, or null when the lock is held from a terminal. */
  readonly activeRunId: number | null;
  constructor(activeRunId: number | null, message?: string) {
    super(message ?? `Run #${activeRunId} is still going; wait for it or stop it first.`);
    this.activeRunId = activeRunId;
  }
}

export interface RunManagerOptions {
  control: ControlStore;
  cwd: string;
  /** Where the run lock lives; a terminal run holding it blocks dashboard runs too. */
  dataDir: string;
  /** What to execute; defaults to this project's CLI. Injectable for tests. */
  spawnArgs?: (task: TaskSpec, settings: RunSettings) => { command: string; args: string[] };
  /** Called when a run starts waiting for an answer, e.g. to notify someone who closed the tab. */
  onQuestion?: (run: RunRecord, question: string) => void;
}

/** `cli.ts` in source, `cli.js` in the compiled build: the same extension as the asking module. */
export const cliPath = (moduleFile: string) =>
  path.join(path.dirname(moduleFile), "..", `cli${path.extname(moduleFile)}`);

const CLI = cliPath(import.meta.filename);

/**
 * How to start the CLI. Inside the desktop app `execPath` is Electron's binary, which runs as plain
 * Node with `ELECTRON_RUN_AS_NODE`.
 */
export function cliSpawn(
  execPath: string,
  versions: NodeJS.ProcessVersions,
  cli: string,
): { command: string; args: string[]; env: Record<string, string> } {
  return {
    command: execPath,
    args: [cli],
    env: versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
  };
}

/** Launches bot commands one at a time (they share one browser profile) and streams their output. */
export class RunManager {
  private live: LiveRun | null = null;
  private readonly opts: RunManagerOptions;

  constructor(opts: RunManagerOptions) {
    this.opts = opts;
  }

  activeRun(): RunRecord | null {
    return this.live?.record ?? null;
  }

  /**
   * Start a run. With `interactive`, the bot's questions (login, submit?) come to the dashboard;
   * without it the bot never waits, which is what unattended schedules need.
   */
  start(
    task: TaskSpec,
    trigger: RunRecord["trigger"],
    scheduleId: number | null,
    interactive: boolean,
  ): RunRecord {
    if (this.live) throw new RunBusyError(this.live.record.id);
    const holder = readLock(this.opts.dataDir);
    if (holder) throw new RunBusyError(null, new RunLockedError(holder).message);
    const settings = this.opts.control.getSettings();
    const cli = cliSpawn(process.execPath, process.versions, CLI);
    const { command, args } = this.opts.spawnArgs?.(task, settings) ?? {
      command: cli.command,
      args: [...cli.args, ...taskArgs(task, settings)],
    };
    const record = this.opts.control.startRun(task, trigger, scheduleId);
    const child = spawn(command, args, {
      cwd: this.opts.cwd,
      env: {
        ...process.env,
        ...cli.env,
        JOBCRANE_IPC: interactive ? "1" : "0",
        FORCE_COLOR: "0",
        NO_COLOR: "1",
      },
      stdio: [interactive ? "pipe" : "ignore", "pipe", "pipe"],
    });
    let resolveDone!: (r: RunRecord) => void;
    const live: LiveRun = {
      record,
      child,
      log: `$ jobcrane ${args.slice(command === process.execPath ? 1 : 0).join(" ")}\n`,
      question: null,
      stopRequested: false,
      listeners: new Set(),
      done: new Promise((r) => (resolveDone = r)),
    };
    this.live = live;

    const emit = (e: RunEvent) => {
      for (const l of live.listeners) l(e);
    };
    const addLine = (text: string) => {
      if (text.startsWith(ASK_PREFIX)) {
        let question = text.slice(ASK_PREFIX.length);
        try {
          question = String((JSON.parse(question) as { question?: unknown }).question ?? question);
        } catch {
          // A malformed marker is still shown as the question text.
        }
        live.question = question;
        live.log += `? ${question}\n`;
        emit({ type: "ask", question });
        this.opts.onQuestion?.(live.record, question);
        return;
      }
      live.log += `${text}\n`;
      if (live.log.length > MAX_LOG_CHARS * 1.5) live.log = live.log.slice(-MAX_LOG_CHARS);
      emit({ type: "line", text });
    };
    const reader = () => {
      let buf = "";
      return {
        push(chunk: Buffer) {
          buf += chunk.toString("utf8");
          const parts = buf.split("\n");
          buf = parts.pop() ?? "";
          for (const p of parts) addLine(p.split("\r").pop() ?? "");
          if (buf.includes("\r")) {
            const frames = buf.split("\r");
            buf = frames.pop() ?? "";
            const latest = buf || frames.findLast((f) => f.trim()) || "";
            if (latest.trim()) emit({ type: "progress", text: latest });
          }
        },
        flush() {
          if (buf.trim()) addLine(buf.split("\r").pop() ?? "");
          buf = "";
        },
      };
    };
    const out = reader();
    const err = reader();
    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e) => addLine(`[could not start: ${e.message}]`));
    child.on("close", (code, signal) => {
      out.flush();
      err.flush();
      const status: RunStatus = live.stopRequested
        ? "stopped"
        : code === 0
          ? "succeeded"
          : "failed";
      if (signal && !live.stopRequested) live.log += `[ended by ${signal}]\n`;
      this.opts.control.finishRun(record.id, status, code, live.log);
      const final = this.opts.control.getRun(record.id)!;
      live.record = final;
      live.question = null;
      this.live = null;
      emit({ type: "status", run: final });
      resolveDone(final);
    });
    emit({ type: "status", run: record });
    return record;
  }

  /** Current state of a run: live output if it is active, otherwise the stored log. */
  snapshot(id: number): { run: RunRecord; log: string; question: string | null } | undefined {
    if (this.live?.record.id === id)
      return { run: this.live.record, log: this.live.log, question: this.live.question };
    const run = this.opts.control.getRun(id);
    return run ? { run, log: this.opts.control.getRunLog(id) ?? "", question: null } : undefined;
  }

  /** Listen to an active run; returns an unsubscribe function, or null if the run is not live. */
  subscribe(id: number, listener: (e: RunEvent) => void): (() => void) | null {
    const live = this.live;
    if (live?.record.id !== id) return null;
    live.listeners.add(listener);
    return () => live.listeners.delete(listener);
  }

  answer(id: number, answer: string): boolean {
    const live = this.live;
    if (live?.record.id !== id || live.question === null || !live.child.stdin) return false;
    live.child.stdin.write(`${answer.replace(/[\r\n]+/g, " ")}\n`);
    live.log += `> ${answer || "(Enter)"}\n`;
    live.question = null;
    for (const l of live.listeners) l({ type: "answered", answer });
    return true;
  }

  /** Asks the run to stop, and kills it if it has not stopped after `graceMs`. */
  stop(id: number, graceMs = 10_000): boolean {
    const live = this.live;
    if (live?.record.id !== id) return false;
    live.stopRequested = true;
    live.child.kill("SIGTERM");
    const hardKill = setTimeout(() => live.child.kill("SIGKILL"), graceMs);
    void live.done.then(() => clearTimeout(hardKill));
    return true;
  }

  /** Resolves when the given run (if live) finishes. */
  async wait(id: number): Promise<RunRecord | undefined> {
    return this.live?.record.id === id ? this.live.done : this.opts.control.getRun(id);
  }
}
