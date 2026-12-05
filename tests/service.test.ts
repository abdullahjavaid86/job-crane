import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bundleExecutable,
  LaunchdService,
  portFree,
  renderLauncher,
  renderPlist,
  SERVICE_LABEL,
  type Exec,
  type ServiceSpec,
} from "../src/service.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "jobcrane-svc-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const spec = (home: string, over: Partial<ServiceSpec> = {}): ServiceSpec => ({
  node: "/usr/local/bin/node",
  cli: "/work/bot/src/cli.ts",
  cwd: "/work/bot",
  port: 4310,
  logFile: path.join(home, "data", "logs", "dashboard.log"),
  env: { PATH: "/usr/bin:/bin" },
  ...over,
});

/** A fake launchctl: records calls and answers from a queue of results per subcommand. */
function fakeLaunchctl(answers: Record<string, Array<{ ok: boolean; out: string }>> = {}) {
  const calls: string[][] = [];
  const exec: Exec = (file, args) => {
    calls.push([file, ...args]);
    return answers[args[0]!]?.shift() ?? { ok: true, out: "" };
  };
  return { calls, exec };
}

const service = (home: string, exec: Exec, free = async () => true) =>
  new LaunchdService({ home, uid: 501, exec, portFree: free, retryDelayMs: 1 });

describe("renderPlist", () => {
  it("runs the dashboard on the given port from the project folder", () => {
    const xml = renderPlist(SERVICE_LABEL, spec("/h"), "/h/App.app/Contents/MacOS/run");
    expect(xml).toContain("<key>Label</key><string>com.jobcrane.node-service</string>");
    expect(xml).toMatch(
      /<key>AssociatedBundleIdentifiers<\/key>\s*<array>\s*<string>com.jobcrane.node-service<\/string>/,
    );
    expect(xml).toContain("<!-- Jobcrane Node Service:");
    expect(xml).toMatch(
      /<key>JOBCRANE_PROCESS_TITLE<\/key><string>Jobcrane Node Service<\/string>/,
    );
    expect(xml).toMatch(
      /<string>\/h\/App.app\/Contents\/MacOS\/run<\/string>\s*<string>dashboard<\/string>\s*<string>--port<\/string>\s*<string>4310<\/string>/,
    );
    expect(xml).toContain("<key>WorkingDirectory</key><string>/work/bot</string>");
    expect(xml).toContain("<key>SuccessfulExit</key><false/>");
    expect(xml).toContain("<key>RunAtLoad</key><true/>");
  });
  it("escapes paths and values so they cannot break the XML", () => {
    const xml = renderPlist(
      "x",
      spec("/h", { cwd: "/a&b/<c>", env: { NOTE: `"q" & 'a'` } }),
      "/h/run",
    );
    expect(xml).toContain("<string>/a&amp;b/&lt;c&gt;</string>");
    expect(xml).toContain("<string>&quot;q&quot; &amp; &apos;a&apos;</string>");
    expect(xml).not.toContain("<c>");
  });
});

