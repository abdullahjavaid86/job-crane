// Removes installers and archives of older versions from release/, keeping the current version's
// builds, the unpacked apps, and the update files. Files go to the Trash (macOS `trash`), or to
// .trash/ where that command is missing. `pnpm clean:releases` (add `--dry-run` to only list them).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Names in release/ that belong to a version other than `version`. */
export function oldReleases(names, version) {
  // The current version, not as part of a longer number (11.1.0, 1.1.01).
  const current = new RegExp(`(^|[^\\d.])${escape(version)}($|[-_]|\\.(?=\\D))`);
  return names.filter((name) => /\d+\.\d+\.\d+/.test(name) && !current.test(name));
}

function remove(files, root) {
  const trash = spawnSync("trash", ["--help"], { stdio: "ignore" });
  if (!trash.error) {
    const r = spawnSync("trash", files, { stdio: "inherit" });
    if (r.status !== 0) throw new Error("trash failed; nothing else was removed.");
    return "the Trash";
  }
  const bin = path.join(root, ".trash", `releases-${Date.now()}`);
  fs.mkdirSync(bin, { recursive: true });
  for (const f of files) fs.renameSync(f, path.join(bin, path.basename(f)));
  return path.relative(root, bin);
}

if (process.argv[1] === import.meta.filename) {
  const root = path.join(import.meta.dirname, "..");
  const dir = path.join(root, "release");
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const names = fs.existsSync(dir) ? oldReleases(fs.readdirSync(dir), version) : [];
  if (names.length === 0) {
    console.log(`No old releases in release/ (current version ${version}).`);
    process.exit(0);
  }
  const files = names.map((n) => path.join(dir, n));
  const mb = files.reduce((sum, f) => sum + fs.statSync(f).size, 0) / 1024 / 1024;
  for (const n of names) console.log(`  ${n}`);
  if (process.argv.includes("--dry-run")) {
    console.log(`Would remove ${names.length} files (${mb.toFixed(0)} MB); keeping ${version}.`);
    process.exit(0);
  }
  const where = remove(files, root);
  console.log(`Moved ${names.length} files (${mb.toFixed(0)} MB) to ${where}; kept ${version}.`);
}
