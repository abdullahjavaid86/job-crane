import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * The folder holding `.env`, `cv.pdf`, `instructions.txt`, and `data/`. The CLI uses the folder
 * it runs in; the desktop app and its `jobcrane` command set `JOBCRANE_HOME` to the app's own folder.
 */
export function appHome(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return path.resolve(env.JOBCRANE_HOME || cwd);
}

/**
 * Jobcrane's version, from the nearest package.json named "jobcrane" above `from`. It is found the
 * same way from `src/`, from the compiled `dist/`, and inside the packaged app; null elsewhere.
 */
export function appVersion(from = import.meta.dirname): string | null {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const file = path.join(dir, "package.json");
    if (fs.existsSync(file)) {
      const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as { name?: string; version?: string };
      if (pkg.name === "jobcrane") return pkg.version ?? null;
    }
    if (path.dirname(dir) === dir) return null;
  }
}