// launchd and its sh launcher exist only on macOS-like systems; nothing here runs on Windows.
describe.skipIf(process.platform === "win32")("LaunchdService", () => {
  it("installs: stops any old copy, writes the agent, and starts it", async () => {
    const home = tmp();
    const { calls, exec } = fakeLaunchctl();
    const svc = service(home, exec);
    await svc.install(spec(home));
    expect(svc.plist).toBe(path.join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`));
    expect(fs.readFileSync(svc.plist, "utf8")).toContain("<string>4310</string>");
    expect(fs.existsSync(path.join(home, "data", "logs"))).toBe(true);
    expect(calls.map((c) => c.with(0, path.basename(c[0]!)))).toEqual([
      ["launchctl", "bootout", `gui/501/${SERVICE_LABEL}`],
      ["lsregister", "-f", svc.appDir],
      ["launchctl", "bootstrap", "gui/501", svc.plist],
    ]);
  });
  it("installs an app bundle named Jobcrane Node Service that launchd runs", async () => {
    const home = tmp();
    const svc = service(home, fakeLaunchctl().exec);
    await svc.install(spec(home));
    expect(svc.appDir).toBe(path.join(home, "Applications", "Jobcrane Node Service.app"));
    const info = fs.readFileSync(path.join(svc.appDir, "Contents", "Info.plist"), "utf8");
    expect(info).toContain(
      "<key>CFBundleIdentifier</key><string>com.jobcrane.node-service</string>",
    );
    expect(info).toContain("<key>CFBundleName</key><string>Jobcrane Node Service</string>");
    const exe = bundleExecutable(svc.appDir);
    expect(fs.statSync(exe).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(svc.plist, "utf8")).toContain(`<string>${exe}</string>`);
  });
  it("refuses to overwrite an app at that path that it did not write", async () => {
    const home = tmp();
    const svc = service(home, fakeLaunchctl().exec);
    fs.mkdirSync(path.join(svc.appDir, "Contents"), { recursive: true });
    fs.writeFileSync(path.join(svc.appDir, "Contents", "Info.plist"), "someone else's app");
    await expect(svc.install(spec(home))).rejects.toThrow(/is not Jobcrane Node Service/);
    svc.uninstall();
    expect(fs.existsSync(svc.appDir)).toBe(true);
  });
  it("retries a bootstrap launchd refuses while the old copy shuts down", async () => {
    const home = tmp();
    const busy = { ok: false, out: "Bootstrap failed: 5: Input/output error" };
    const { calls, exec } = fakeLaunchctl({ bootstrap: [busy, busy] });
    await service(home, exec).install(spec(home));
    expect(calls.filter((c) => c[1] === "bootstrap")).toHaveLength(3);
  });
  it("reports launchctl's error when it never starts", async () => {
    const home = tmp();
    const fail = { ok: false, out: "Bootstrap failed: 37: Operation already in progress\n" };
    const { exec } = fakeLaunchctl({ bootstrap: Array.from({ length: 5 }, () => ({ ...fail })) });
    await expect(service(home, exec).install(spec(home))).rejects.toThrow(
      "launchctl could not start Jobcrane Node Service: Bootstrap failed: 37: Operation already in progress",
    );
  });
  it("refuses a port another program holds, without writing the agent", async () => {
    const home = tmp();
    const { calls, exec } = fakeLaunchctl();
    const svc = service(home, exec, async () => false);
    await expect(svc.install(spec(home))).rejects.toThrow(/Port 4310 is in use/);
    expect(fs.existsSync(svc.plist)).toBe(false);
    expect(calls.some((c) => c[1] === "bootstrap")).toBe(false);
  });
  it("waits for the old copy to free the port", async () => {
    const home = tmp();
    const { exec } = fakeLaunchctl();
    let checks = 0;
    await service(home, exec, async () => ++checks >= 3).install(spec(home));
    expect(checks).toBe(3);
  });
  it("reads status from launchctl print and the port from the agent", async () => {
    const home = tmp();
    const printed = "gui/501/com.jobcrane.node-service = {\n\tstate = running\n\tpid = 4242\n}";
    const { exec } = fakeLaunchctl({ print: [{ ok: true, out: printed }] });
    const svc = service(home, exec);
    await svc.install(spec(home, { port: 4555 }));
    expect(svc.status()).toMatchObject({ installed: true, running: true, pid: 4242, port: 4555 });
  });
  it("reports an installed agent that is not running", async () => {
    const home = tmp();
    const printed = "gui/501/com.jobcrane.node-service = {\n\tstate = not running\n}";
    const { exec } = fakeLaunchctl({ print: [{ ok: true, out: printed }] });
    const svc = service(home, exec);
    await svc.install(spec(home));
    expect(svc.status()).toMatchObject({ installed: true, running: false, pid: null });
  });
  it("reports not installed when there is no agent and launchd does not know it", () => {
    const { exec } = fakeLaunchctl({ print: [{ ok: false, out: "Could not find service" }] });
    expect(service(tmp(), exec).status()).toMatchObject({
      installed: false,
      running: false,
      pid: null,
      port: null,
    });
  });
  it("uninstalls: stops it and removes the agent; a second uninstall is a no-op", async () => {
    const home = tmp();
    const { calls, exec } = fakeLaunchctl();
    const svc = service(home, exec);
    await svc.install(spec(home));
    expect(svc.uninstall()).toBe(true);
    expect(fs.existsSync(svc.plist)).toBe(false);
    expect(fs.existsSync(svc.appDir)).toBe(false);
    expect(calls.some((c) => c[1] === "bootout" && c.at(-1) === `gui/501/${SERVICE_LABEL}`)).toBe(
      true,
    );
    expect(svc.uninstall()).toBe(false);
  });
});

describe("portFree", () => {
  it("sees a port that is taken and one that is free", async () => {
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as net.AddressInfo).port;
    expect(await portFree(port)).toBe(false);
    await new Promise<void>((r) => server.close(() => r()));
    expect(await portFree(port)).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("renderLauncher", () => {
  it("passes launchd's arguments through, quoting paths with spaces and quotes", () => {
    const dir = tmp();
    const script = path.join(dir, "run");
    // /bin/echo stands in for node so the script's exec line can be checked by running it.
    fs.writeFileSync(
      script,
      renderLauncher(spec(dir, { node: "/bin/echo", cli: "/work/it's a bot/$HOME/cli.ts" })),
      { mode: 0o755 },
    );
    expect(execFileSync(script, ["dashboard", "--port", "4310"], { encoding: "utf8" })).toBe(
      "/work/it's a bot/$HOME/cli.ts dashboard --port 4310\n",
    );
  });
  it("opens the dashboard when started with no arguments", () => {
    expect(renderLauncher(spec("/h", { port: 4555 }))).toContain(
      "exec /usr/bin/open 'http://127.0.0.1:4555'",
    );
  });
});
