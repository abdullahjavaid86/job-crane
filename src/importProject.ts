import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { parseDotenv } from "./config.ts";
import { findCv } from "./profile/extract.ts";
import { ControlStore } from "./store/control.ts";

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportError";
  }
}

/** Never copied: they belong to processes running for the old folder, or are just old logs. */
const SKIP = new Set(["run.lock", "dashboard.json", "logs"]);
const isSkipped = (rel: string) => {
  const name = path.basename(rel);
  return (
    SKIP.has(rel) ||
    // Chromium's "profile in use" markers.
    name.startsWith("Singleton") ||
    // Databases are copied through SQLite instead, below.
    /\.sqlite(-wal|-shm|-journal)?$/.test(name)
  );
};

const count = (db: DatabaseSync, table: string) => {
  try {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  } catch {
    // No such table yet.
    return 0;
  }
};

/**
 * Importing is allowed while the app's data has no jobs and no runs: nothing of the user's would
 * be replaced. The app creates its database on first start, so "no file" alone is not the test.
 */
export function canImport(dataDir: string): boolean {
  const file = path.join(dataDir, "jobcrane.sqlite");
  if (!fs.existsSync(file)) return true;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return count(db, "jobs") === 0 && count(db, "runs") === 0;
  } finally {
    db.close();
  }
}

export interface ImportResult {
  copied: string[];
  apiKey: boolean;
  notes: string[];
}

/**
 * Copies a CLI project folder (data/, the CV, instructions.txt, settings from .env) into the
 * desktop app's home. The data is assembled in a temporary folder and moved into place only when
 * everything copied, so a failure leaves the app as it was and the import can be tried again.
 */
export function importProject(
  from: string,
  home: string,
  dataDir = path.join(home, "data"),
): ImportResult {
  const fromData = path.join(from, "data");
  if (!canImport(dataDir)) throw new ImportError("This app already has data; nothing was copied.");
  if (!fs.existsSync(path.join(fromData, "jobcrane.sqlite")))
    throw new ImportError("No Jobcrane data in that folder.");

  const staging = `${dataDir}.importing-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    fs.cpSync(fromData, staging, {
      recursive: true,
      filter: (src) => !isSkipped(path.relative(fromData, src)),
    });
    // VACUUM INTO writes a consistent snapshot, including writes still in the WAL file of a
    // dashboard that is running for the old folder.
    for (const name of fs.readdirSync(fromData).filter((f) => f.endsWith(".sqlite"))) {
      const db = new DatabaseSync(path.join(fromData, name), { readOnly: true });
      try {
        db.prepare("VACUUM INTO ?").run(path.join(staging, name));
      } finally {
        db.close();
      }
    }
  } catch (err) {
    // Our own half-built copy; the app's data was never touched.
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  // The app's empty database (no jobs, no runs) is kept beside it, not deleted.
  if (fs.existsSync(dataDir)) fs.renameSync(dataDir, `${dataDir}.before-import-${Date.now()}`);
  fs.renameSync(staging, dataDir);

  const copied = ["data"];
  fs.mkdirSync(home, { recursive: true });
  const cv = findCv(from);
  if (cv && findCv(home) === null) {
    fs.copyFileSync(cv, path.join(home, path.basename(cv)));
    copied.push(path.basename(cv));
  }
  const instructions = path.join(from, "instructions.txt");
  if (fs.existsSync(instructions) && !fs.existsSync(path.join(home, "instructions.txt"))) {
    fs.copyFileSync(instructions, path.join(home, "instructions.txt"));
    copied.push("instructions.txt");
  }

  const dotenv = path.join(from, ".env");
  const env = fs.existsSync(dotenv) ? parseDotenv(fs.readFileSync(dotenv, "utf8")) : {};
  const control = new ControlStore(dataDir);
  try {
    if (env.ANTHROPIC_API_KEY && !control.getLlmSettings().anthropicApiKey)
      control.setLlmSettings({ anthropicApiKey: env.ANTHROPIC_API_KEY });
    const patch: Record<string, string> = {};
    if (env.JOBCRANE_PROVIDER === "anthropic" || env.JOBCRANE_PROVIDER === "ollama")
      patch.provider = env.JOBCRANE_PROVIDER;
    if (env.JOBCRANE_MODEL) patch.model = env.JOBCRANE_MODEL;
    if (Object.keys(patch).length) control.updateSettings(patch);
  } finally {
    control.close();
  }
  const notes: string[] = [];
  if (env.OLLAMA_HOST && env.OLLAMA_HOST !== "http://localhost:11434")
    notes.push(
      `OLLAMA_HOST (${env.OLLAMA_HOST}) was not imported: the app uses http://localhost:11434 unless OLLAMA_HOST is set for it.`,
    );
  return { copied, apiKey: Boolean(env.ANTHROPIC_API_KEY), notes };
}
