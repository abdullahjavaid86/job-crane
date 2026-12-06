// Pre-push hook (prek, `.pre-commit-config.yaml`): a push to main must carry a commit that already
// passed the "Desktop app" workflow on all three systems, on a branch first. A failed build on main
// blocks the automatic release, and those builds catch what a single Mac cannot (Windows, small
// screens, slow CI machines). Docs-only changes pass: CI skips them. Override: `git push --no-verify`.
import { execFileSync } from "node:child_process";

const ZERO = /^0+$/;
// The workflow's paths-ignore: ["**.md", "docs/**"].
const docsOnly = (files) => files.every((f) => f.endsWith(".md") || f.startsWith("docs/"));

/**
 * Whether a push may go ahead. `runs` are the workflow's runs for `to` (status, conclusion, url),
 * `changed` the files between `from` and `to`.
 */
export function pushVerdict({ remoteRef, from, to, changed, runs }) {
  if (remoteRef !== "refs/heads/main" || ZERO.test(to)) return { ok: true };
  if (!ZERO.test(from) && changed.length > 0 && docsOnly(changed)) return { ok: true };
  const short = to.slice(0, 7);
  if (runs.some((r) => r.status === "completed" && r.conclusion === "success")) return { ok: true };
  const latest = runs[0];
  if (!latest)
    return {
      ok: false,
      reason:
        `Commit ${short} has no "Desktop app" run yet. Test it on a branch first:\n` +
        `  git push origin HEAD:refs/heads/ci/${short}\n` +
        `then wait for macOS, Windows and Linux to pass, and push main again.`,
    };
  if (latest.status !== "completed")
    return { ok: false, reason: `CI for ${short} is still running: ${latest.url}` };
  return {
    ok: false,
    reason: `CI for ${short} ended with "${latest.conclusion}": ${latest.url}\nFix it on the branch and run it again.`,
  };
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

function runsFor(sha) {
  const out = execFileSync(
    "gh",
    [
      "run",
      "list",
      "--workflow",
      "desktop.yml",
      "--commit",
      sha,
      "--json",
      "status,conclusion,url",
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out);
}

if (process.argv[1] === import.meta.filename) {
  const remoteRef = process.env.PRE_COMMIT_REMOTE_BRANCH ?? "";
  const from = process.env.PRE_COMMIT_FROM_REF ?? "0";
  const to = process.env.PRE_COMMIT_TO_REF ?? "0";
  let verdict;
  try {
    const needsCheck = remoteRef === "refs/heads/main" && !ZERO.test(to);
    const changed =
      needsCheck && !ZERO.test(from) ? git("diff", "--name-only", from, to).split("\n") : [];
    verdict = pushVerdict({ remoteRef, from, to, changed, runs: needsCheck ? runsFor(to) : [] });
  } catch (error) {
    verdict = {
      ok: false,
      reason: `Could not ask GitHub about CI (is \`gh\` installed and signed in?): ${error.message}`,
    };
  }
  if (!verdict.ok) {
    console.error(
      `Push to main blocked.\n${verdict.reason}\n(Skip this check: git push --no-verify)`,
    );
    process.exit(1);
  }
}
