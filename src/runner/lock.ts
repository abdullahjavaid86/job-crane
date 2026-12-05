import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import process from "node:process";

/** Who holds the run lock: one bot command at a time, across the dashboard and terminals. */
export interface LockInfo {
  pid: number;
  command: string;
  startedAt: string;
}

export class RunLockedError extends Error {
  readonly holder: LockInfo;
  constructor(holder: LockInfo) {
    super(
      `Another bot run is going ("${holder.command}", process ${holder.pid}, started ${holder.startedAt}). Wait for it to finish or stop it first.`,
    );
    this.holder = holder;
  }
}

export const lockPath = (dataDir: string) => path.join(dataDir, "run.lock");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The current holder, or null when nobody holds it (a lock left by a dead process does not count). */
export function readLock(dataDir: string): LockInfo | null {
  try {
    const info = JSON.parse(fs.readFileSync(lockPath(dataDir), "utf8")) as LockInfo;
    return Number.isInteger(info.pid) && alive(info.pid) ? info : null;
  } catch {
    return null;
  }
}

/**
 * Take the lock for this process or throw RunLockedError. Released by the returned function and,
 * as a backstop, when the process exits; a crashed holder's lock is reclaimed on the next try.
 */
export function acquireLock(dataDir: string, command: string): () => void {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = lockPath(dataDir);
  const mine: LockInfo = { pid: process.pid, command, startedAt: new Date().toISOString() };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(mine), { flag: "wx" });
      const release = () => {
        process.off("exit", release);
        try {
          const held = JSON.parse(fs.readFileSync(file, "utf8")) as LockInfo;
          if (held.pid === process.pid) fs.unlinkSync(file);
        } catch {
          // Already gone.
        }
      };
      process.on("exit", release);
      return release;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const holder = readLock(dataDir);
      if (holder) throw new RunLockedError(holder);
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error(`Could not take the run lock at ${file}`);
}

/**
 * A run is going: a terminal run holds the lock, or the dashboard has one in progress. Read
 * straight from the files, so the desktop app can ask without a dashboard session.
 */
export function runActive(dataDir: string): boolean {
  if (readLock(dataDir)) return true;
  const file = path.join(dataDir, "jobcrane.sqlite");
  if (!fs.existsSync(file)) return false;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("SELECT 1 FROM runs WHERE status = 'running' LIMIT 1").get() !== undefined;
  } catch {
    // No runs table yet: nothing has ever run.
    return false;
  } finally {
    db.close();
  }
}
