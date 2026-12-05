import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { z } from "zod";

/**
 * `data/dashboard.json` names the server running for this data folder, so the desktop app opens it
 * instead of starting a second one: two servers would fire every schedule twice.
 */
const Instance = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().positive(),
  /** Random per start; the server reports it, so a reused pid or port is not mistaken for it. */
  id: z.string().min(1),
});
export type Instance = z.infer<typeof Instance>;

const file = (dataDir: string) => path.join(dataDir, "dashboard.json");

export function writeInstance(dataDir: string, instance: Instance): void {
  const tmp = `${file(dataDir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(instance));
  fs.renameSync(tmp, file(dataDir));
}

export function readInstance(dataDir: string): Instance | null {
  try {
    const parsed = Instance.safeParse(JSON.parse(fs.readFileSync(file(dataDir), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Removes the file if this server wrote it; a newer server's file stays. */
export function removeInstance(dataDir: string, pid: number): void {
  if (readInstance(dataDir)?.pid === pid) fs.rmSync(file(dataDir), { force: true });
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function answersAsDashboard(port: number, id: string): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth`, {
      signal: AbortSignal.timeout(2000),
    });
    return res.ok && ((await res.json()) as { instanceId?: string }).instanceId === id;
  } catch {
    return false;
  }
}

/** The port of a server still running for this data folder, or null. */
export async function liveInstance(
  dataDir: string,
  check: { alive(pid: number): boolean; probe(port: number, id: string): Promise<boolean> } = {
    alive: pidAlive,
    probe: answersAsDashboard,
  },
): Promise<number | null> {
  const found = readInstance(dataDir);
  if (!found || !check.alive(found.pid)) return null;
  return (await check.probe(found.port, found.id)) ? found.port : null;
}
