import { describe, expect, it } from "vitest";
import { watchServer } from "../electron/server.ts";

function fakeTimer() {
  let fn: (() => void) | null = null;
  return {
    every: (f: () => void) => {
      fn = f;
      return () => (fn = null);
    },
    async tick() {
      fn?.();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    },
    get running() {
      return fn !== null;
    },
  };
}

describe("watchServer", () => {
  it("reports a server that stopped answering twice in a row, once, then stops watching", async () => {
    const answers = [true, false, true, false, false, false];
    const timer = fakeTimer();
    let gone = 0;
    watchServer(4310, {
      probe: async () => answers.shift() ?? false,
      every: timer.every,
      onGone: () => gone++,
    });
    for (let i = 0; i < 6; i++) await timer.tick();
    expect(gone).toBe(1);
    expect(timer.running).toBe(false);
  });
  it("can be stopped (the app quits)", async () => {
    const timer = fakeTimer();
    let gone = 0;
    const stop = watchServer(4310, {
      probe: async () => false,
      every: timer.every,
      onGone: () => gone++,
    });
    stop();
    await timer.tick();
    expect(gone).toBe(0);
  });
});
