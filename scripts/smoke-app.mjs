// Starts a packaged Jobcrane app with a throwaway home and checks it end to end over HTTP: the
// dashboard comes up, serves its page, starts a run (the binary acting as Node, reading code from
// app.asar), and shuts down with the app. Playwright cannot drive the packaged app: its fuses turn
// off the debugging flags Playwright needs.
// Usage: node scripts/smoke-app.mjs <path to the app's executable>
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

const exe = process.argv[2];
if (!exe || !fs.existsSync(exe)) {
  console.error("Usage: node scripts/smoke-app.mjs <path to the app's executable>");
  process.exit(2);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-smoke é-"));
const data = path.join(home, "data");
fs.mkdirSync(data);
// Existing data keeps the first-launch import question (a native dialog) away.
{
  // A past run: the app has data of its own, so it does not offer to import.
  const db = new DatabaseSync(path.join(data, "jobcrane.sqlite"));
  db.exec(
    // The app's own schema (src/store/control.ts); the app adds the other tables on start.
    "CREATE TABLE runs (id INTEGER PRIMARY KEY AUTOINCREMENT, trigger TEXT NOT NULL, schedule_id INTEGER, task TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, exit_code INTEGER, log TEXT NOT NULL DEFAULT '')",
  );
  db.prepare(
    "INSERT INTO runs (trigger, task, status, started_at, log) VALUES ('manual', '{\"command\":\"report\"}', 'succeeded', '2026-12-05T00:00:00Z', '')",
  ).run();
  db.close();
}

const results = [];
const check = (name, ok, extra = "") => {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`);
  return ok;
};

async function until(what, fn, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const app = spawn(exe, [], {
  env: { ...process.env, JOBCRANE_HOME: home },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
app.stdout.on("data", (d) => (output += d));
app.stderr.on("data", (d) => (output += d));

let code = 0;
let base = "";
try {
  const instance = await until("the dashboard", async () =>
    JSON.parse(fs.readFileSync(path.join(data, "dashboard.json"), "utf8")),
  );
  base = `http://127.0.0.1:${instance.port}`;
  check("dashboard started", true, base);
  const page = await fetch(`${base}/`);
  check("serves the page", page.ok && (await page.text()).includes("<title>Jobcrane</title>"));
  const auth = await (await fetch(`${base}/api/auth`)).json();
  check("api answers", auth.enabled === false);
  const cv = await fetch(`${base}/api/cv`, {
    method: "PUT",
    headers: { "content-type": "application/pdf" },
    body: "%PDF-1.4\n% smoke test\n%%EOF",
  });
  check("CV upload", cv.ok);
  const started = await fetch(`${base}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ task: { command: "report" }, interactive: false }),
  });
  const { run } = await started.json();
  const done = await until("the run", async () => {
    const r = await (await fetch(`${base}/api/runs/${run.id}`)).json();
    const rec = r.run ?? r;
    return rec.status === "running" ? null : rec;
  });
  check("a run succeeds", done.status === "succeeded", done.status);
  const browser = await (await fetch(`${base}/api/browser`)).json();
  check("browser status", typeof browser.name === "string", browser.name);
} catch (err) {
  check("smoke test", false, err.message);
} finally {
  app.kill("SIGTERM");
  const exited = await Promise.race([
    new Promise((r) => app.once("exit", () => r(true))),
    sleep(15_000).then(() => false),
  ]);
  if (!exited) app.kill("SIGKILL");
  // The server stops with the app: it no longer answers.
  const answers = () =>
    fetch(`${base}/api/auth`).then(
      () => true,
      () => false,
    );
  const stopped =
    Boolean(base) &&
    (await until("the server to stop", async () => !(await answers()), 15_000).catch(() => false));
  check("server stops with the app", Boolean(stopped));
  // Elsewhere it notices the app is gone and removes its note on the way out. On Windows the kill
  // above is immediate and takes the server with it before it can; the next launch ignores a note
  // whose process is gone.
  if (process.platform !== "win32") {
    const cleaned = await until(
      "the server's note to go",
      async () => !fs.existsSync(path.join(data, "dashboard.json")),
      15_000,
    ).catch(() => false);
    check("server removes its note", Boolean(cleaned));
  }
  console.log(results.join("\n"));
  if (results.some((r) => r.startsWith("FAIL"))) {
    code = 1;
    console.log(`--- app output ---\n${output.slice(-3000)}`);
  }
  // Windows releases a killed app's file locks a moment later: retry, and never fail the smoke test
  // over a temporary folder.
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (err) {
    console.warn(`Could not remove ${home}: ${err.message}`);
  }
  process.exit(code);
}
