import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  cmdScript,
  installCommand,
  pathScript,
  shellScript,
  type InstallDeps,
} from "../electron/shellCommand.ts";
import { serviceEnv } from "../src/service.ts";

const target = {
  exe: "/Apps/Jobcrane é/Jobcrane",
  cli: "/Apps/Jobcrane é/Resources/app.asar/dist/src/cli.js",
  home: "/Users/José Ñ/Library/Application Support/Jobcrane",
};

// The sh script is for macOS and Linux; Windows gets jobcrane.cmd (cmdScript, below).
describe.skipIf(process.platform === "win32")("shellScript", () => {
  it("runs the app's CLI as Node with the app's home, passing arguments through", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-sh-"));
    try {
      // A stand-in "app binary" that prints what it was given.
      const exe = path.join(dir, "Jobcrane é");
      fs.writeFileSync(
        exe,
        '#!/bin/sh\nprintf "%s|" "$ELECTRON_RUN_AS_NODE" "$JOBCRANE_HOME" "$@"\n',
        { mode: 0o755 },
      );
      const script = path.join(dir, "jobcrane");
      const env = { PATH: process.env.PATH ?? "" };
      const run = (t: typeof target, extra: Record<string, string> = {}) => {
        fs.writeFileSync(script, shellScript(t), { mode: 0o755 });
        return execFileSync(script, ["report", "it's a test"], {
          env: { ...env, ...extra },
          encoding: "utf8",
        });
      };
      expect(run({ ...target, exe })).toBe(`1|${target.home}|${target.cli}|report|it's a test|`);
      // A JOBCRANE_HOME already set (another data folder) wins.
      expect(run({ ...target, exe }, { JOBCRANE_HOME: "/mine" })).toBe(
        `1|/mine|${target.cli}|report|it's a test|`,
      );
      // Characters the shell treats specially stay literal.
      const odd = "/Users/x/{weird} $HOME `x` 'q' \"d\"";
      expect(run({ ...target, exe, home: odd })).toBe(`1|${odd}|${target.cli}|report|it's a test|`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("cmdScript (Windows)", () => {
  const t = {
    exe: "C:\\Users\\José Ñ\\AppData\\Local\\Programs\\Jobcrane\\Jobcrane.exe",
    cli: "C:\\Users\\José Ñ\\AppData\\Local\\Programs\\Jobcrane\\resources\\app.asar\\dist\\src\\cli.js",
    home: "C:\\Users\\José Ñ\\100% done\\Jobcrane",
  };
  it("switches to UTF-8 for accented paths and restores the console's code page after", () => {
    const lines = cmdScript(t).split("\r\n");
    expect(lines[0]).toBe("@echo off");
    const save = lines.findIndex((l) => l.includes("JOBCRANE_OLDCP=%%a"));
    const switchTo = lines.indexOf("chcp 65001 >nul");
    const restore = lines.findIndex((l) => l.startsWith("chcp %JOBCRANE_OLDCP%"));
    expect(save).toBeGreaterThan(-1);
    expect(save).toBeLessThan(switchTo);
    expect(restore).toBeGreaterThan(switchTo);
    expect(lines).toContain("exit /b %JOBCRANE_EXIT%");
  });
  it("keeps a JOBCRANE_HOME that is set, passes arguments, and escapes % in paths", () => {
    const s = cmdScript(t);
    expect(s).toContain('set "ELECTRON_RUN_AS_NODE=1"');
    expect(s).toContain(
      'if not defined JOBCRANE_HOME set "JOBCRANE_HOME=C:\\Users\\José Ñ\\100%% done\\Jobcrane"',
    );
    expect(s).toContain(`"${t.exe}" "${t.cli}" %*`);
  });
});

describe("pathScript (Windows)", () => {
  const ps = pathScript();
  it("reads the raw PATH (no expansion) and writes it back as an expandable string", () => {
    expect(ps).toContain("DoNotExpandEnvironmentNames");
    expect(ps).toContain("[Microsoft.Win32.RegistryValueKind]::ExpandString");
    expect(ps).not.toContain("GetEnvironmentVariable('Path'");
  });
  it("takes the folder from an environment variable, compares case-insensitively, adds it once", () => {
    expect(ps).toContain("$env:JOBCRANE_BIN");
    expect(ps).toContain("-ieq");
    expect(ps).toMatch(/'present'[\s\S]*exit 0/);
  });
  it("stops on any error before writing, prints UTF-8, and tells open programs", () => {
    expect(ps.startsWith("$ErrorActionPreference = 'Stop'")).toBe(true);
    expect(ps).toContain("[Console]::OutputEncoding = [Text.Encoding]::UTF8");
    expect(ps).toContain("SetEnvironmentVariable('JOBCRANE_PATH_REFRESH'");
  });
});

type FakeDeps = InstallDeps & {
  written: Record<string, string>;
  ran: string[][];
  envs: Array<Record<string, string> | undefined>;
  removed: string[];
};

function deps(over: Partial<InstallDeps> = {}): FakeDeps {
  const written: Record<string, string> = {};
  const ran: string[][] = [];
  const envs: Array<Record<string, string> | undefined> = [];
  const removed: string[] = [];
  return {
    written,
    ran,
    envs,
    removed,
    home: "/Users/ada",
    pathEnv: "/usr/bin:/Users/ada/.local/bin",
    target,
    tmpDir: "/tmp",
    writeFile: (p, text) => {
      written[p] = text;
    },
    removeFile: (p) => removed.push(p),
    run: async (file, args, env) => {
      ran.push([file, ...args]);
      envs.push(env);
      return { ok: true, out: "added" };
    },
    ...over,
  };
}

describe("installCommand", () => {
  it("macOS: installs /usr/local/bin/jobcrane through one administrator prompt", async () => {
    const d = deps();
    expect(await installCommand("darwin", d)).toEqual({ path: "/usr/local/bin/jobcrane" });
    expect(d.ran).toHaveLength(1);
    expect(d.ran[0]![0]).toBe("osascript");
    expect(d.ran[0]!.join(" ")).toContain("with administrator privileges");
    const [tmp] = Object.keys(d.written);
    expect(d.written[tmp!]).toBe(shellScript(target));
    expect(d.removed).toEqual([tmp]);
  });
  it("macOS: a cancelled prompt installs nothing, says so, and cleans up", async () => {
    const d = deps({
      run: async () => ({ ok: false, out: "execution error: User canceled. (-128)" }),
    });
    expect(await installCommand("darwin", d)).toEqual({
      error: "Cancelled; nothing was installed.",
    });
    expect(d.removed).toHaveLength(1);
  });
  it("macOS: refuses while the app runs from the disk image or a temporary copy", async () => {
    for (const exe of [
      "/Volumes/Jobcrane 0.1.0/Jobcrane.app/Contents/MacOS/Jobcrane",
      "/private/var/folders/x/AppTranslocation/y/d/Jobcrane.app/Contents/MacOS/Jobcrane",
    ]) {
      const d = deps({ target: { ...target, exe } });
      expect(await installCommand("darwin", d)).toEqual({
        error: "Move Jobcrane to your Applications folder first, then open it from there.",
      });
      expect(d.ran).toEqual([]);
    }
  });
  it("Linux: writes ~/.local/bin/jobcrane and warns when that folder is not on PATH", async () => {
    const d = deps();
    expect(await installCommand("linux", d)).toEqual({ path: "/Users/ada/.local/bin/jobcrane" });
    expect(d.written["/Users/ada/.local/bin/jobcrane"]).toBe(shellScript(target));
    expect(await installCommand("linux", deps({ pathEnv: "/usr/bin" }))).toEqual({
      path: "/Users/ada/.local/bin/jobcrane",
      note: "Add ~/.local/bin to your PATH to use it.",
    });
  });
  it("Linux AppImage: refuses, since the app runs from a folder that changes every launch", async () => {
    const d = deps({ appImage: "/home/ada/Jobcrane.AppImage" });
    expect(await installCommand("linux", d)).toEqual({
      error:
        "The jobcrane command needs the .deb version of Jobcrane: an AppImage runs from a temporary folder that changes every time it starts.",
    });
    expect(d.written).toEqual({});
  });
  it("Windows: writes jobcrane.cmd and adds its folder to PATH through one script", async () => {
    const d = deps({ home: "C:\\Users\\ada", localAppData: "C:\\Users\\José\\AppData\\Local" });
    const bin = path.win32.join("C:\\Users\\José\\AppData\\Local", "Jobcrane", "bin");
    expect(await installCommand("win32", d)).toEqual({
      path: path.win32.join(bin, "jobcrane.cmd"),
      note: "Open a new terminal to use it.",
    });
    expect(d.ran).toHaveLength(1);
    expect(d.ran[0]!.slice(0, 2)).toEqual(["powershell.exe", "-NoProfile"]);
    expect(d.ran[0]!.at(-1)).toBe(pathScript());
    // The folder travels in an environment variable, never inside the script text.
    expect(d.envs[0]).toMatchObject({ JOBCRANE_BIN: bin });
  });
  it("Windows: a failed PATH update is reported, and nothing claims success", async () => {
    const d = deps({
      localAppData: "C:\\Users\\ada\\AppData\\Local",
      run: async () => ({ ok: false, out: "Access is denied." }),
    });
    const result = await installCommand("win32", d);
    expect(result).toMatchObject({ error: expect.stringContaining("Access is denied.") });
  });
});

describe("serviceEnv", () => {
  it("makes the app binary act as Node when the service runs it", () => {
    const base = { PATH: "/usr/bin" };
    expect(serviceEnv(base, { ...process.versions, electron: "45.4.1" })).toEqual({
      PATH: "/usr/bin",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(
      serviceEnv(base, {
        ...process.versions,
        electron: undefined,
      } as unknown as NodeJS.ProcessVersions),
    ).toEqual(base);
  });
});
