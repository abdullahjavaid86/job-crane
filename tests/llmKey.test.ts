import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyLlmPatch,
  applyStoredKey,
  forgetInheritedKey,
  maskLlmSettings,
} from "../src/llm/keySetting.ts";
import { ControlStore } from "../src/store/control.ts";

const KEY = "sk-ant-api03-abcdefghijklmnop-WXYZ";

let dir: string;
let control: ControlStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-llm-"));
  control = new ControlStore(dir);
});
afterEach(() => {
  control.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("LLM key setting", () => {
  it("starts empty and stores a key", () => {
    expect(control.getLlmSettings()).toEqual({ anthropicApiKey: "" });
    control.setLlmSettings(applyLlmPatch(control.getLlmSettings(), { anthropicApiKey: KEY }));
    expect(control.getLlmSettings().anthropicApiKey).toBe(KEY);
  });
  it("keeps the key when the field is absent and clears it on null", () => {
    const saved = applyLlmPatch({ anthropicApiKey: "" }, { anthropicApiKey: KEY });
    expect(applyLlmPatch(saved, {})).toEqual(saved);
    expect(applyLlmPatch(saved, { anthropicApiKey: null })).toEqual({ anthropicApiKey: "" });
  });
  it("trims pasted whitespace and refuses a non-string", () => {
    expect(applyLlmPatch({ anthropicApiKey: "" }, { anthropicApiKey: `  ${KEY}\n` })).toEqual({
      anthropicApiKey: KEY,
    });
    expect(() => applyLlmPatch({ anthropicApiKey: "" }, { anthropicApiKey: 42 })).toThrow();
  });
  it("masks the key for the page", () => {
    const masked = maskLlmSettings({ anthropicApiKey: KEY });
    expect(masked).toEqual({ anthropicApiKey: { set: true, last4: "WXYZ" } });
    expect(JSON.stringify(masked)).not.toContain("abcdefgh");
  });
  it("falls back to empty on a corrupt stored value", () => {
    (control as unknown as { writeJson(k: string, v: unknown): void }).writeJson("llm", {
      anthropicApiKey: 7,
    });
    expect(control.getLlmSettings()).toEqual({ anthropicApiKey: "" });
  });
});

describe("applyStoredKey", () => {
  it("fills ANTHROPIC_API_KEY from the setting when unset", () => {
    control.setLlmSettings({ anthropicApiKey: KEY });
    const env: NodeJS.ProcessEnv = {};
    applyStoredKey(env, control);
    expect(env.ANTHROPIC_API_KEY).toBe(KEY);
  });
  it("never overrides a key from the environment or .env", () => {
    control.setLlmSettings({ anthropicApiKey: KEY });
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "from-env" };
    applyStoredKey(env, control);
    expect(env.ANTHROPIC_API_KEY).toBe("from-env");
  });
  it("refreshes a key it set earlier, so runs see a key changed after the dashboard started", () => {
    control.setLlmSettings({ anthropicApiKey: KEY });
    const env: NodeJS.ProcessEnv = {};
    applyStoredKey(env, control);
    control.setLlmSettings({ anthropicApiKey: `${KEY}-new` });
    const child: NodeJS.ProcessEnv = { ...env };
    applyStoredKey(child, control);
    expect(child.ANTHROPIC_API_KEY).toBe(`${KEY}-new`);
    control.setLlmSettings({ anthropicApiKey: "" });
    const later: NodeJS.ProcessEnv = { ...child };
    applyStoredKey(later, control);
    expect(later.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("leaves the environment alone when no key is saved", () => {
    const env: NodeJS.ProcessEnv = {};
    applyStoredKey(env, control);
    expect("ANTHROPIC_API_KEY" in env).toBe(false);
  });
});

describe("forgetInheritedKey", () => {
  it("drops a key a parent process copied from Settings, so .env can win in this process", () => {
    const env: NodeJS.ProcessEnv = {
      ANTHROPIC_API_KEY: "from-settings",
      JOBCRANE_KEY_FROM_SETTINGS: "1",
    };
    forgetInheritedKey(env);
    expect(env).toEqual({});
  });
  it("keeps a key from the shell", () => {
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "from-shell" };
    forgetInheritedKey(env);
    expect(env).toEqual({ ANTHROPIC_API_KEY: "from-shell" });
  });
});

function withoutDataDir(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.JOBCRANE_DATA_DIR;
  return env;
}

describe("the CLI and the data folder", () => {
  it("does not create a database just to print help", async () => {
    const { execFileSync } = await import("node:child_process");
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-help-"));
    try {
      execFileSync(
        process.execPath,
        [path.join(import.meta.dirname, "..", "src", "cli.ts"), "--help"],
        {
          env: { ...withoutDataDir(), JOBCRANE_HOME: home },
          encoding: "utf8",
        },
      );
      expect(fs.readdirSync(home)).toEqual([]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
