import { EventEmitter } from "node:events";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { runForwardingSignals } from "../src/browserInstall.ts";

/** A stand-in for this process: only the signal events matter. */
const fakeProc = () => new EventEmitter() as unknown as NodeJS.Process & EventEmitter;

describe("runForwardingSignals", () => {
  it("passes the installer's output through and returns its exit code", async () => {
    const out: string[] = [];
    const code = await runForwardingSignals(
      process.execPath,
      ["-e", "console.log('downloading 50%'); process.exit(0)"],
      { proc: fakeProc(), write: (s) => out.push(s) },
    );
    expect(code).toBe(0);
    expect(out.join("")).toContain("downloading 50%");
  });
  it("stops the installer when this process is told to stop, so the run can end", async () => {
    const proc = fakeProc();
    const started = Date.now();
    const running = runForwardingSignals(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      proc,
      write: () => {},
    });
    await new Promise((r) => setTimeout(r, 300));
    proc.emit("SIGTERM");
    const code = await running;
    expect(code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
});
