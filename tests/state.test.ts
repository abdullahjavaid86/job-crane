import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, MatchQuery, StateStore } from "../src/store/state.ts";
import type { MatchResult } from "../src/types.ts";
import { job } from "./helpers.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-"));
  dirs.push(d);
  return d;
};
// Windows can't delete a database that is still open: close every store before its folder goes.
const stores: StateStore[] = [];
const open = (dir: string) => {
  const s = new StateStore(dir);
  stores.push(s);
  return s;
};
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const verdict = (
  jobId: string,
  score: number,
  recommendation: "apply" | "skip" = "apply",
): MatchResult => ({
  jobId,
  score,
  eligible: true,
  eligibilityReason: "",
  rateCheck: "pass",
  estimatedHourlyUsd: 40,
  employmentTypeOk: true,
  workModeOk: true,
  strengths: ["a"],
  gaps: [],
  recommendation,
});

describe("StateStore (SQLite)", () => {
  it("creates the database, persists across instances, and round-trips jobs exactly", () => {
    const dir = tmp();
    const s = open(dir);
    const j = job({
      id: "t:1",
      applyUrl: "https://apply",
      tags: ["x", "y"],
      salaryMin: 10,
      salaryPeriod: "hour",
    });
    expect(s.upsertJobs([j, j])).toEqual({ added: 1 });
    expect(s.upsertJobs([{ ...j, title: "Renamed" }])).toEqual({ added: 0 });
    s.setMatch(verdict("t:1", 90));
    s.reject("t:2", "why");
    s.setProfileHash("abc");
    s.close();
    expect(fs.existsSync(path.join(dir, "jobcrane.sqlite"))).toBe(true);
    const again = open(dir);
    expect(again.getJob("t:1")).toEqual({ ...j, title: "Renamed" });
    expect(again.getMatch("t:1")).toEqual(verdict("t:1", 90));
    expect(again.pendingApplications(70).map((x) => x.id)).toEqual(["t:1"]);
    expect(again.isRejected("t:2")).toBe(true);
    expect(again.getProfileHash()).toBe("abc");
    expect(again.countJobs()).toBe(1);
  });
  it("excludes applied jobs from pending but retries failed and login_required ones", () => {
    const s = open(tmp());
    s.upsertJobs([job({ id: "t:1" }), job({ id: "t:2" }), job({ id: "t:3" }), job({ id: "t:4" })]);
    for (const id of ["t:1", "t:2", "t:3", "t:4"]) s.setMatch(verdict(id, 80));
    s.recordApplication({
      jobId: "t:3",
      status: "login_required",
      at: "2026-01-01T00:00:00Z",
      method: "test",
      notes: "",
      screenshot: null,
      coverLetterPath: null,
    });
    s.recordApplication({
      jobId: "t:4",
      status: "needs_manual",
      at: "2026-01-01T00:00:00Z",
      method: "test",
      notes: "",
      screenshot: null,
      coverLetterPath: null,
    });
    s.recordApplication({
      jobId: "t:1",
      status: "applied",
      at: "2026-01-01T00:00:00Z",
      method: "test",
      notes: "",
      screenshot: null,
      coverLetterPath: null,
    });
    s.recordApplication({
      jobId: "t:2",
      status: "failed",
      at: "2026-01-01T00:00:00Z",
      method: "test",
      notes: "",
      screenshot: null,
      coverLetterPath: null,
    });
    expect(s.hasBeenApplied("t:1")).toBe(true);
    expect(s.hasBeenApplied("t:2")).toBe(false);
    expect(s.hasBeenApplied("t:3")).toBe(false);
    expect(s.hasBeenApplied("t:4")).toBe(true);
    expect(
      s
        .pendingApplications(70)
        .map((x) => x.id)
        .toSorted(),
    ).toEqual(["t:2", "t:3"]);
    expect(s.countApplications()).toBe(4);
    expect(s.countApplications("applied")).toBe(1);
    expect(
      s
        .listApplications()
        .map((a) => a.jobId)
        .toSorted(),
    ).toEqual(["t:1", "t:2", "t:3", "t:4"]);
  });
  it("orders pending by score and respects the threshold", () => {
    const s = open(tmp());
    s.upsertJobs([job({ id: "a" }), job({ id: "b" }), job({ id: "c" })]);
    s.setMatch(verdict("a", 75));
    s.setMatch(verdict("b", 95));
    s.setMatch({ ...verdict("c", 99, "skip"), eligible: false });
    expect(s.pendingApplications(80).map((x) => x.id)).toEqual(["b"]);
    expect(s.pendingApplications(70).map((x) => x.id)).toEqual(["b", "a"]);
    expect(s.topMatches(2).map((m) => m.jobId)).toEqual(["c", "b"]);
  });
  it("re-qualifies stored verdicts when the threshold is lowered (rule lives in the query)", () => {
    const s = open(tmp());
    s.upsertJobs([job({ id: "a" }), job({ id: "b" })]);
    s.setMatch(verdict("a", 65, "skip"));
    s.setMatch({ ...verdict("b", 65, "skip"), rateCheck: "fail" });
    expect(s.pendingApplications(70)).toEqual([]);
    expect(s.pendingApplications(60).map((x) => x.id)).toEqual(["a"]);
    const listing = s.queryMatches(60, MatchQuery.parse({})).items;
    expect(listing.map((m) => [m.jobId, m.qualifies, m.applicationStatus])).toEqual([
      ["a", true, null],
      ["b", false, null],
    ]);
  });
  it("updateApplicationStatus edits an existing record or creates a manual one", () => {
    const s = open(tmp());
    s.upsertJobs([job({ id: "a" }), job({ id: "b" })]);
    s.recordApplication({
      jobId: "a",
      status: "needs_manual",
      at: "2026-01-01T00:00:00Z",
      method: "greenhouse",
      notes: "stopped before submit",
      screenshot: null,
      coverLetterPath: null,
    });
    expect(s.updateApplicationStatus("a", "applied", "submitted by hand")).toBe(true);
    const a = s.listApplications().find((x) => x.jobId === "a")!;
    expect(a).toMatchObject({ status: "applied", method: "greenhouse" });
    expect(a.notes).toMatch(
      /^stopped before submit\n\[.{16} manual → applied\] submitted by hand$/,
    );
    expect(s.updateApplicationStatus("b", "skipped", "")).toBe(true);
    expect(s.listApplications().find((x) => x.jobId === "b")).toMatchObject({
      status: "skipped",
      method: "manual",
    });
    expect(s.updateApplicationStatus("nope", "applied", "")).toBe(false);
  });
  it("unscoredJobs leaves out matched, rejected, and applied jobs", () => {
    const s = open(tmp());
    s.upsertJobs(["a", "b", "c", "d", "e"].map((id) => job({ id })));
    s.setMatch(verdict("a", 50, "skip"));
    s.reject("b", "onsite");
    s.recordApplication({
      jobId: "c",
      status: "needs_manual",
      at: "2026-01-01T00:00:00Z",
      method: "t",
      notes: "",
      screenshot: null,
      coverLetterPath: null,
    });
    s.recordApplication({
      jobId: "d",
      status: "failed",
      at: "2026-01-01T00:00:00Z",
      method: "t",
      notes: "",
      screenshot: null,
      coverLetterPath: null,
    });
    expect(
      s
        .unscoredJobs()
        .map((j) => j.id)
        .toSorted(),
    ).toEqual(["d", "e"]);
    expect(s.rejectionReasons()).toEqual([{ reason: "onsite", n: 1 }]);
    expect(s.jobsBySource()).toEqual([{ source: "test", n: 5 }]);
  });
  it("rejects a corrupt row loudly instead of returning garbage", () => {
    const s = open(tmp());
    s.upsertJobs([job({ id: "t:1" })]);
    // simulate external corruption of an enum column
    (s as unknown as { db: { exec(sql: string): void } }).db.exec(
      "UPDATE jobs SET work_mode = 'spaceship'",
    );
    expect(() => s.getJob("t:1")).toThrow();
  });
});

