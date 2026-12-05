import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { StoredAuth } from "../dashboard/auth.ts";
import { LlmSettings } from "../llm/keySetting.ts";
import { Logins, SourceSettings, type LoginSite, type LoginStatus } from "../sources/settings.ts";
import { isSetupTask, RunSettings, TaskSpec } from "../runner/tasks.ts";

/** The dashboard's colours: the computer's setting, or always dark or light. */
export const Appearance = z.enum(["system", "dark", "light"]);
export type Appearance = z.infer<typeof Appearance>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  task TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger TEXT NOT NULL,
  schedule_id INTEGER,
  task TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  exit_code INTEGER,
  log TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS runs_started ON runs(started_at);
`;

/** Runs keep at most this much log text in the database; the newest output wins. */
export const MAX_LOG_CHARS = 200_000;

export const ScheduleInput = z.object({
  name: z.string().trim().min(1).max(80),
  cron: z.string().trim().min(1).max(120),
  timezone: z.string().trim().max(60).default(""),
  // Checked, not narrowed: stored schedules still read back as any TaskSpec.
  task: TaskSpec.superRefine((t, ctx) => {
    if (isSetupTask(t.command))
      ctx.addIssue({
        code: "custom",
        message: "setup tasks (signing in, downloading the browser) cannot be scheduled",
      });
  }),
  enabled: z.boolean().default(true),
});
export type ScheduleInput = z.infer<typeof ScheduleInput>;

export interface Schedule extends ScheduleInput {
  id: number;
  createdAt: string;
  updatedAt: string;
}

export const RunStatus = z.enum(["running", "succeeded", "failed", "stopped", "skipped"]);
export type RunStatus = z.infer<typeof RunStatus>;

export interface RunRecord {
  id: number;
  trigger: "manual" | "schedule";
  scheduleId: number | null;
  task: TaskSpec;
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
}

type Row = Record<string, string | number | null>;
const now = () => new Date().toISOString();

function rowToSchedule(r: Row): Schedule {
  return {
    id: Number(r.id),
    name: String(r.name),
    cron: String(r.cron),
    timezone: String(r.timezone),
    task: TaskSpec.parse(JSON.parse(String(r.task))),
    enabled: r.enabled === 1,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function rowToRun(r: Row): RunRecord {
  return {
    id: Number(r.id),
    trigger: r.trigger === "schedule" ? "schedule" : "manual",
    scheduleId: r.schedule_id === null ? null : Number(r.schedule_id),
    task: TaskSpec.parse(JSON.parse(String(r.task))),
    status: RunStatus.parse(r.status),
    startedAt: String(r.started_at),
    endedAt: r.ended_at === null ? null : String(r.ended_at),
    exitCode: r.exit_code === null ? null : Number(r.exit_code),
  };
}

/** Dashboard-owned state: run settings, schedules, and the history of launched runs. */
export class ControlStore {
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(path.join(dataDir, "jobcrane.sqlite"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  getSettings(): RunSettings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'run'").get() as
      | Row
      | undefined;
    const saved: unknown = row ? JSON.parse(String(row.value)) : {};
    const parsed = RunSettings.safeParse(saved);
    return parsed.success ? parsed.data : RunSettings.parse({});
  }

  /**
   * Merge the keys present in `patch` over the saved settings. Throws a ZodError for unknown keys
   * or invalid values. (Not `RunSettings.partial()`: that would fill defaults for absent keys.)
   */
  updateSettings(patch: Record<string, unknown>): RunSettings {
    const next = RunSettings.strict().parse({ ...this.getSettings(), ...patch });
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('run', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(JSON.stringify(next));
    return next;
  }

  /** The dashboard password hash and lock policy; null when no password is set. */
  getAuth(): StoredAuth | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'auth'").get() as
      | Row
      | undefined;
    if (!row) return null;
    try {
      const parsed = StoredAuth.safeParse(JSON.parse(String(row.value)));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  setAuth(value: StoredAuth | null): void {
    if (!value) {
      this.db.prepare("DELETE FROM settings WHERE key = 'auth'").run();
      return;
    }
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('auth', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(JSON.stringify(StoredAuth.parse(value)));
  }

  /** A JSON value from the settings table, or undefined when missing or unreadable. */
  private readJson(key: string): unknown {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
      | Row
      | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(String(row.value));
    } catch {
      return undefined;
    }
  }

  private writeJson(key: string, value: unknown): void {
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, JSON.stringify(value));
  }

  /** API keys and company lists for the job sources that need them. */
  getSourceSettings(): SourceSettings {
    const parsed = SourceSettings.safeParse(this.readJson("sources") ?? {});
    return parsed.success ? parsed.data : SourceSettings.parse({});
  }

  setSourceSettings(value: SourceSettings): void {
    this.writeJson("sources", SourceSettings.parse(value));
  }

  /** Keys for the LLM providers, from Settings → API keys. */
  getLlmSettings(): LlmSettings {
    const parsed = LlmSettings.safeParse(this.readJson("llm") ?? {});
    return parsed.success ? parsed.data : LlmSettings.parse({});
  }

  setLlmSettings(value: LlmSettings): void {
    this.writeJson("llm", LlmSettings.parse(value));
  }

  getAppearance(): Appearance {
    const parsed = Appearance.safeParse(this.readJson("appearance"));
    return parsed.success ? parsed.data : "system";
  }

  setAppearance(value: Appearance): void {
    this.writeJson("appearance", Appearance.parse(value));
  }

  /** The last sign-in check per site, written by `jobcrane login`. */
  getLogins(): Logins {
    const parsed = Logins.safeParse(this.readJson("logins") ?? {});
    return parsed.success ? parsed.data : {};
  }

  setLogin(site: LoginSite, status: LoginStatus): void {
    this.writeJson("logins", { ...this.getLogins(), [site]: status });
  }

  listSchedules(): Schedule[] {
    return (this.db.prepare("SELECT * FROM schedules ORDER BY id").all() as Row[]).map(
      rowToSchedule,
    );
  }

  getSchedule(id: number): Schedule | undefined {
    const row = this.db.prepare("SELECT * FROM schedules WHERE id = ?").get(id) as Row | undefined;
    return row ? rowToSchedule(row) : undefined;
  }

  createSchedule(input: ScheduleInput): Schedule {
    const t = now();
    const res = this.db
      .prepare(
        "INSERT INTO schedules (name, cron, timezone, task, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.name,
        input.cron,
        input.timezone,
        JSON.stringify(input.task),
        input.enabled ? 1 : 0,
        t,
        t,
      );
    return this.getSchedule(Number(res.lastInsertRowid))!;
  }

  updateSchedule(id: number, input: ScheduleInput): Schedule | undefined {
    const res = this.db
      .prepare(
        "UPDATE schedules SET name = ?, cron = ?, timezone = ?, task = ?, enabled = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        input.name,
        input.cron,
        input.timezone,
        JSON.stringify(input.task),
        input.enabled ? 1 : 0,
        now(),
        id,
      );
    return res.changes ? this.getSchedule(id) : undefined;
  }

  deleteSchedule(id: number): boolean {
    return this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes > 0;
  }

  startRun(
    task: TaskSpec,
    trigger: RunRecord["trigger"],
    scheduleId: number | null,
    status: RunStatus = "running",
  ): RunRecord {
    const t = now();
    const res = this.db
      .prepare(
        "INSERT INTO runs (trigger, schedule_id, task, status, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(trigger, scheduleId, JSON.stringify(task), status, t, status === "running" ? null : t);
    return this.getRun(Number(res.lastInsertRowid))!;
  }

  finishRun(id: number, status: RunStatus, exitCode: number | null, log: string): void {
    this.db
      .prepare("UPDATE runs SET status = ?, ended_at = ?, exit_code = ?, log = ? WHERE id = ?")
      .run(status, now(), exitCode, log.slice(-MAX_LOG_CHARS), id);
  }

  /** Runs left "running" by a dashboard that crashed or was killed. */
  failOrphanedRuns(): number {
    return Number(
      this.db
        .prepare(
          "UPDATE runs SET status = 'failed', ended_at = ?, log = log || ? WHERE status = 'running'",
        )
        .run(now(), "\n[dashboard stopped before this run finished]\n").changes,
    );
  }

  getRun(id: number): RunRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT id, trigger, schedule_id, task, status, started_at, ended_at, exit_code FROM runs WHERE id = ?",
      )
      .get(id) as Row | undefined;
    return row ? rowToRun(row) : undefined;
  }

  getRunLog(id: number): string | undefined {
    const row = this.db.prepare("SELECT log FROM runs WHERE id = ?").get(id) as Row | undefined;
    return row ? String(row.log) : undefined;
  }

  listRuns(limit = 50, offset = 0): RunRecord[] {
    return (
      this.db
        .prepare(
          "SELECT id, trigger, schedule_id, task, status, started_at, ended_at, exit_code FROM runs ORDER BY id DESC LIMIT ? OFFSET ?",
        )
        .all(limit, offset) as Row[]
    ).map(rowToRun);
  }

  countRuns(): number {
    return Number((this.db.prepare("SELECT COUNT(*) n FROM runs").get() as Row).n);
  }

  lastRunForSchedule(scheduleId: number): RunRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT id, trigger, schedule_id, task, status, started_at, ended_at, exit_code FROM runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(scheduleId) as Row | undefined;
    return row ? rowToRun(row) : undefined;
  }
}
