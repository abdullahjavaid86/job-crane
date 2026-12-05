import { z } from "zod";
import { LoginSite } from "../sources/settings.ts";

const max = z.number().int().min(1).max(500).nullable().default(null);
const sources = z.array(z.string().regex(/^[a-z0-9]+$/)).default([]);
const limit = z.number().int().min(1).max(1000).default(100);

/** One bot command with its options, as launched from the dashboard or a schedule. */
export const TaskSpec = z.discriminatedUnion("command", [
  z.object({
    command: z.literal("run"),
    sources,
    browser: z.boolean().default(false),
    limit,
    auto: z.boolean().default(false),
    max,
    apply: z.boolean().default(true),
  }),
  z.object({ command: z.literal("profile"), force: z.boolean().default(false) }),
  z.object({ command: z.literal("search"), sources, browser: z.boolean().default(false), limit }),
  z.object({ command: z.literal("match"), max }),
  z.object({ command: z.literal("apply"), auto: z.boolean().default(false), max }),
  z.object({ command: z.literal("cv"), max, force: z.boolean().default(false) }),
  z.object({ command: z.literal("report") }),
  /** Opens the bot's browser to sign in to a site once; needs the user, so never scheduled. */
  z.object({ command: z.literal("login"), site: LoginSite }),
  /** Downloads Playwright's Chromium when no Chrome or Edge is installed. */
  z.object({ command: z.literal("browser_install") }),
]);
export type TaskSpec = z.infer<typeof TaskSpec>;
export type TaskCommand = TaskSpec["command"];

export const TASK_LABELS: Record<TaskCommand, string> = {
  run: "Full pipeline",
  profile: "Read CV",
  search: "Search jobs",
  match: "Score jobs",
  apply: "Apply",
  cv: "Tailor CVs",
  report: "Report",
  login: "Sign in to a site",
  browser_install: "Download browser",
};

/**
 * Setup tasks start from Settings, not from the run or schedule pickers. They need no CV and are
 * never scheduled.
 */
const SETUP_COMMANDS: ReadonlySet<TaskCommand> = new Set(["login", "browser_install"]);
export const isSetupTask = (command: TaskCommand) => SETUP_COMMANDS.has(command);

/** Defaults for every launched run; edited on the dashboard's settings page. */
export const RunSettings = z.object({
  provider: z.enum(["anthropic", "ollama"]).default("anthropic"),
  model: z.string().max(200).default("").describe("Empty means the provider's default model"),
  headless: z.boolean().default(false),
  tailorCv: z.boolean().default(true),
  /** A system notification when a run is waiting for an answer (logins, CAPTCHAs, submit?). */
  notify: z.boolean().default(true),
});
export type RunSettings = z.infer<typeof RunSettings>;

const opt = (flag: string, on: boolean) => (on ? [flag] : []);
const num = (flag: string, v: number | null) => (v === null ? [] : [flag, String(v)]);
const src = (s: string[]) => (s.length ? ["--sources", s.join(",")] : []);

/** CLI arguments for `node src/cli.ts`, global flags first. */
export function taskArgs(task: TaskSpec, settings: RunSettings): string[] {
  const args = ["--provider", settings.provider];
  if (settings.model.trim()) args.push("--model", settings.model.trim());
  if (settings.headless) args.push("--headless");
  // `browser_install` is the `browser install` subcommand.
  args.push(task.command === "browser_install" ? "browser" : task.command);
  const cvFlag = settings.tailorCv ? "--tailor-cv" : "--no-tailor-cv";
  switch (task.command) {
    case "run":
      args.push(
        ...src(task.sources),
        ...opt("--browser", task.browser),
        "--limit",
        String(task.limit),
      );
      args.push(
        ...opt("--auto", task.auto),
        ...num("--max", task.max),
        ...opt("--no-apply", !task.apply),
        cvFlag,
      );
      break;
    case "profile":
      args.push(...opt("--force", task.force));
      break;
    case "search":
      args.push(
        ...src(task.sources),
        ...opt("--browser", task.browser),
        "--limit",
        String(task.limit),
      );
      break;
    case "match":
      args.push(...num("--max", task.max));
      break;
    case "apply":
      args.push(...opt("--auto", task.auto), ...num("--max", task.max), cvFlag);
      break;
    case "cv":
      args.push(...num("--max", task.max), ...opt("--force", task.force));
      break;
    case "report":
      break;
    case "login":
      args.push(task.site);
      break;
    case "browser_install":
      args.push("install");
      break;
  }
  return args;
}
