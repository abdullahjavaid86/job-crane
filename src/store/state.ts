import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { z } from "zod";
import {
  ApplicationRecord,
  ApplicationStatus,
  Job,
  MatchResult,
  type EmploymentType,
  type SalaryPeriod,
  type WorkMode,
} from "../types.ts";

/** A position in the open-applications list: the (at, jobId) of an item, newest first. */
export const Cursor = z.object({ at: z.string(), jobId: z.string() }).strict();
export type Cursor = z.infer<typeof Cursor>;

/** Opaque to the page: base64url JSON. */
export const encodeCursor = (c: Cursor): string =>
  Buffer.from(JSON.stringify(c)).toString("base64url");

export function decodeCursor(text: string): Cursor | null {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    // Not base64url JSON at all.
    return null;
  }
}

export interface ApplicationsPage {
  items: ApplicationRecord[];
  total: number;
  next: Cursor | null;
  prev: Cursor | null;
}

const edge = (a: ApplicationRecord | undefined): Cursor | null =>
  a ? { at: a.at, jobId: a.jobId } : null;

/** Waiting on the user: everything but applied and skipped. */
const OPEN = "status NOT IN ('applied', 'skipped')";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  url TEXT NOT NULL,
  apply_url TEXT,
  location TEXT NOT NULL,
  work_mode TEXT NOT NULL,
  employment_type TEXT NOT NULL,
  salary_text TEXT NOT NULL,
  salary_min REAL,
  salary_max REAL,
  salary_currency TEXT,
  salary_period TEXT,
  applicants INTEGER,
  posted_at TEXT,
  description TEXT NOT NULL,
  tags TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_source ON jobs(source);
