#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import process from "node:process";
import { Command } from "commander";
import { closeBrowser, newPage } from "./browser.ts";
import { runForwardingSignals } from "./browserInstall.ts";
import { currentBrowser, describeBrowser } from "./browserChoice.ts";
import { DEFAULT_MODEL, loadConfig, loadDotenv, parseProvider } from "./config.ts";
import { log } from "./log.ts";
import { LOGIN_SITES, signIn } from "./login.ts";
import { appHome } from "./paths.ts";
import { applyStoredKey, forgetInheritedKey } from "./llm/keySetting.ts";
import { ask, canAsk } from "./prompt.ts";
import { LoginSite } from "./sources/settings.ts";
import { liveInstance, removeInstance, writeInstance } from "./dashboard/instance.ts";
import { startDashboard } from "./dashboard/server.ts";
import { ensureCoverLetter } from "./apply/coverLetter.ts";
import { ensureTailoredCv } from "./cv/tailor.ts";
import {
  apply,
  createRuntime,
  ensureProfile,
  loadCriteria,
  loadProfile,
  match,
  search,
  tailorCvs,
} from "./pipeline.ts";
import { findCv } from "./profile/extract.ts";
import { renderReport } from "./report.ts";
import { acquireLock } from "./runner/lock.ts";
import { RunManager } from "./runner/runs.ts";
import { Scheduler } from "./runner/scheduler.ts";
import type { RunSettings } from "./runner/tasks.ts";
import { hostPort, stopSignal } from "./host.ts";
import { notifyWaiting, waitingNotice } from "./notify.ts";
import { LaunchdService, PROCESS_TITLE_ENV, SERVICE_NAME, serviceEnv } from "./service.ts";
import { ControlStore } from "./store/control.ts";
import { StateStore } from "./store/state.ts";
import { createLLM } from "./llm/index.ts";

const splitList = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Commands that use the browser profile, the model, or the database; read-only ones are not listed. */
const LOCKED_COMMANDS = new Set(["profile", "search", "match", "apply", "run", "cv", "login"]);

/** --tailor-cv / --no-tailor-cv win; otherwise the dashboard's setting. */
function tailorCvDefault(dataDir: string, flag: boolean | undefined): boolean {
  if (flag !== undefined) return flag;
  const control = new ControlStore(dataDir);
  try {
    return control.getSettings().tailorCv;
  } finally {
    control.close();
  }
}

function launchd(): LaunchdService {
  if (process.platform !== "darwin")
    throw new Error(
      "`jobcrane service` uses launchd and only works on macOS. Elsewhere, run `jobcrane dashboard` under your own service manager (systemd, pm2, …).",
    );
  return new LaunchdService({ home: os.homedir(), uid: process.getuid?.() ?? 0 });
}

