import { describe, expect, it } from "vitest";
import { oldReleases } from "../scripts/clean-releases.mjs";

describe("oldReleases", () => {
  const names = [
    "JobBot-0.1.0.dmg",
    "JobBot-0.1.0.dmg.blockmap",
    "JobBot-0.1.0-arm64-mac.zip",
    "Jobcrane-1.0.9-Setup.exe",
    "jobcrane_1.0.10_amd64.deb",
    "Jobcrane-1.1.0.dmg",
    "Jobcrane-1.1.0-arm64-mac.zip.blockmap",
    "Jobcrane-Setup-1.1.0.exe",
    "jobcrane_1.1.0_amd64.deb",
    "Jobcrane-1.1.0.AppImage",
    "latest-mac.yml",
    "builder-debug.yml",
    "mac-arm64",
    "win-unpacked",
    ".DS_Store",
  ];

  it("picks the builds of every other version, and only those", () => {
    expect(oldReleases(names, "1.1.0")).toEqual([
      "JobBot-0.1.0.dmg",
      "JobBot-0.1.0.dmg.blockmap",
      "JobBot-0.1.0-arm64-mac.zip",
      "Jobcrane-1.0.9-Setup.exe",
      "jobcrane_1.0.10_amd64.deb",
    ]);
  });

  it("does not mistake 1.1.0 for 11.1.0 or 1.1.01", () => {
    expect(oldReleases(["Jobcrane-11.1.0.dmg", "Jobcrane-1.1.01.dmg"], "1.1.0")).toEqual([
      "Jobcrane-11.1.0.dmg",
      "Jobcrane-1.1.01.dmg",
    ]);
  });

  it("keeps pre-release builds of the current version", () => {
    expect(oldReleases(["Jobcrane-1.1.0-beta.1.dmg"], "1.1.0-beta.1")).toEqual([]);
  });

  it("finds nothing in an empty folder", () => {
    expect(oldReleases([], "1.1.0")).toEqual([]);
  });
});