CREATE TABLE IF NOT EXISTS matches (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  score REAL NOT NULL,
  eligible INTEGER NOT NULL,
  eligibility_reason TEXT NOT NULL,
  rate_check TEXT NOT NULL,
  estimated_hourly_usd REAL,
  employment_type_ok INTEGER NOT NULL,
  work_mode_ok INTEGER NOT NULL,
  strengths TEXT NOT NULL,
  gaps TEXT NOT NULL,
  recommendation TEXT NOT NULL,
  matched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS applications (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  status TEXT NOT NULL,
  at TEXT NOT NULL,
  method TEXT NOT NULL,
  notes TEXT NOT NULL,
  screenshot TEXT,
  cover_letter_path TEXT
);
CREATE INDEX IF NOT EXISTS applications_at ON applications(at, job_id);
CREATE TABLE IF NOT EXISTS rejected (
  job_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_job ON notes(job_id);
`;

type Row = Record<string, string | number | null>;

const now = () => new Date().toISOString();

function rowToJob(r: Row): Job {
  return Job.parse({
    id: r.id,
    source: r.source,
    title: r.title,
    company: r.company,
    url: r.url,
    ...(r.apply_url ? { applyUrl: r.apply_url } : {}),
    location: r.location,
    workMode: r.work_mode as WorkMode,
    employmentType: r.employment_type as EmploymentType,
    salaryText: r.salary_text,
    salaryMin: r.salary_min,
    salaryMax: r.salary_max,
    salaryCurrency: r.salary_currency,
    salaryPeriod: r.salary_period as SalaryPeriod | null,
    applicants: r.applicants,
    postedAt: r.posted_at,
    description: r.description,
    tags: JSON.parse(String(r.tags)) as string[],
  });
}

function rowToMatch(r: Row): MatchResult {
  return MatchResult.parse({
    jobId: r.job_id,
    score: r.score,
    eligible: r.eligible === 1,
    eligibilityReason: r.eligibility_reason,
    rateCheck: r.rate_check,
    estimatedHourlyUsd: r.estimated_hourly_usd,
    employmentTypeOk: r.employment_type_ok === 1,
    workModeOk: r.work_mode_ok === 1,
    strengths: JSON.parse(String(r.strengths)) as string[],
    gaps: JSON.parse(String(r.gaps)) as string[],
    recommendation: r.recommendation,
  });
}

function rowToApplication(r: Row): ApplicationRecord {
  return ApplicationRecord.parse({
    jobId: r.job_id,
    status: r.status,
    at: r.at,
    method: r.method,
    notes: r.notes,
    screenshot: r.screenshot,
    coverLetterPath: r.cover_letter_path,
  });
}

/** All bot state in one SQLite file: jobs seen, prefilter rejections, match verdicts, applications. */
export class StateStore {
  readonly file: string;
  private readonly db: DatabaseSync;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, "jobcrane.sqlite");
    this.db = new DatabaseSync(this.file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  getProfileHash(): string | null {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = 'profileHash'").get() as
      | Row
      | undefined;
    return r ? String(r.value) : null;
  }

  setProfileHash(hash: string): void {
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('profileHash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(hash);
  }

  upsertJobs(jobs: Job[]): { added: number } {
    const stmt = this.db.prepare(`
      INSERT INTO jobs (id, source, title, company, url, apply_url, location, work_mode, employment_type,
        salary_text, salary_min, salary_max, salary_currency, salary_period, applicants, posted_at,
        description, tags, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, company = excluded.company, url = excluded.url, apply_url = excluded.apply_url,
        location = excluded.location, work_mode = excluded.work_mode, employment_type = excluded.employment_type,
        salary_text = excluded.salary_text, salary_min = excluded.salary_min, salary_max = excluded.salary_max,
        salary_currency = excluded.salary_currency, salary_period = excluded.salary_period,
        applicants = excluded.applicants, posted_at = excluded.posted_at, description = excluded.description,
        tags = excluded.tags, last_seen = excluded.last_seen`);
    const exists = this.db.prepare("SELECT 1 FROM jobs WHERE id = ?");
    let added = 0;
    const ts = now();
    this.db.exec("BEGIN");
    try {
      for (const j of jobs) {
        if (!exists.get(j.id)) added++;
        stmt.run(
          j.id,
          j.source,
          j.title,
          j.company,
          j.url,
          j.applyUrl ?? null,
          j.location,
          j.workMode,
          j.employmentType,
          j.salaryText,
          j.salaryMin,
          j.salaryMax,
          j.salaryCurrency,
          j.salaryPeriod,
          j.applicants,
          j.postedAt,
          j.description,
          JSON.stringify(j.tags),
          ts,
          ts,
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return { added };
  }

  getJob(id: string): Job | undefined {
    const r = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Row | undefined;
    return r ? rowToJob(r) : undefined;
  }

  countJobs(): number {
    return Number((this.db.prepare("SELECT COUNT(*) n FROM jobs").get() as Row).n);
  }

  jobsBySource(): Array<{ source: string; n: number }> {
    return (
      this.db
        .prepare("SELECT source, COUNT(*) n FROM jobs GROUP BY source ORDER BY n DESC")
        .all() as Row[]
    ).map((r) => ({ source: String(r.source), n: Number(r.n) }));
  }

  /** Jobs with no verdict, not prefiltered out, and not already applied to. */
  unscoredJobs(): Job[] {
    const rows = this.db
      .prepare(`SELECT j.* FROM jobs j
        LEFT JOIN matches m ON m.job_id = j.id
        LEFT JOIN rejected r ON r.job_id = j.id
        LEFT JOIN applications a ON a.job_id = j.id AND a.status NOT IN ('failed', 'login_required')
        WHERE m.job_id IS NULL AND r.job_id IS NULL AND a.job_id IS NULL`)
      .all() as Row[];
    return rows.map(rowToJob);
  }

  hasBeenApplied(jobId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM applications WHERE job_id = ? AND status NOT IN ('failed', 'login_required')",
        )
        .get(jobId),
    );
  }

  isRejected(jobId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM rejected WHERE job_id = ?").get(jobId));
  }

  reject(jobId: string, reason: string): void {
    this.db
      .prepare(
        "INSERT INTO rejected (job_id, reason, at) VALUES (?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET reason = excluded.reason",
      )
      .run(jobId, reason, now());
  }

  countRejected(): number {
    return Number((this.db.prepare("SELECT COUNT(*) n FROM rejected").get() as Row).n);
  }

  /** Rejection reasons with digits collapsed, most common first. */
  rejectionReasons(limit = 15): Array<{ reason: string; n: number }> {
    const counts = new Map<string, number>();
    for (const r of this.db.prepare("SELECT reason FROM rejected").all() as Row[]) {
      const key = String(r.reason).replace(/\d+/g, "N");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([reason, n]) => ({ reason, n }))
      .toSorted((a, b) => b.n - a.n)
      .slice(0, limit);
  }

  setMatch(m: MatchResult): void {
    this.db
      .prepare(`INSERT INTO matches (job_id, score, eligible, eligibility_reason, rate_check, estimated_hourly_usd,
          employment_type_ok, work_mode_ok, strengths, gaps, recommendation, matched_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET score = excluded.score, eligible = excluded.eligible,
          eligibility_reason = excluded.eligibility_reason, rate_check = excluded.rate_check,
          estimated_hourly_usd = excluded.estimated_hourly_usd, employment_type_ok = excluded.employment_type_ok,
          work_mode_ok = excluded.work_mode_ok, strengths = excluded.strengths, gaps = excluded.gaps,
          recommendation = excluded.recommendation, matched_at = excluded.matched_at`)
      .run(
        m.jobId,
        m.score,
        m.eligible ? 1 : 0,
        m.eligibilityReason,
        m.rateCheck,
        m.estimatedHourlyUsd,
        m.employmentTypeOk ? 1 : 0,
        m.workModeOk ? 1 : 0,
        JSON.stringify(m.strengths),
        JSON.stringify(m.gaps),
        m.recommendation,
        now(),
      );
  }

  getMatch(jobId: string): MatchResult | undefined {
    const r = this.db.prepare("SELECT * FROM matches WHERE job_id = ?").get(jobId) as
      | Row
      | undefined;
    return r ? rowToMatch(r) : undefined;
  }

  countMatches(): number {
    return Number((this.db.prepare("SELECT COUNT(*) n FROM matches").get() as Row).n);
  }

  topMatches(limit = 25): MatchResult[] {
    return (
      this.db.prepare("SELECT * FROM matches ORDER BY score DESC LIMIT ?").all(limit) as Row[]
    ).map(rowToMatch);
  }

  recordApplication(rec: ApplicationRecord): void {
    this.db
      .prepare(`INSERT INTO applications (job_id, status, at, method, notes, screenshot, cover_letter_path)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET status = excluded.status, at = excluded.at, method = excluded.method,
          notes = excluded.notes, screenshot = excluded.screenshot, cover_letter_path = excluded.cover_letter_path`)
      .run(
        rec.jobId,
        rec.status,
        rec.at,
        rec.method,
        rec.notes,
        rec.screenshot,
        rec.coverLetterPath,
      );
  }

  /**
   * One page of open applications, newest first (`at DESC, job_id DESC`). Keyset paging: `after`
   * continues past an item, `before` goes back from one, so pages stay right while items are added
   * or resolved.
   */
  openApplicationsPage(q: { limit: number; after?: Cursor; before?: Cursor }): ApplicationsPage {
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) n FROM applications WHERE ${OPEN}`).get() as Row).n,
    );
    const back = q.before !== undefined;
    const from = q.after ?? q.before;
    // One extra row tells whether there is another page in the direction of travel.
    const rows = (
      from
        ? this.db
            .prepare(
              `SELECT * FROM applications WHERE ${OPEN} AND (at, job_id) ${back ? ">" : "<"} (?, ?)
               ORDER BY at ${back ? "ASC" : "DESC"}, job_id ${back ? "ASC" : "DESC"} LIMIT ?`,
            )
            .all(from.at, from.jobId, q.limit + 1)
        : this.db
            .prepare(
              `SELECT * FROM applications WHERE ${OPEN} ORDER BY at DESC, job_id DESC LIMIT ?`,
            )
            .all(q.limit + 1)
    ) as Row[];
    const more = rows.length > q.limit;
    const page = rows.slice(0, q.limit).map(rowToApplication);
    if (back) page.reverse();
    return {
      items: page,
      total,
      // Going forward, there is a page before (we came from one) and maybe one after; going back,
      // the reverse.
      next: (back ? page.length > 0 : more) ? edge(page.at(-1)) : null,
      prev: (back ? more : from !== undefined && page.length > 0) ? edge(page[0]) : null,
    };
  }

  listApplications(): ApplicationRecord[] {
    return (this.db.prepare("SELECT * FROM applications ORDER BY at DESC").all() as Row[]).map(
      rowToApplication,
    );
  }

  countApplications(status?: ApplicationStatus): number {
    const r = status
      ? this.db.prepare("SELECT COUNT(*) n FROM applications WHERE status = ?").get(status)
      : this.db.prepare("SELECT COUNT(*) n FROM applications").get();
    return Number((r as Row).n);
  }

  /**
   * Jobs that qualify for an application, best first, not yet applied to.
   * Same rule as decideRecommendation() in the matcher, evaluated against the current threshold.
   */
  pendingApplications(minScore: number): Job[] {
    const rows = this.db
      .prepare(`SELECT j.* FROM matches m JOIN jobs j ON j.id = m.job_id
        LEFT JOIN applications a ON a.job_id = j.id AND a.status NOT IN ('failed', 'login_required')
        WHERE ${QUALIFIES} AND a.job_id IS NULL
        ORDER BY m.score DESC`)
      .all(minScore) as Row[];
    return rows.map(rowToJob);
  }

  /**
   * One page of scored jobs with their verdict, current qualification, and application status,
   * filtered, searched, and sorted in SQL. `minScore` is the apply threshold, not a filter.
   */
  queryMatches(minScore: number, query: MatchQuery): { items: MatchListing[]; total: number } {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    const add = (sql: string, ...values: SQLInputValue[]) => {
      where.push(sql);
      args.push(...values);
    };
    if (query.view === "queued")
      add(
        `(${QUALIFIES}) AND (a.status IS NULL OR a.status IN ('failed', 'login_required'))`,
        minScore,
      );
    else if (query.view === "eligible") add("m.eligible = 1");
    else if (query.view === "applications") add("a.status IS NOT NULL");
    for (const word of query.q.trim().split(/\s+/).filter(Boolean))
      add(
        "(j.title || ' ' || j.company || ' ' || j.location || ' ' || j.source) LIKE ? ESCAPE '\\'",
        `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
      );
    if (query.source) add("j.source = ?", query.source);
    if (query.status === "none") add("a.status IS NULL");
    else if (query.status) add("a.status = ?", query.status);
    if (query.minScore !== undefined) add("m.score >= ?", query.minScore);

    const from = `FROM matches m JOIN jobs j ON j.id = m.job_id
        LEFT JOIN applications a ON a.job_id = j.id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
    const total = Number((this.db.prepare(`SELECT COUNT(*) n ${from}`).get(...args) as Row).n);
    const col = MATCH_SORT_SQL[query.sort];
    const dir = query.dir === "asc" ? "ASC" : "DESC";
    const rows = this.db
      .prepare(`SELECT j.id, j.title, j.company, j.source, j.url, j.apply_url, j.location, j.applicants,
          m.score, m.eligible, m.eligibility_reason, m.rate_check, m.estimated_hourly_usd,
          m.employment_type_ok, m.work_mode_ok, m.strengths, m.gaps, m.matched_at,
          (${QUALIFIES}) AS qualifies, a.status AS app_status, a.notes AS app_notes,
          (SELECT COUNT(*) FROM notes n WHERE n.job_id = j.id) AS note_count
        ${from}
        ORDER BY (${col}) IS NULL, ${col} ${dir}, m.score DESC, j.id
        LIMIT ? OFFSET ?`)
      .all(minScore, ...args, query.limit, query.offset) as Row[];
    const items = rows.map((r) => ({
      jobId: String(r.id),
      title: String(r.title),
      company: String(r.company),
      source: String(r.source),
      url: String(r.url),
      applyUrl: r.apply_url ? String(r.apply_url) : null,
      location: String(r.location),
      applicants: r.applicants === null ? null : Number(r.applicants),
      score: Number(r.score),
      eligible: r.eligible === 1,
      eligibilityReason: String(r.eligibility_reason),
      rateCheck: String(r.rate_check) as MatchResult["rateCheck"],
      estimatedHourlyUsd: r.estimated_hourly_usd === null ? null : Number(r.estimated_hourly_usd),
      employmentTypeOk: r.employment_type_ok === 1,
      workModeOk: r.work_mode_ok === 1,
      strengths: JSON.parse(String(r.strengths)) as string[],
      gaps: JSON.parse(String(r.gaps)) as string[],
      matchedAt: String(r.matched_at),
      qualifies: r.qualifies === 1,
      applicationStatus: r.app_status === null ? null : (String(r.app_status) as ApplicationStatus),
      applicationNotes: r.app_notes === null ? "" : String(r.app_notes),
      noteCount: Number(r.note_count),
    }));
    return { items, total };
  }

  /** Boards that have at least one scored job, for the dashboard's board filter. */
  matchSources(): string[] {
    return (
      this.db
        .prepare(
          "SELECT DISTINCT j.source FROM matches m JOIN jobs j ON j.id = m.job_id ORDER BY 1",
        )
        .all() as Row[]
    ).map((r) => String(r.source));
  }

  listNotes(jobId: string): Note[] {
    return (
      this.db
        .prepare("SELECT * FROM notes WHERE job_id = ? ORDER BY created_at DESC, id DESC")
        .all(jobId) as Row[]
    ).map(rowToNote);
  }

  /** Returns undefined when the job is unknown. */
  addNote(jobId: string, body: string): Note | undefined {
    if (!this.getJob(jobId)) return undefined;
    const ts = now();
    const r = this.db
      .prepare(
        "INSERT INTO notes (job_id, body, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING *",
      )
      .get(jobId, body, ts, ts) as Row;
    return rowToNote(r);
  }

  updateNote(id: number, body: string): Note | undefined {
    const r = this.db
      .prepare("UPDATE notes SET body = ?, updated_at = ? WHERE id = ? RETURNING *")
      .get(body, now(), id) as Row | undefined;
    return r ? rowToNote(r) : undefined;
  }

  deleteNote(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM notes WHERE id = ?").run(id).changes) > 0;
  }

  /** Human override from the dashboard: change an application's status and append a note. */
  updateApplicationStatus(jobId: string, status: ApplicationStatus, note: string): boolean {
    const existing = this.db
      .prepare("SELECT notes FROM applications WHERE job_id = ?")
      .get(jobId) as Row | undefined;
    const stamp = `[${now().slice(0, 16)} manual → ${status}]${note ? ` ${note}` : ""}`;
    if (existing) {
      this.db
        .prepare("UPDATE applications SET status = ?, at = ?, notes = ? WHERE job_id = ?")
        .run(status, now(), `${String(existing.notes)}\n${stamp}`.trim(), jobId);
      return true;
    }
    if (!this.getJob(jobId)) return false;
    this.recordApplication({
      jobId,
      status,
      at: now(),
      method: "manual",
      notes: stamp,
      screenshot: null,
      coverLetterPath: null,
    });
    return true;
  }
}

