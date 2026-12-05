import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  appleScriptString,
  macNotify,
  notificationScript,
  notifyWaiting,
  waitingNotice,
} from "../src/notify.ts";

describe("notificationScript", () => {
  it("builds a display notification with title, subtitle, and a sound", () => {
    expect(
      notificationScript({ title: "Jobcrane", subtitle: "Run #3 is waiting", message: "Submit?" }),
    ).toBe(
      'display notification "Submit?" with title "Jobcrane" subtitle "Run #3 is waiting" sound name "Glass"',
    );
    expect(notificationScript({ title: "Jobcrane", message: "x" })).not.toContain("subtitle");
  });
  it("escapes quotes and backslashes so page text cannot end the string", () => {
    const evil = 'Log in" & do shell script "rm x" & "\\';
    expect(appleScriptString(evil)).toBe('"Log in\\" & do shell script \\"rm x\\" & \\"\\\\"');
  });
  it("flattens newlines and shortens long questions", () => {
    const s = notificationScript({ title: "T", message: `line one\nline two ${"x".repeat(400)}` });
    expect(s).not.toContain("\n");
    expect(s).toMatch(/line one line two x+…" with title/);
    expect(s.length).toBeLessThan(330);
  });
  it.runIf(process.platform === "darwin")("compiles as valid AppleScript", () => {
    const script = notificationScript({
      title: 'Job"Bot\\',
      subtitle: "Run #1",
      message: 'Answer at http://127.0.0.1:4310: "Submit?" \\ yes',
    });
    // osacompile parses without showing anything; it fails on a broken string literal.
    expect(() =>
      execFileSync("osacompile", ["-e", script, "-o", "/dev/null"], { stdio: "pipe" }),
    ).not.toThrow();
  });
});

describe("macNotify", () => {
  it("runs osascript with the script and survives a failure", () => {
    const calls: Array<[string, string[]]> = [];
    macNotify({ title: "Jobcrane", message: "Submit?" }, (file, args, done) => {
      calls.push([file, args]);
      done(new Error("osascript missing"));
    });
    expect(calls).toEqual([
      ["osascript", ["-e", notificationScript({ title: "Jobcrane", message: "Submit?" })]],
    ]);
  });
});

describe("waitingNotice", () => {
  it("names the run and puts the link before the question", () => {
    expect(waitingNotice(3, 4310, "Submit? [y]", false)).toEqual({
      title: "Jobcrane",
      subtitle: "Run #3 is waiting for you",
      message: "Answer at http://127.0.0.1:4310: Submit? [y]",
    });
  });
  it("leaves the question out when the dashboard has a password", () => {
    const n = waitingNotice(3, 4310, "Submit Acme Senior Engineer? [y]", true);
    expect(n.message).toBe("Answer at http://127.0.0.1:4310");
    expect(JSON.stringify(n)).not.toContain("Acme");
  });
});

describe("notifyWaiting", () => {
  const notice = waitingNotice(4, 4310, "Submit?", false);
  it("hands the notice to the desktop app when running inside it", () => {
    const posted: unknown[] = [];
    const ran: string[] = [];
    notifyWaiting(
      notice,
      {
        port: {
          postMessage: (m) => posted.push(m),
          onMessage: () => () => {},
          onDisconnect: () => () => {},
        },
        platform: "darwin",
      },
      () => ran.push("osascript"),
    );
    expect(posted).toEqual([{ type: "notify", notice }]);
    expect(ran).toEqual([]);
  });
  it("uses a macOS notification from the terminal on a Mac", () => {
    const shown: unknown[] = [];
    notifyWaiting(notice, { platform: "darwin" }, (n) => shown.push(n));
    expect(shown).toEqual([notice]);
  });
  it("does nothing from the terminal elsewhere", () => {
    const shown: unknown[] = [];
    for (const platform of ["win32", "linux"] as const)
      notifyWaiting(notice, { platform }, (n) => shown.push(n));
    expect(shown).toEqual([]);
  });
});
