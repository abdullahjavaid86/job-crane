import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Runs the dashboard as a macOS launchd agent: it starts at login, restarts if it crashes, and
 * keeps schedules and runs going with no terminal or browser tab open.
 */
export const SERVICE_NAME = "Jobcrane Node Service";
export const SERVICE_LABEL = "com.jobcrane.node-service";
/** Set in the agent's environment; the dashboard renames its process to it. */
export const PROCESS_TITLE_ENV = "JOBCRANE_PROCESS_TITLE";

export interface ServiceSpec {
  node: string;
  cli: string;
  /** The project folder: .env, cv.pdf, and data/ are found from here. */
  cwd: string;
  port: number;
  logFile: string;
  env: Record<string, string>;
}

interface ServiceStatus {
  installed: boolean;
  running: boolean;
  pid: number | null;
  port: number | null;
  plist: string;
}

export type Exec = (file: string, args: string[]) => { ok: boolean; out: string };

const defaultExec: Exec = (file, args) => {
  try {
    const out = execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, out };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message: string };
    return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}` || e.message };
  }
};

/**
 * The agent's environment. Installed from the desktop app's `jobcrane` command, the service runs the
 * app's binary, which only acts as Node with ELECTRON_RUN_AS_NODE.
 */
export function serviceEnv(
  base: Record<string, string>,
  versions: NodeJS.ProcessVersions,
): Record<string, string> {
  return versions.electron ? { ...base, ELECTRON_RUN_AS_NODE: "1" } : base;
}

/** True when nothing is listening on the port on 127.0.0.1. */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

const xml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!,
  );
const str = (s: string) => `<string>${xml(s)}</string>`;
/** A single-quoted sh word. */
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const BUNDLE_EXECUTABLE = "jobcrane-node-service";
const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** Where the bundle keeps the program launchd runs. */
export const bundleExecutable = (appDir: string) =>
  path.join(appDir, "Contents", "MacOS", BUNDLE_EXECUTABLE);

/**
 * The bundle exists so macOS names the background item "Jobcrane Node Service" (Login Items, the
 * "background item added" notice) instead of "node". Opening the app shows the dashboard.
 */
export function renderInfoPlist(label: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>CFBundleIdentifier</key>${str(label)}
    <key>CFBundleName</key>${str(SERVICE_NAME)}
    <key>CFBundleDisplayName</key>${str(SERVICE_NAME)}
    <key>CFBundleExecutable</key>${str(BUNDLE_EXECUTABLE)}
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>1.0</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>LSUIElement</key><true/>
  </dict>
</plist>
`;
}

/** launchd passes the dashboard arguments; opened by hand (no arguments) it opens the dashboard. */
export function renderLauncher(spec: ServiceSpec): string {
  return `#!/bin/sh
# ${SERVICE_NAME}: runs the Jobcrane dashboard. Written by \`jobcrane service install\`.
if [ "$#" -eq 0 ]; then
  exec /usr/bin/open ${shQuote(`http://127.0.0.1:${spec.port}`)}
fi
exec ${shQuote(spec.node)} ${shQuote(spec.cli)} "$@"
`;
}

export function renderPlist(label: string, spec: ServiceSpec, executable: string): string {
  const args = [executable, "dashboard", "--port", String(spec.port)];
  const env = Object.entries({ ...spec.env, [PROCESS_TITLE_ENV]: SERVICE_NAME })
    .map(([k, v]) => `\n      <key>${xml(k)}</key>${str(v)}`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <!-- ${xml(SERVICE_NAME)}: the Jobcrane dashboard, kept running in the background. -->
  <dict>
    <key>Label</key>${str(label)}
    <key>AssociatedBundleIdentifiers</key>
    <array>
      ${str(label)}
    </array>
    <key>ProgramArguments</key>
    <array>${args.map((a) => `\n      ${str(a)}`).join("")}
    </array>
    <key>WorkingDirectory</key>${str(spec.cwd)}
    <key>EnvironmentVariables</key>
    <dict>${env}
    </dict>
    <key>RunAtLoad</key><true/>
    <!-- Restart after a crash, but stay stopped after a clean shutdown. -->
    <key>KeepAlive</key>
    <dict>
      <key>SuccessfulExit</key><false/>
    </dict>
    <key>ThrottleInterval</key><integer>30</integer>
    <key>StandardOutPath</key>${str(spec.logFile)}
    <key>StandardErrorPath</key>${str(spec.logFile)}
  </dict>
</plist>
`;
}

