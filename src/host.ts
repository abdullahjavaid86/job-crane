import process from "node:process";
import type { Notice } from "./notify.ts";

/** Messages the dashboard server sends to the desktop app's main process. */
export type HostMessage = { type: "notify"; notice: Notice } | { type: "ready"; port: number };

/** Messages the desktop app sends to the server. */
export type AppMessage = { type: "stop" };

export interface HostPort {
  postMessage(message: HostMessage): void;
  /** Returns a function that removes the listener. */
  onMessage(listener: (message: unknown) => void): () => void;
  /** The app is gone (quit, crash, force-quit): its end of the channel closed. */
  onDisconnect(listener: () => void): () => void;
}

/** Set by the desktop app on the server it starts. */
export const HOST_IPC_ENV = "JOBCRANE_HOST_IPC";

/**
 * The desktop app's message channel: Node's IPC, present only when the app started this server.
 * (Not an Electron utility process: there pdf.js decides it is not in Node and fails to load.)
 */
export function hostPort(proc: NodeJS.Process = process): HostPort | undefined {
  if (proc.env[HOST_IPC_ENV] !== "1" || !proc.send) return undefined;
  const send = proc.send.bind(proc);
  return {
    postMessage: (message) => void send(message),
    onMessage: (listener) => {
      proc.on("message", listener);
      return () => void proc.off("message", listener);
    },
    onDisconnect: (listener) => {
      proc.on("disconnect", listener);
      return () => void proc.off("disconnect", listener);
    },
  };
}

/**
 * Resolves with the reason the dashboard should stop: Ctrl+C, SIGTERM (launchd, `kill`), the app
 * asking, or the app disappearing. Its handlers are removed once it resolves, so a second SIGTERM
 * (the app's kill after its timeout) ends the process the normal way instead of being swallowed.
 */
export function stopSignal(proc: NodeJS.Process, port: HostPort | undefined): Promise<string> {
  return new Promise((resolve) => {
    const cleanups: Array<() => void> = [];
    const done = (why: string) => {
      for (const c of cleanups) c();
      resolve(why);
    };
    for (const sig of ["SIGINT", "SIGTERM"] as const) {
      const l = () => done(sig);
      proc.on(sig, l);
      cleanups.push(() => proc.off(sig, l));
    }
    if (port) {
      cleanups.push(
        port.onMessage((m) => {
          if ((m as { type?: string } | null)?.type === "stop") done("stop from the app");
        }),
        // A force-quit app cannot ask; without this its server would run on with no window.
        port.onDisconnect(() => done("the app closed")),
      );
    }
  });
}