const q = (over: Record<string, unknown> = {}) => MatchQuery.parse(over);
const ids = (r: { items: Array<{ jobId: string }> }) => r.items.map((m) => m.jobId);
const seed = () => {
  const s = open(tmp());
  s.upsertJobs([
    job({
      id: "a",
      title: "React Developer",
      company: "Zeta",
      source: "remotive",
      applicants: 5,
    }),
    job({
      id: "b",
      title: "Node Engineer",
      company: "alpha",
      source: "jobicy",
      applicants: null,
    }),
    job({ id: "c", title: "100% Remote QA", company: "Mid", source: "remotive", applicants: 40 }),
    job({ id: "d", title: "Laravel_Dev", company: "Beta", source: "jobicy", applicants: 12 }),
  ]);
  s.setMatch(verdict("a", 90));
  s.setMatch({ ...verdict("b", 75), estimatedHourlyUsd: null });
  s.setMatch({ ...verdict("c", 60), eligible: false });
  s.setMatch(verdict("d", 85));
  s.recordApplication({
    jobId: "d",
    status: "applied",
    at: "2026-01-01T00:00:00Z",
    method: "manual",
    notes: "sent",
    screenshot: null,
    coverLetterPath: null,
  });
  return s;
};

describe("queryMatches", () => {
  it("filters by view against the current threshold", () => {
    const s = seed();
    expect(ids(s.queryMatches(70, q({ view: "queued" })))).toEqual(["a", "b"]);
    expect(ids(s.queryMatches(80, q({ view: "queued" })))).toEqual(["a"]);
    expect(ids(s.queryMatches(70, q({ view: "eligible" })))).toEqual(["a", "d", "b"]);
    expect(ids(s.queryMatches(70, q({ view: "applications" })))).toEqual(["d"]);
    expect(s.queryMatches(70, q()).total).toBe(4);
  });
  it("filters by board, status, and minimum score", () => {
    const s = seed();
    expect(ids(s.queryMatches(70, q({ source: "jobicy" })))).toEqual(["d", "b"]);
    expect(ids(s.queryMatches(70, q({ status: "applied" })))).toEqual(["d"]);
    expect(ids(s.queryMatches(70, q({ status: "none" })))).toEqual(["a", "b", "c"]);
    expect(ids(s.queryMatches(70, q({ minScore: 80 })))).toEqual(["a", "d"]);
    expect(ids(s.queryMatches(70, q({ source: "nowhere" })))).toEqual([]);
  });
  it("searches every word across title, company, location, and board", () => {
    const s = seed();
    expect(ids(s.queryMatches(70, q({ q: "react" })))).toEqual(["a"]);
    expect(ids(s.queryMatches(70, q({ q: "ALPHA engineer" })))).toEqual(["b"]);
    expect(ids(s.queryMatches(70, q({ q: "react alpha" })))).toEqual([]);
    expect(ids(s.queryMatches(70, q({ q: "jobicy" })))).toEqual(["d", "b"]);
  });
  it("treats % and _ in a search as plain characters", () => {
    const s = seed();
    expect(ids(s.queryMatches(70, q({ q: "100%" })))).toEqual(["c"]);
    expect(ids(s.queryMatches(70, q({ q: "%" })))).toEqual(["c"]);
    expect(ids(s.queryMatches(70, q({ q: "_" })))).toEqual(["d"]);
  });
  it("sorts by any column with missing values last in both directions", () => {
    const s = seed();
    expect(ids(s.queryMatches(70, q({ sort: "score", dir: "asc" })))).toEqual(["c", "b", "d", "a"]);
    expect(ids(s.queryMatches(70, q({ sort: "company", dir: "asc" })))).toEqual([
      "b",
      "d",
      "c",
      "a",
    ]);
    expect(ids(s.queryMatches(70, q({ sort: "applicants", dir: "asc" })))).toEqual([
      "a",
      "d",
      "c",
      "b",
    ]);
    expect(ids(s.queryMatches(70, q({ sort: "applicants", dir: "desc" })))).toEqual([
      "c",
      "d",
      "a",
      "b",
    ]);
    expect(ids(s.queryMatches(70, q({ sort: "pay", dir: "desc" })))).toEqual(["a", "d", "c", "b"]);
    expect(ids(s.queryMatches(70, q({ sort: "status", dir: "asc" })))[0]).toBe("d");
  });
  it("pages with a total that ignores the page", () => {
    const s = seed();
    const page2 = s.queryMatches(70, q({ limit: 3, offset: 3 }));
    expect([ids(page2), page2.total]).toEqual([["c"], 4]);
    expect(s.queryMatches(70, q({ limit: 3, offset: 9 })).items).toEqual([]);
  });
  it("rejects sort columns and views it does not know", () => {
    expect(MatchQuery.safeParse({ sort: "j.id; DROP TABLE jobs" }).success).toBe(false);
    expect(MatchQuery.safeParse({ view: "mine" }).success).toBe(false);
    expect(MatchQuery.safeParse({ limit: 0 }).success).toBe(false);
  });
  it("lists the boards that have scored jobs", () => {
    expect(seed().matchSources()).toEqual(["jobicy", "remotive"]);
  });
});