export interface Note {
  id: number;
  jobId: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

const rowToNote = (r: Row): Note => ({
  id: Number(r.id),
  jobId: String(r.job_id),
  body: String(r.body),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

/** Sortable columns; the key is what clients send, the value is trusted SQL. */
const MATCH_SORT_SQL = {
  score: "m.score",
  title: "j.title COLLATE NOCASE",
  company: "j.company COLLATE NOCASE",
  board: "j.source",
  applicants: "j.applicants",
  pay: "m.estimated_hourly_usd",
  scored: "m.matched_at",
  status: "a.status",
} as const;

export const MatchQuery = z.object({
  view: z.enum(["queued", "eligible", "applications", "all"]).default("all"),
  q: z.string().max(200).default(""),
  source: z.string().max(40).default(""),
  status: z.enum(["", "none", ...ApplicationStatus.options]).default(""),
  minScore: z.coerce.number().min(0).max(100).optional(),
  sort: z.enum(Object.keys(MATCH_SORT_SQL) as [keyof typeof MATCH_SORT_SQL]).default("score"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
export type MatchQuery = z.infer<typeof MatchQuery>;

/** SQL form of the apply rule; bind the score threshold as the single parameter. */
const QUALIFIES =
  "m.eligible = 1 AND m.rate_check != 'fail' AND m.employment_type_ok = 1 AND m.work_mode_ok = 1 AND m.score >= ?";

export interface MatchListing {
  jobId: string;
  title: string;
  company: string;
  source: string;
  url: string;
  applyUrl: string | null;
  location: string;
  applicants: number | null;
  score: number;
  eligible: boolean;
  eligibilityReason: string;
  rateCheck: MatchResult["rateCheck"];
  estimatedHourlyUsd: number | null;
  employmentTypeOk: boolean;
  workModeOk: boolean;
  strengths: string[];
  gaps: string[];
  matchedAt: string;
  qualifies: boolean;
  applicationStatus: ApplicationStatus | null;
  /** What the bot logged while applying, plus manual status changes. */
  applicationNotes: string;
  noteCount: number;
}
