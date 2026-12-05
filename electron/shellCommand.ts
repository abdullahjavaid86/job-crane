import path from "node:path";
import { appleScriptString } from "../src/notify.ts";

/** What the `jobcrane` command runs: the app's binary acting as Node, on the app's CLI and home. */
export interface CommandTarget {
  exe: string;
  cli: string;
  home: string;
}

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** macOS and Linux. A JOBCRANE_HOME already set (another data folder) wins over the app's. */
export function shellScript(t: CommandTarget): string {
  return `#!/bin/sh
# The jobcrane command, installed by the Jobcrane app. Runs the app's own copy of the bot.
export ELECTRON_RUN_AS_NODE=1
if [ -z "\${JOBCRANE_HOME:-}" ]; then JOBCRANE_HOME=${sh(t.home)}; fi
export JOBCRANE_HOME
exec ${sh(t.exe)} ${sh(t.cli)} "$@"
`;
}

/** In a .cmd file `%` starts a variable; `%%` is a literal percent sign. */
const cmdLiteral = (s: string) => s.replace(/%/g, "%%");

/**
 * Windows. Switches the console to UTF-8 so accented paths work, and switches it back after:
 * the code page outlives the script otherwise.
 */
export function cmdScript(t: CommandTarget): string {
  return [
    "@echo off",
    "rem The jobcrane command, installed by the Jobcrane app. Runs the app's own copy of the bot.",
    "setlocal",
    'for /f "tokens=2 delims=:." %%a in (\'chcp\') do set "JOBCRANE_OLDCP=%%a"',
    "chcp 65001 >nul",
    'set "ELECTRON_RUN_AS_NODE=1"',
    `if not defined JOBCRANE_HOME set "JOBCRANE_HOME=${cmdLiteral(t.home)}"`,
    `"${cmdLiteral(t.exe)}" "${cmdLiteral(t.cli)}" %*`,
    'set "JOBCRANE_EXIT=%ERRORLEVEL%"',
    "chcp %JOBCRANE_OLDCP% >nul",
    "exit /b %JOBCRANE_EXIT%",
    "",
  ].join("\r\n");
}

/**
 * Adds $env:JOBCRANE_BIN to the user's PATH once. It reads the raw registry value, so entries like
 * %USERPROFILE%\... stay unexpanded, and writes it back as an expandable string. Any error stops
 * it before the write. Changing a user variable through .NET tells open programs to reload.
 */
export function pathScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$bin = $env:JOBCRANE_BIN",
    "$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
    "$raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
    "$parts = @($raw -split ';' | Where-Object { $_ -ne '' })",
    "if (@($parts | Where-Object { $_.TrimEnd('\\') -ieq $bin.TrimEnd('\\') }).Count -gt 0) { 'present'; exit 0 }",
    "$key.SetValue('Path', (@($parts) + $bin) -join ';', [Microsoft.Win32.RegistryValueKind]::ExpandString)",
    "[Environment]::SetEnvironmentVariable('JOBCRANE_PATH_REFRESH', '1', 'User')",
    "[Environment]::SetEnvironmentVariable('JOBCRANE_PATH_REFRESH', $null, 'User')",
    "'added'",
  ].join("\n");
}

export interface InstallDeps {
  home: string;
  pathEnv: string;
  localAppData?: string;
  /** Set when the app runs as an AppImage (its path); the install would point at a temp mount. */
  appImage?: string;
  tmpDir: string;
  target: CommandTarget;
  writeFile(file: string, text: string, mode: number): void;
  removeFile(file: string): void;
  run(
    file: string,
    args: string[],
    env?: Record<string, string>,
  ): Promise<{ ok: boolean; out: string }>;
}

export type InstallResult = { path: string; note?: string } | { error: string };

/** Installs the `jobcrane` command so any terminal can run the app's bot. */
export async function installCommand(
  platform: NodeJS.Platform,
  deps: InstallDeps,
): Promise<InstallResult> {
  if (platform === "darwin") {
    // Unsigned apps run from the disk image, or from a random copy until moved: a command pointing
    // there would break as soon as the image is ejected.
    if (deps.target.exe.startsWith("/Volumes/") || deps.target.exe.includes("/AppTranslocation/"))
      return { error: "Move Jobcrane to your Applications folder first, then open it from there." };
    const dest = "/usr/local/bin/jobcrane";
    const tmp = path.join(deps.tmpDir, `jobcrane-command-${Date.now()}`);
    deps.writeFile(tmp, shellScript(deps.target), 0o755);
    try {
      const command = `mkdir -p /usr/local/bin && cp ${sh(tmp)} ${dest} && chmod 755 ${dest}`;
      const r = await deps.run("osascript", [
        "-e",
        `do shell script ${appleScriptString(command)} with administrator privileges`,
      ]);
      if (r.ok) return { path: dest };
      return r.out.includes("-128")
        ? { error: "Cancelled; nothing was installed." }
        : { error: `Could not install the command: ${r.out.trim()}` };
    } finally {
      deps.removeFile(tmp);
    }
  }
  if (platform === "win32") {
    const bin = path.win32.join(deps.localAppData ?? deps.home, "Jobcrane", "bin");
    const dest = path.win32.join(bin, "jobcrane.cmd");
    deps.writeFile(dest, cmdScript(deps.target), 0o644);
    const r = await deps.run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", pathScript()],
      { JOBCRANE_BIN: bin },
    );
    if (!r.ok) return { error: `Could not add ${bin} to your PATH: ${r.out.trim()}` };
    return { path: dest, note: "Open a new terminal to use it." };
  }
  if (deps.appImage)
    return {
      error:
        "The jobcrane command needs the .deb version of Jobcrane: an AppImage runs from a temporary folder that changes every time it starts.",
    };
  const bin = path.posix.join(deps.home, ".local", "bin");
  const dest = path.posix.join(bin, "jobcrane");
  deps.writeFile(dest, shellScript(deps.target), 0o755);
  const onPath = deps.pathEnv.split(":").includes(bin);
  return onPath ? { path: dest } : { path: dest, note: "Add ~/.local/bin to your PATH to use it." };
}