describe("notes", () => {
  it("adds, lists newest first, edits, counts, and deletes notes per job", () => {
    const s = open(tmp());
    s.upsertJobs([job({ id: "a" }), job({ id: "b" })]);
    s.setMatch(verdict("a", 90));
    const first = s.addNote("a", "Called the recruiter")!;
    const second = s.addNote("a", "Pay is $50/h")!;
    s.addNote("b", "other job");
    expect(s.listNotes("a").map((n) => n.body)).toEqual(["Pay is $50/h", "Called the recruiter"]);
    expect(first).toMatchObject({ jobId: "a", body: "Called the recruiter" });
    expect(first.createdAt).toBe(first.updatedAt);

    expect(s.updateNote(first.id, "Called the recruiter, follow up Friday")?.body).toBe(
      "Called the recruiter, follow up Friday",
    );
    expect(s.updateNote(9999, "x")).toBeUndefined();
    expect(s.queryMatches(70, MatchQuery.parse({})).items[0]?.noteCount).toBe(2);

    expect(s.deleteNote(second.id)).toBe(true);
    expect(s.deleteNote(second.id)).toBe(false);
    expect(s.listNotes("a").map((n) => n.id)).toEqual([first.id]);
  });
  it("refuses notes for unknown jobs", () => {
    const s = open(tmp());
    expect(s.addNote("missing", "hello")).toBeUndefined();
    expect(s.listNotes("missing")).toEqual([]);
  });
});