export class LaunchdService {
  readonly label: string;
  readonly plist: string;
  readonly appDir: string;
  private readonly domain: string;
  private readonly exec: Exec;
  private readonly isPortFree: (port: number) => Promise<boolean>;
  private readonly retryDelayMs: number;

  constructor(opts: {
    home: string;
    uid: number;
    label?: string;
    /** Default: ~/Applications/Jobcrane Node Service.app */
    appDir?: string;
    exec?: Exec;
    portFree?: (port: number) => Promise<boolean>;
    retryDelayMs?: number;
  }) {
    this.label = opts.label ?? SERVICE_LABEL;
    this.plist = path.join(opts.home, "Library", "LaunchAgents", `${this.label}.plist`);
    this.appDir = opts.appDir ?? path.join(opts.home, "Applications", `${SERVICE_NAME}.app`);
    this.domain = `gui/${opts.uid}`;
    this.exec = opts.exec ?? defaultExec;
    this.isPortFree = opts.portFree ?? portFree;
    this.retryDelayMs = opts.retryDelayMs ?? 500;
  }

  /** Write the agent and (re)start it. Replaces an existing install, e.g. to change the port. */
  async install(spec: ServiceSpec): Promise<void> {
    this.stop();
    if (!(await this.waitForPort(spec.port)))
      throw new Error(
        `Port ${spec.port} is in use. Stop the dashboard running in your terminal (Ctrl+C) or pick another port with --port.`,
      );
    fs.mkdirSync(path.dirname(this.plist), { recursive: true });
    fs.mkdirSync(path.dirname(spec.logFile), { recursive: true });
    this.writeBundle(spec);
    fs.writeFileSync(this.plist, renderPlist(this.label, spec, bundleExecutable(this.appDir)));
    // launchd can refuse a bootstrap while the previous instance is still being torn down.
    let last = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = this.exec("launchctl", ["bootstrap", this.domain, this.plist]);
      if (r.ok) return;
      last = r.out.trim();
      await sleep(this.retryDelayMs);
    }
    throw new Error(`launchctl could not start ${SERVICE_NAME}: ${last}`);
  }

  /** Stop and remove the agent and its app bundle. Returns false when it was not installed. */
  uninstall(): boolean {
    const existed = fs.existsSync(this.plist);
    this.stop();
    if (existed) fs.rmSync(this.plist);
    if (this.ownsBundle()) {
      this.exec(LSREGISTER, ["-u", this.appDir]);
      fs.rmSync(this.appDir, { recursive: true });
    }
    return existed;
  }

  private writeBundle(spec: ServiceSpec): void {
    if (fs.existsSync(this.appDir) && !this.ownsBundle())
      throw new Error(`${this.appDir} exists and is not ${SERVICE_NAME}; move it out of the way.`);
    const exe = bundleExecutable(this.appDir);
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(path.join(this.appDir, "Contents", "Info.plist"), renderInfoPlist(this.label));
    fs.writeFileSync(exe, renderLauncher(spec), { mode: 0o755 });
    fs.chmodSync(exe, 0o755);
    // Registering lets Login Items find the bundle's name right away; harmless if it fails.
    this.exec(LSREGISTER, ["-f", this.appDir]);
  }

  /** Only a bundle this service wrote (same identifier) is ever replaced or deleted. */
  private ownsBundle(): boolean {
    const info = path.join(this.appDir, "Contents", "Info.plist");
    return (
      fs.existsSync(info) &&
      fs.readFileSync(info, "utf8").includes(`<key>CFBundleIdentifier</key>${str(this.label)}`)
    );
  }

  status(): ServiceStatus {
    const installed = fs.existsSync(this.plist);
    const port = installed
      ? Number(
          /<string>--port<\/string>\s*<string>(\d+)<\/string>/.exec(
            fs.readFileSync(this.plist, "utf8"),
          )?.[1] ?? Number.NaN,
        )
      : Number.NaN;
    const r = this.exec("launchctl", ["print", `${this.domain}/${this.label}`]);
    const pid = r.ok ? /^\s*pid = (\d+)/m.exec(r.out)?.[1] : undefined;
    return {
      installed,
      running: r.ok && /^\s*state = running/m.test(r.out),
      pid: pid ? Number(pid) : null,
      port: Number.isNaN(port) ? null : port,
      plist: this.plist,
    };
  }

  /** Stopping a service that is not loaded is not an error. */
  private stop(): void {
    this.exec("launchctl", ["bootout", `${this.domain}/${this.label}`]);
  }

  private async waitForPort(port: number): Promise<boolean> {
    // The old instance stops its active run before it lets go of the port.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await this.isPortFree(port)) return true;
      await sleep(this.retryDelayMs);
    }
    return false;
  }
}
