import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { HOST_IPC_ENV, hostPort, stopSignal } from "../src/host.ts";

function fakeProcess(env: Record<string, string>, withIpc: boolean) {
  const proc = Object.assign(new EventEmitter(), { env, sent: [] as unknown[] }) as EventEmitter & {
    env: Record<string, string>;
    sent: unknown[];
    send?: (m: unknown) => boolean;
  };
  if (withIpc)
    proc.send = (m) => {
      proc.sent.push(m);
      return true;
    };
  return proc;
}

describe("hostPort", () => {
  it("is absent from a terminal, and in runs that inherit the variable but have no channel", () => {
    expect(hostPort(fakeProcess({}, true) as unknown as NodeJS.Process)).toBeUndefined();
    expect(
      hostPort(fakeProcess({ [HOST_IPC_ENV]: "1" }, false) as unknown as NodeJS.Process),
    ).toBeUndefined();
  });
  it("talks to the app over Node's IPC channel", () => {
    const proc = fakeProcess({ [HOST_IPC_ENV]: "1" }, true);
    const port = hostPort(proc as unknown as NodeJS.Process)!;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node IPC, not a window
    port.postMessage({ type: "ready", port: 4310 });
    expect(proc.sent).toEqual([{ type: "ready", port: 4310 }]);
    const got: unknown[] = [];
    port.onMessage((m) => got.push(m));
    proc.emit("message", { type: "stop" });
    expect(got).toEqual([{ type: "stop" }]);
  });

  it("reports when the app is gone (force-quit, crash), so the server can stop too", () => {
    const proc = fakeProcess({ [HOST_IPC_ENV]: "1" }, true);
    const port = hostPort(proc as unknown as NodeJS.Process)!;
    let gone = 0;
    port.onDisconnect(() => gone++);
    proc.emit("disconnect");
    expect(gone).toBe(1);
  });
});

describe("stopSignal", () => {
  it("resolves once, then removes its handlers so a later SIGTERM ends the process normally", async () => {
    const proc = fakeProcess({ [HOST_IPC_ENV]: "1" }, true);
    const port = hostPort(proc as unknown as NodeJS.Process)!;
    const stopping = stopSignal(proc as unknown as NodeJS.Process, port);
    expect(proc.listenerCount("SIGTERM")).toBe(1);
    proc.emit("message", { type: "stop" });
    expect(await stopping).toBe("stop from the app");
    expect(proc.listenerCount("SIGTERM")).toBe(0);
    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("message")).toBe(0);
    expect(proc.listenerCount("disconnect")).toBe(0);
  });
  it("stops on SIGTERM or SIGINT from a terminal, with no app", async () => {
    const proc = fakeProcess({}, false);
    const stopping = stopSignal(proc as unknown as NodeJS.Process, undefined);
    proc.emit("SIGINT");
    expect(await stopping).toBe("SIGINT");
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
  it("stops when the app disappears", async () => {
    const proc = fakeProcess({ [HOST_IPC_ENV]: "1" }, true);
    const stopping = stopSignal(
      proc as unknown as NodeJS.Process,
      hostPort(proc as unknown as NodeJS.Process),
    );
    proc.emit("disconnect");
    expect(await stopping).toBe("the app closed");
  });
});
