import { describe, expect, it } from "vitest";
import { pushVerdict } from "../scripts/ci-gate.mjs";

const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const ZERO = "0".repeat(40);
const URL = "https://github.com/o/r/actions/runs/1";
const base = { remoteRef: "refs/heads/main", from: OLD, to: SHA, changed: ["src/a.ts"], runs: [] };
const run = (status: string, conclusion: string) => ({ status, conclusion, url: URL });

describe("pushVerdict", () => {
  it("lets pushes to other branches and tags through without asking GitHub", () => {
    expect(pushVerdict({ ...base, remoteRef: "refs/heads/ci/x" })).toEqual({ ok: true });
    expect(pushVerdict({ ...base, remoteRef: "refs/tags/v1.0.0" })).toEqual({ ok: true });
  });

  it("lets deleting a branch through", () => {
    expect(pushVerdict({ ...base, to: ZERO })).toEqual({ ok: true });
  });

  it("lets a docs-only change to main through, since CI does not build those", () => {
    const docs = ["README.md", "docs/roadmap.md", "docs/img/x.png"];
    expect(pushVerdict({ ...base, changed: docs })).toEqual({ ok: true });
  });

  it("passes main when the exact commit has a successful run", () => {
    const runs = [run("completed", "failure"), run("completed", "success")];
    expect(pushVerdict({ ...base, runs })).toEqual({ ok: true });
  });

  it("blocks main with no run for the commit, and says how to get one", () => {
    const v = pushVerdict(base);
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/no "Desktop app" run/);
    expect(v.reason).toContain(SHA.slice(0, 7));
  });

  it("blocks main while the run is still going, with its link", () => {
    const v = pushVerdict({ ...base, runs: [run("in_progress", "")] });
    expect(v).toEqual({ ok: false, reason: expect.stringMatching(/still running/) });
    expect(v.reason).toContain(URL);
  });

  it("blocks main when the run failed or was cancelled", () => {
    for (const conclusion of ["failure", "cancelled"]) {
      const v = pushVerdict({ ...base, runs: [run("completed", conclusion)] });
      expect(v.ok).toBe(false);
      expect(v.reason).toContain(conclusion);
      expect(v.reason).toContain(URL);
    }
  });

  it("counts a docs file mixed with code as a code change", () => {
    expect(pushVerdict({ ...base, changed: ["docs/a.md", "src/a.ts"] }).ok).toBe(false);
  });

  it("treats a new main (nothing to compare with) as a code change", () => {
    expect(pushVerdict({ ...base, from: ZERO, changed: [] }).ok).toBe(false);
  });
});