const minuteAt = (m: number) => new Date(Date.UTC(2026, 11, 6, 12, m)).toISOString();
// 7 open applications (two share a time) and 2 resolved ones, which never appear.
const seedOpen = () => {
  const s = open(tmp());
  const jobs = Array.from({ length: 9 }, (_, i) => job({ id: `j${i}` }));
  s.upsertJobs(jobs);
  const rows: Array<[string, string, number]> = [
    ["j0", "needs_manual", 10],
    ["j1", "login_required", 9],
    ["j2", "failed", 8],
    ["j3", "needs_manual", 8],
    ["j4", "needs_manual", 7],
    ["j5", "applied", 6],
    ["j6", "needs_manual", 5],
    ["j7", "skipped", 4],
    ["j8", "needs_manual", 3],
  ];
  for (const [jobId, status, m] of rows)
    s.recordApplication({
      jobId,
      status: status as "needs_manual",
      at: minuteAt(m),
      method: "auto",
      notes: "",
      screenshot: null,
      coverLetterPath: null,
    });
  return s;
};

describe("openApplicationsPage", () => {
  it("pages open applications newest first, ties broken by job id, forward and back", () => {
    const s = seedOpen();
    const p1 = s.openApplicationsPage({ limit: 3 });
    expect(ids(p1)).toEqual(["j0", "j1", "j3"]);
    expect(p1.total).toBe(7);
    expect(p1.prev).toBeNull();
    const p2 = s.openApplicationsPage({ limit: 3, after: p1.next! });
    expect(ids(p2)).toEqual(["j2", "j4", "j6"]);
    const p3 = s.openApplicationsPage({ limit: 3, after: p2.next! });
    expect(ids(p3)).toEqual(["j8"]);
    expect(p3.next).toBeNull();
    expect(ids(s.openApplicationsPage({ limit: 3, before: p3.prev! }))).toEqual(["j2", "j4", "j6"]);
    const back = s.openApplicationsPage({ limit: 3, before: p2.prev! });
    expect(ids(back)).toEqual(["j0", "j1", "j3"]);
    expect(back.prev).toBeNull();
  });

  it("is empty with no open applications", () => {
    const page = open(tmp()).openApplicationsPage({ limit: 3 });
    expect(page).toEqual({ items: [], total: 0, next: null, prev: null });
  });

  it("round-trips cursors and rejects anything else", () => {
    const c = { at: "2026-12-06T12:00:00.000Z", jobId: "linkedin:1" };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from('{"at":5}').toString("base64url"))).toBeNull();
  });
});
