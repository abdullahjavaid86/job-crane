import process from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { TaskCommand } from "../src/runner/tasks.ts";

// A file URL: on Windows a drive path (D:\...) is not something import() accepts.
const PROMPT = pathToFileURL(path.join(import.meta.dirname, "..", "src", "prompt.ts")).href;

/** Stand-in bot commands: small Node scripts keyed by the task's command. */
export const FAKE_BOT: Partial<Record<TaskCommand, string>> = {
  report: `console.log("line one"); console.error("WARN on stderr"); console.log("line two");`,
  // The real prompt helper, so the dashboard round trip is tested end to end.
  apply: `import(${JSON.stringify(PROMPT)}).then(async ({ ask }) => {
    console.log("got " + JSON.stringify(await ask("Submit? [y]")));
  });`,
  search: `process.stdout.write("working\\r50%\\r"); setTimeout(() => {}, 60000);`,
  match: `console.log("about to fail"); process.exit(3);`,
  profile: `process.stdout.write("no newline at end");`,
};

export const fakeSpawn = (task: { command: TaskCommand }) => ({
  command: process.execPath,
  args: ["-e", FAKE_BOT[task.command] ?? "process.exit(0)"],
});
