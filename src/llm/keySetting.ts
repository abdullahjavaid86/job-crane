import process from "node:process";
import { z } from "zod";
import { maskSecret, mergeSecret, SecretPatch } from "../sources/settings.ts";

/** LLM keys saved from Settings → API keys. Stored in ControlStore under `llm`. */
export const LlmSettings = z.object({ anthropicApiKey: z.string().trim().max(200).default("") });
export type LlmSettings = z.infer<typeof LlmSettings>;

const LlmPatch = z.object({ anthropicApiKey: SecretPatch }).strict();

/** Merges a dashboard patch: a new key, `null` to remove it, absent to keep it. Throws a ZodError. */
export function applyLlmPatch(current: LlmSettings, raw: unknown): LlmSettings {
  const p = LlmPatch.parse(raw);
  return LlmSettings.parse({
    anthropicApiKey: mergeSecret(p.anthropicApiKey, current.anthropicApiKey),
  });
}

export const maskLlmSettings = (s: LlmSettings) => ({
  anthropicApiKey: maskSecret(s.anthropicApiKey),
});

/** Marks a key this module put in the environment, as opposed to one from the shell or `.env`. */
const FROM_SETTINGS = "JOBCRANE_KEY_FROM_SETTINGS";

/**
 * The saved key fills `ANTHROPIC_API_KEY` only when nothing else set it: a key in the shell or
 * `.env` is a deliberate choice for that terminal and wins. A key this function set earlier is
 * refreshed, because runs inherit the dashboard's environment from when it started.
 */
export function applyStoredKey(
  env: NodeJS.ProcessEnv = process.env,
  control: { getLlmSettings(): LlmSettings },
): void {
  if (env.ANTHROPIC_API_KEY && env[FROM_SETTINGS] !== "1") return;
  const key = control.getLlmSettings().anthropicApiKey;
  if (key) {
    env.ANTHROPIC_API_KEY = key;
    env[FROM_SETTINGS] = "1";
  } else {
    delete env.ANTHROPIC_API_KEY;
    delete env[FROM_SETTINGS];
  }
}

/**
 * A run inherits the dashboard's environment, including a key the dashboard took from Settings.
 * Forgetting it first lets this process's own `.env` win, then Settings fills in again.
 */
export function forgetInheritedKey(env: NodeJS.ProcessEnv = process.env): void {
  if (env[FROM_SETTINGS] !== "1") return;
  delete env.ANTHROPIC_API_KEY;
  delete env[FROM_SETTINGS];
}
