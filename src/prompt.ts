import { once } from "node:events";
import process from "node:process";
import { createInterface } from "node:readline";

/** Marks a question on stdout for the dashboard (see runner/runs.ts). */
export const ASK_PREFIX = "@@ask ";

/** Set by the dashboard when it launches a run whose questions it will answer. */
const viaDashboard = () => process.env.JOBCRANE_IPC === "1";

/** Whether anyone can answer a question: a terminal, or the dashboard that launched this run. */
export function canAsk(): boolean {
  return process.stdin.isTTY === true || viaDashboard();
}

/** The dashboard's stdin is a pipe; `ref`/`unref` decide whether it keeps the process alive. */
type Pipe = { ref?: () => void; unref?: () => void };

/** One line of input, trimmed and lower-cased; from the terminal or from the dashboard. */
export async function ask(question: string): Promise<string> {
  const dashboard = viaDashboard();
  // Hold the pipe open only while waiting, or the bot would never exit after its last answer.
  if (dashboard) (process.stdin as unknown as Pipe).ref?.();
  const rl = createInterface({
    input: process.stdin,
    ...(dashboard ? { terminal: false } : { output: process.stdout }),
  });
  try {
    if (dashboard) {
      process.stdout.write(`${ASK_PREFIX}${JSON.stringify({ question: question.trim() })}\n`);
    } else {
      rl.setPrompt(question);
      rl.prompt();
    }
    const [line] = (await once(rl, "line")) as [string];
    return line.trim().toLowerCase();
  } finally {
    rl.close();
    if (dashboard) (process.stdin as unknown as Pipe).unref?.();
  }
}