async function main(): Promise<void> {
  // Order: the shell, then this home's .env, then the key saved in Settings.
  forgetInheritedKey(process.env);
  loadDotenv(path.resolve(appHome(), ".env"));
  const config = loadConfig();
  // Only when there is data: printing help must not create a database in the current folder.
  if (fs.existsSync(path.join(config.dataDir, "jobcrane.sqlite"))) {
    const keys = new ControlStore(config.dataDir);
    applyStoredKey(process.env, keys);
    keys.close();
  }
  const program = new Command()
    .name("jobcrane")
    .description(
      "Reads your CV + instructions.txt, finds remote jobs, scores them with Claude, and applies.",
    )
    .option("--headless", "run the browser headless (default: visible)", false)
    .option("--provider <name>", "LLM provider: anthropic | ollama", parseProvider, config.provider)
    .option(
      "--model <id>",
      `model id (default: ${DEFAULT_MODEL.anthropic} / ${DEFAULT_MODEL.ollama})`,
    )
    .option("--ollama-host <url>", "Ollama server URL", config.ollamaHost)
    .hook("preAction", (cmd, action) => {
      if (LOCKED_COMMANDS.has(action.name())) {
        // One bot run at a time, whether started here, in another terminal, or from the dashboard.
        acquireLock(config.dataDir, action.name());
        // The dashboard stops runs with SIGTERM; close Chromium instead of leaving it orphaned.
        process.once("SIGTERM", () => {
          log.warn("stopping: closing the browser");
          void closeBrowser()
            .catch(() => null)
            .finally(() => process.exit(143));
        });
      }
      const o = cmd.opts<{
        headless: boolean;
        provider: "anthropic" | "ollama";
        model?: string;
        ollamaHost: string;
      }>();
      config.headless = o.headless || config.headless;
      config.provider = o.provider;
      config.model = o.model ?? process.env.JOBCRANE_MODEL ?? DEFAULT_MODEL[o.provider];
      config.ollamaHost = o.ollamaHost;
    });

  program
    .command("profile")
    .description(
      "Analyse cv.pdf/resume.pdf and instructions.txt into data/profile.json + data/criteria.json",
    )
    .option("-f, --force", "re-analyse even if unchanged", false)
    .action(async (o: { force: boolean }) => {
      const rt = createRuntime(config);
      const { profile, criteria } = await ensureProfile(rt, o.force);
      console.log(JSON.stringify({ profile, criteria }, null, 2));
    });

  program
    .command("search")
    .description("Fetch jobs from the portals into data/jobcrane.sqlite")
    .option("-s, --sources <list>", "comma-separated sources (default: all)", splitList)
    .option("--browser", "also run browser-based sources (indeed, toptal)", false)
    .option("--limit <n>", "max jobs per source", (v) => Number.parseInt(v, 10), 100)
    .action(async (o: { sources?: string[]; browser: boolean; limit: number }) => {
      const rt = createRuntime(config);
      const { profile, criteria } = await ensureProfile(rt);
      await search(rt, profile, criteria, {
        ...(o.sources ? { sources: o.sources } : {}),
        includeBrowser: o.browser,
        limitPerSource: o.limit,
      });
      await closeBrowser();
    });

  program
    .command("match")
    .description("Prefilter and score fetched jobs against your profile")
    .option("--max <n>", "max jobs to score this run", (v) => Number.parseInt(v, 10))
    .action(async (o: { max?: number }) => {
      const rt = createRuntime(config);
      const { profile, criteria } = await ensureProfile(rt);
      await match(rt, profile, criteria, o.max);
    });

  program
    .command("apply")
    .description("Apply to recommended jobs (fills forms; stops before submit unless --auto)")
    .option("--auto", "submit applications without stopping for review", false)
    .option("--max <n>", "max applications this run", (v) => Number.parseInt(v, 10))
    .option("--tailor-cv", "upload a CV tailored to each job (default: dashboard setting)")
    .option("--no-tailor-cv", "upload the original CV")
    .action(async (o: { auto: boolean; max?: number; tailorCv?: boolean }) => {
      const rt = createRuntime(config);
      const { profile, criteria, cvPath } = await ensureProfile(rt);
      await apply(rt, profile, criteria, cvPath, {
        auto: o.auto,
        tailorCv: tailorCvDefault(config.dataDir, o.tailorCv),
        ...(o.max !== undefined ? { max: o.max } : {}),
      });
    });

  program
    .command("cv")
    .description("Write CVs tailored to specific jobs, or to the top queued jobs")
    .argument("[jobIds...]", "job ids (default: top queued jobs)")
    .option(
      "--max <n>",
      "how many queued jobs when no ids are given",
      (v) => Number.parseInt(v, 10),
      5,
    )
    .option("-f, --force", "rewrite CVs that already exist", false)
    .action(async (jobIds: string[], o: { max: number; force: boolean }) => {
      const rt = createRuntime(config);
      const { criteria, cvPath } = await ensureProfile(rt);
      await tailorCvs(rt, criteria, cvPath, { jobIds, max: o.max, regenerate: o.force });
    });

  program
    .command("run")
    .description("Full pipeline: profile → search → match → apply → report")
    .option("-s, --sources <list>", "comma-separated sources (default: all)", splitList)
    .option("--browser", "also run browser-based sources (indeed, toptal)", false)
    .option("--limit <n>", "max jobs per source", (v) => Number.parseInt(v, 10), 100)
    .option("--auto", "submit applications without stopping for review", false)
    .option("--max <n>", "max applications this run", (v) => Number.parseInt(v, 10))
    .option("--no-apply", "stop after matching")
    .option("--tailor-cv", "upload a CV tailored to each job (default: dashboard setting)")
    .option("--no-tailor-cv", "upload the original CV")
    .action(
      async (o: {
        sources?: string[];
        browser: boolean;
        limit: number;
        auto: boolean;
        max?: number;
        apply: boolean;
        tailorCv?: boolean;
      }) => {
        const rt = createRuntime(config);
        const { profile, criteria, cvPath } = await ensureProfile(rt);
        await search(rt, profile, criteria, {
          ...(o.sources ? { sources: o.sources } : {}),
          includeBrowser: o.browser,
          limitPerSource: o.limit,
        });
        await match(rt, profile, criteria);
        if (o.apply)
          await apply(rt, profile, criteria, cvPath, {
            auto: o.auto,
            tailorCv: tailorCvDefault(config.dataDir, o.tailorCv),
            ...(o.max !== undefined ? { max: o.max } : {}),
          });
        else await closeBrowser();
        const report = renderReport(rt.store, criteria.minMatchScore);
        fs.writeFileSync(path.join(config.dataDir, "report.md"), report);
        console.log(`\n${report}`);
      },
    );

  program
    .command("report")
    .description("Print a summary of jobs, matches, and applications")
    .action(() => {
      const rt = createRuntime(config);
      const report = renderReport(rt.store, loadCriteria(config.dataDir).minMatchScore);
      fs.writeFileSync(path.join(config.dataDir, "report.md"), report);
      console.log(report);
    });

  program
    .command("dashboard")
    .description("Local web dashboard: jobs, runs with live logs, schedules, and settings")
    .option("--port <n>", "port on 127.0.0.1", (v) => Number.parseInt(v, 10), 4310)
    .action(async (o: { port: number }) => {
      // Under launchd, show up as the service's name in Activity Monitor and ps, not "node".
      const title = process.env[PROCESS_TITLE_ENV];
      if (title) process.title = title;
      const running = await liveInstance(config.dataDir);
      if (running !== null)
        throw new Error(
          `A dashboard is already running for this data at http://127.0.0.1:${running}. Two would run every schedule twice.`,
        );
      const store = new StateStore(config.dataDir);
      const control = new ControlStore(config.dataDir);
      const orphaned = control.failOrphanedRuns();
      if (orphaned)
        log.warn(`dashboard: marked ${orphaned} unfinished run(s) from last time as failed`);
      let port = o.port;
      const runs = new RunManager({
        control,
        cwd: appHome(),
        dataDir: config.dataDir,
        // With the tab closed (or the dashboard running as a service) nobody sees the question.
        onQuestion: (run, question) => {
          if (!control.getSettings().notify) return;
          notifyWaiting(waitingNotice(run.id, port, question, control.getAuth() !== null), {
            port: hostPort(),
            platform: process.platform,
          });
        },
      });
      const scheduler = new Scheduler(control, runs, () =>
        findCv(appHome()) ? null : "no CV uploaded",
      );
      scheduler.reload();
      // Letters and CVs written from the dashboard use the provider and model from its settings.
      const llmFor = (s: RunSettings) => ({
        llm: createLLM({ ...config, provider: s.provider }),
        model: s.model.trim() || DEFAULT_MODEL[s.provider],
      });
      const needProfile = () => {
        const saved = loadProfile(config.dataDir);
        if (!saved) throw new Error("No profile yet; run “Read CV” first.");
        return saved;
      };
      const instanceId = randomUUID();
      const server = await startDashboard({
        instanceId,
        store,
        control,
        runs,
        scheduler,
        dataDir: config.dataDir,
        cvDir: appHome(),
        allowDevtools: process.env.JOBCRANE_ALLOW_DEVTOOLS === "true",
        minScore: () => loadCriteria(config.dataDir).minMatchScore,
        profile: () => loadProfile(config.dataDir)?.profile ?? null,
        coverLetter: async (job, regenerate) => {
          const saved = needProfile();
          const { llm, model } = llmFor(control.getSettings());
          return ensureCoverLetter(
            llm,
            model,
            saved.profile,
            saved.criteria,
            job,
            config.dataDir,
            regenerate,
          );
        },
        tailoredCv: async (job, regenerate) => {
          needProfile();
          const cvPath = findCv(appHome());
          if (!cvPath) throw new Error("No CV found. Put your CV at ./cv.pdf or ./resume.pdf");
          const { llm, model } = llmFor(control.getSettings());
          const verdict = store.getMatch(job.id);
          return ensureTailoredCv({
            llm,
            model,
            cvPath,
            dataDir: config.dataDir,
            job,
            ...(verdict ? { match: verdict } : {}),
            regenerate,
          });
        },
        port: o.port,
      });
      port = server.port;
      writeInstance(config.dataDir, { pid: process.pid, port, id: instanceId });
      const host = hostPort();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node IPC, not a window
      host?.postMessage({ type: "ready", port });
      log.info(
        `dashboard: http://127.0.0.1:${server.port}  (schedules run while this process is up; Ctrl+C stops it)`,
      );
      // The desktop app asks with a message: on Windows its kill() is not a catchable signal.
      const signal = await stopSignal(process, host);
      log.info(`dashboard: ${signal}, stopping`);
      scheduler.stopAll();
      const active = runs.activeRun();
      if (active) {
        // Quitting the app gives a run 5 s, well inside the app's own 15 s limit.
        runs.stop(active.id, host ? 5000 : undefined);
        await runs.wait(active.id);
      }
      server.close();
      removeInstance(config.dataDir, process.pid);
      store.close();
      control.close();
      // The app's IPC channel keeps the event loop alive; leave once everything is closed.
      if (host) process.exit(0);
    });

  program
    .command("browser")
    .description("The browser the bot uses for searching, signing in, and applying")
    .command("install")
    .description("Download Playwright's Chromium, for computers without Chrome or Edge")
    .action(async () => {
      const cli = path.join(
        path.dirname(createRequire(import.meta.url).resolve("playwright/package.json")),
        "cli.js",
      );
      // process.execPath is Electron's binary inside the desktop app, which this env makes Node.
      const code = await runForwardingSignals(process.execPath, [cli, "install", "chromium"], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      });
      if (code !== 0) throw new Error(`Downloading the browser failed (exit code ${code}).`);
      console.log(`Browser ready: ${describeBrowser(currentBrowser())}`);
    });

  program
    .command("login")
    .description("Sign in to a job site once in the bot's browser; the session is kept for runs")
    .argument("<site>", `one of: ${LoginSite.options.join(", ")}`)
    .action(async (raw: string) => {
      const site = LoginSite.parse(raw);
      if (!canAsk())
        throw new Error("Signing in needs you: run it from a terminal or the dashboard.");
      const control = new ControlStore(config.dataDir);
      try {
        // Always visible: nobody can sign in to a hidden window.
        const page = await newPage(config.dataDir, false);
        const status = await signIn(site, {
          page,
          ask,
          save: (s) => control.setLogin(site, s),
        });
        const label = LOGIN_SITES[site].label;
        if (!status) log.info(`login: ${label}: cancelled`);
        else if (status.signedIn)
          log.info(`login: signed in to ${label}; runs will use this session`);
        else
          log.warn(
            `login: still signed out of ${label}. Try again, and finish any security check.`,
          );
      } finally {
        control.close();
        await closeBrowser();
      }
    });

  program
    .command("password")
    .description("Dashboard password")
    .command("reset")
    .description(
      "Remove the dashboard password (for a forgotten one); the dashboard opens without it",
    )
    .action(() => {
      const control = new ControlStore(config.dataDir);
      const had = control.getAuth() !== null;
      control.setAuth(null);
      control.close();
      log.info(had ? "dashboard password removed" : "no dashboard password was set");
    });

  const service = program
    .command("service")
    .description(
      `Run the dashboard in the background as "${SERVICE_NAME}" (macOS): starts at login, restarts after a crash`,
    );
  const logFile = path.join(config.dataDir, "logs", "dashboard.log");
  service
    .command("install")
    .description("Start the dashboard now and at every login; replaces an existing install")
    .option("--port <n>", "port on 127.0.0.1", (v) => Number.parseInt(v, 10), 4310)
    .action(async (o: { port: number }) => {
      await launchd().install({
        node: process.execPath,
        cli: import.meta.filename,
        cwd: appHome(),
        port: o.port,
        logFile,
        // PATH for the browser and child runs. Secrets stay in .env, which the service reads.
        env: serviceEnv(
          {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            JOBCRANE_HOME: appHome(),
            ...(process.env.JOBCRANE_DATA_DIR ? { JOBCRANE_DATA_DIR: config.dataDir } : {}),
          },
          process.versions,
        ),
      });
      log.info(`${SERVICE_NAME}: running in the background at http://127.0.0.1:${o.port}`);
      log.info(`${SERVICE_NAME}: logs in ${logFile}`);
      const dotenv = path.resolve(appHome(), ".env");
      const inDotenv =
        fs.existsSync(dotenv) && /^\s*ANTHROPIC_API_KEY\s*=/m.test(fs.readFileSync(dotenv, "utf8"));
      // A key saved in Settings lives in the database, which the service reads.
      const fromShell = process.env.JOBCRANE_KEY_FROM_SETTINGS !== "1";
      if (process.env.ANTHROPIC_API_KEY && fromShell && !inDotenv)
        log.warn(
          `${SERVICE_NAME}: ANTHROPIC_API_KEY comes from your shell, which the service cannot see. Put it in .env or Settings → API keys.`,
        );
    });
  service
    .command("uninstall")
    .description("Stop the background dashboard and remove it from login")
    .action(() => {
      log.info(
        launchd().uninstall()
          ? `${SERVICE_NAME}: stopped and removed`
          : `${SERVICE_NAME}: not installed (nothing to remove)`,
      );
    });
  service
    .command("status")
    .description("Show whether the background dashboard is running")
    .action(() => {
      const s = launchd().status();
      if (!s.installed && !s.running) return log.info(`${SERVICE_NAME}: not installed`);
      const where = s.port ? ` at http://127.0.0.1:${s.port}` : "";
      log.info(
        s.running
          ? `${SERVICE_NAME}: running (pid ${s.pid})${where}`
          : `${SERVICE_NAME}: installed but not running; see ${logFile}`,
      );
    });

  await program.parseAsync(process.argv);
}

main().catch(async (err: unknown) => {
  log.error((err as Error).message);
  await closeBrowser().catch(() => null);
  process.exit(1);
});
