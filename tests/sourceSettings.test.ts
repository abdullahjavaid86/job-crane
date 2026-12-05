import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applySourcePatch, maskSourceSettings, SourceSettings } from "../src/sources/settings.ts";
import { ControlStore } from "../src/store/control.ts";

const defaults = SourceSettings.parse({});

describe("SourceSettings", () => {
  it("starts empty with Great Britain for Adzuna", () => {
    expect(defaults).toEqual({
      adzuna: { appId: "", appKey: "", country: "gb" },
      jooble: { apiKey: "", location: "" },
      findwork: { token: "" },
      greenhouse: [],
      lever: [],
      ashby: [],
    });
  });

  it("masks secrets down to their last four characters", () => {
    const s = applySourcePatch(defaults, {
      adzuna: { appId: "app-1", appKey: "secret-key-1a2b" },
      findwork: { token: "tok" },
    });
    const masked = maskSourceSettings(s);
    expect(masked.adzuna).toEqual({
      appId: "app-1",
      appKey: { set: true, last4: "1a2b" },
      country: "gb",
    });
    expect(masked.jooble.apiKey).toEqual({ set: false, last4: "" });
    // Short secrets show nothing rather than most of the value.
    expect(masked.findwork.token).toEqual({ set: true, last4: "" });
    expect(JSON.stringify(masked)).not.toContain("secret-key");
  });

  it("sets, keeps, and clears secrets", () => {
    const set = applySourcePatch(defaults, {
      jooble: { apiKey: " k-123456 ", location: "Remote" },
    });
    expect(set.jooble).toEqual({ apiKey: "k-123456", location: "Remote" });
    const kept = applySourcePatch(set, { jooble: { location: "Germany" } });
    expect(kept.jooble).toEqual({ apiKey: "k-123456", location: "Germany" });
    const cleared = applySourcePatch(kept, { jooble: { apiKey: null } });
    expect(cleared.jooble).toEqual({ apiKey: "", location: "Germany" });
  });

  it("replaces company lists and validates slugs", () => {
    const s = applySourcePatch(defaults, { greenhouse: ["gitlab", "stripe"], ashby: ["ramp"] });
    expect(s.greenhouse).toEqual(["gitlab", "stripe"]);
    expect(applySourcePatch(s, { greenhouse: [] }).greenhouse).toEqual([]);
    expect(() => applySourcePatch(s, { lever: ["Bad Slug"] })).toThrow();
    expect(() => applySourcePatch(s, { lever: ["../etc"] })).toThrow();
    expect(() =>
      applySourcePatch(s, { lever: Array.from({ length: 51 }, (_, i) => `c${i}`) }),
    ).toThrow();
  });

  it("rejects unknown keys and countries", () => {
    expect(() => applySourcePatch(defaults, { monster: {} })).toThrow();
    expect(() => applySourcePatch(defaults, { adzuna: { country: "pk" } })).toThrow();
    expect(() => applySourcePatch(defaults, { adzuna: { appKey: "" } })).toThrow();
  });
});

describe("ControlStore source settings and sign-ins", () => {
  let dir: string;
  let store: ControlStore;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-sources-"));
    store = new ControlStore(dir);
  });
  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stores source settings", () => {
    expect(store.getSourceSettings()).toEqual(defaults);
    const s = applySourcePatch(defaults, { lever: ["palantir"] });
    store.setSourceSettings(s);
    expect(store.getSourceSettings()).toEqual(s);
  });

  it("reads damaged source settings as the defaults", () => {
    const db = new DatabaseSync(path.join(dir, "jobcrane.sqlite"));
    db.prepare("INSERT INTO settings (key, value) VALUES ('sources', '{oops')").run();
    db.close();
    expect(store.getSourceSettings()).toEqual(defaults);
  });

  it("records sign-in checks per site", () => {
    expect(store.getLogins()).toEqual({});
    store.setLogin("yc", { signedIn: true, checkedAt: "2026-12-04T10:00:00.000Z" });
    store.setLogin("linkedin", { signedIn: false, checkedAt: "2026-12-04T11:00:00.000Z" });
    expect(store.getLogins()).toEqual({
      yc: { signedIn: true, checkedAt: "2026-12-04T10:00:00.000Z" },
      linkedin: { signedIn: false, checkedAt: "2026-12-04T11:00:00.000Z" },
    });
  });
});
