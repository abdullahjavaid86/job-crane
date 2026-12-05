import { spawn } from "node:child_process";
import process from "node:process";

/**
 * Runs an installer as a child, copying its output to ours and stopping it when we are told to
 * stop. Its output goes through this process's pipes (not inherited), so when a run is stopped
 * the run's output closes and the run can end, instead of waiting for a 600 MB download.
 */
export function runForwardingSignals(
  command: string,
  args: string[],
  opts: {
    env?: NodeJS.ProcessEnv;
    proc?: NodeJS.Process;
    write?: (chunk: string) => void;
  } = {},
): Promise<number | null> {
  const proc = opts.proc ?? process;
  const write = opts.write ?? ((s: string) => void process.stdout.write(s));
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: opts.env ?? process.env,
  });
  child.stdout.on("data", (d: Buffer) => write(d.toString("utf8")));
  child.stderr.on("data", (d: Buffer) => write(d.toString("utf8")));
  const forward = () => child.kill("SIGTERM");
  proc.on("SIGTERM", forward);
  proc.on("SIGINT", forward);
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      proc.off("SIGTERM", forward);
      proc.off("SIGINT", forward);
      resolve(signal ? 1 : code);
    });
  });
}
