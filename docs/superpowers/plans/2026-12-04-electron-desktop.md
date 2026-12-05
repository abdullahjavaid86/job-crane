# Electron Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Tick each box as soon as its step is done.

**Goal:** Package the bot as a desktop app for macOS (x64 and arm64), Windows (x64 and arm64), and Linux. The existing dashboard is the window.

**Architecture:**

- The Electron main process does four things:
  - owns the window and the tray;
  - starts the unchanged dashboard server (`dist/cli.js dashboard`) in a `utilityProcess`;
  - loads `http://127.0.0.1:<port>/`;
  - shows notifications the server sends it;
  - checks for updates.
- Runs are still CLI children, spawned with Electron's binary in `ELECTRON_RUN_AS_NODE` mode.
- The groundwork comes first, in Tasks 1–5, and each piece works from the plain CLI too:
  - one app home folder;
  - API keys in their own Settings tab;
  - choosing an installed browser;
  - routing notifications;
  - a compiled build.
- The Electron shell and the packaging come after that, then the terminal command and updates.

**Tech Stack:** Electron 45 (Node 24), electron-builder 26, @electron/fuses 2, Playwright 1.63 (also `_electron` for end-to-end tests), vitest, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-04-electron-desktop-design.md`

## Global Constraints

- Pin exact versions, at least two weeks old on the day of install. Candidates as of 2026-12-04:
  - `electron` 45.4.1 (2026-11-18, Node 24.22.3);
  - `electron-builder` 26.18.0;
  - `@electron/fuses` 2.1.3;
  - `electron-updater` 6.8.11.

  The first three are devDependencies. `electron-updater` is the only new runtime dependency; the app cannot update itself without it. No others.

- The CLI keeps working from a project folder exactly as today. `JOBBOT_HOME` defaults to `process.cwd()`.
- Window: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, and no preload.
- The server's `guard()` and auth are unchanged. Every new `/api` route goes through them.
- Secrets are masked to the page in the same way as Job sites keys (`last4` only when the secret is 12 characters or longer).
- `pnpm check` must be green after every task.

## Review Focus

- **App home with spaces or non-ASCII characters** (`C:\Users\José Ñ\AppData\Roaming\JobBot`, or `~/Library/Application Support/JobBot`): runs, file serving, and the browser profile all work. Covered in Task 1, with a home path containing a space and `é`.
- **Port 4310 taken** (by the CLI dashboard or another app): the app uses another free port, and the Host check accepts it. Covered in Task 6.
- **No Chrome or Edge installed and no download yet:** a run that needs a browser fails with the message "No browser found. Settings → General → Download browser", not a Playwright stack trace. Covered in Task 3.
- **Importing into a home that already has data:** the import refuses and overwrites nothing. Covered in Task 7.
- **Quit while a run is waiting for an answer:** the run is stopped and recorded as stopped, and the app exits within 10 s. Covered in Task 6 end to end.
- **A stale `dashboard.json`** after a crash or power loss (the pid is dead, or reused by another program): the app ignores it and starts its own server. Covered in Task 6.
- **An update ready while a run is active:** "Restart to update" waits until the run ends. Covered in Task 10.

---

### Task 1: One app home folder

**Files:**

- Create `src/paths.ts`.
- Modify:
  - `src/config.ts` (`loadConfig`);
  - `src/cli.ts`, at every `process.cwd()` (lines 67, 246, 255, 274, 293, 390, 401);
  - `src/pipeline.ts:63`.
- Test: `tests/paths.test.ts`.

**Interfaces, produces:** `appHome(env = process.env, cwd = process.cwd()): string`, which returns `path.resolve(env.JOBBOT_HOME ?? cwd)`. All of these are resolved from `appHome()`:

- `.env`;
- `cv.pdf`;
- `instructions.txt`;
- `data/` (still overridable with `JOBBOT_DATA_DIR`);
- the dashboard's `cvDir` and the runs' `cwd`.

- [x] Test: `appHome({}, "/p")` is `/p`, and `appHome({ JOBBOT_HOME: "/h é" }, "/p")` is `/h é`. `loadConfig` with `JOBBOT_HOME` set puts `dataDir` and `instructionsPath` under it. Run it and watch it fail.
- [x] Implement, and replace every `process.cwd()` listed above. Check with `rg "process.cwd\(\)" src`: only `paths.ts` remains.
- [x] In `tests/cvUpload.test.ts`, add an upload and a run start with a home containing a space and `é`.
- [x] `pnpm check`.

### Task 2: API keys tab

**Files:**

- Create `src/llm/keySetting.ts`.
- Modify:
  - `src/store/control.ts`;
  - `src/dashboard/server.ts`;
  - `src/cli.ts`, at startup after `loadDotenv`;
  - `src/dashboard/public/app.js`: new sub-page `#/settings/keys` ("API keys") in `settingsNav`, with the Anthropic key and the `#keys-form` moved there from `sitesPage()`.
- Test: `tests/llmKey.test.ts`.

**Interfaces, produces:**

- `LlmSettings = z.object({ anthropicApiKey: z.string().max(400).default("") })`.
- `ControlStore.getLlmSettings()` and `setLlmSettings(s)`, under settings key `llm`.
- `GET /api/llm/settings` returns `{ anthropicApiKey: { set: boolean, last4: string | null } }`.
- `PUT /api/llm/settings` is `sensitive`. Its body is `{ anthropicApiKey?: string | null }`: absent keeps the key, `null` clears it.
- `applyStoredKey(env, control)` sets `env.ANTHROPIC_API_KEY` from the setting only when the variable is unset.

- [x] Tests:
  - the GET response never contains the key;
  - a PUT without a sudo window returns 403 `confirm`;
  - an absent field keeps the key and `null` clears it;
  - `applyStoredKey` does not override an existing environment variable.

  Run them and watch them fail.

- [x] Implement the store, the routes and `applyStoredKey`. Call it in `cli.ts` before any LLM is built.
- [x] Page: build the API keys tab with the existing `secretField()` and Remove buttons. The Job sites page keeps the sign-ins and company boards, plus a link reading "API keys are under Settings → API keys". Update `tests/dashboard.test.ts` and the M6 browser script for the move.
- [x] `pnpm check`.

### Task 3: Installed browser first, download as a fallback

**Files:**

- Create `src/browserChoice.ts`.
- Modify:
  - `src/browser.ts`;
  - `src/cv/tailor.ts:161`;
  - `src/cli.ts` (new command `browser install`);
  - `src/runner/tasks.ts` (task `browser_install`: hidden from pickers, never scheduled, no CV needed);
  - `src/dashboard/server.ts` (`GET /api/browser`);
  - `app.js`.
- Test: `tests/browserChoice.test.ts`.

**Interfaces, produces:**

- `BrowserChoice = { kind: "channel"; channel: "chrome" | "msedge" } | { kind: "bundled"; executablePath: string } | { kind: "none" }`.
- `chooseBrowser(deps: { exists(p: string): boolean; platform: NodeJS.Platform; home: string }): BrowserChoice` checks, in order:
  1. Chrome's standard install paths for each OS;
  2. Edge's;
  3. Playwright Chromium under `<home>/browsers`, the folder `PLAYWRIGHT_BROWSERS_PATH` points to.
- `launchOptions(choice)` returns `{ channel }` or `{ executablePath }`, and throws `NoBrowserError` for `none`. The error's message is in Review Focus.
- `GET /api/browser` returns `{ choice: "chrome" | "msedge" | "bundled" | "none" }`.

- [x] Tests:
  - the order of choice on darwin, win32 and linux, with a fake `exists`;
  - `none` produces the exact error message;
  - `browser_install` cannot be scheduled.

  Run them and watch them fail.

- [x] Implement:
  - `browser.ts` and `renderCvPdf` launch with `launchOptions(chooseBrowser(...))`.
  - `jobbot browser install` runs Playwright's `install chromium` with `PLAYWRIGHT_BROWSERS_PATH=<home>/browsers`, through `playwright-core/lib/cli` using the current executable.
- [x] Page:
  - Settings → General shows "Browser: Google Chrome", "Microsoft Edge", "Downloaded Chromium" or "None".
  - With "None", it shows a "Download browser" button that starts the `browser_install` run.
- [x] `pnpm check`. Then run `jobbot search --sources linkedin` once by hand on this Mac; it should use the installed Chrome.

### Task 4: Notifications go to whoever hosts the server

**Files:**

- Modify `src/notify.ts` and `src/cli.ts:250`.
- Test: `tests/notify.test.ts`.

**Interfaces, produces:**

- `notifyWaiting(n: Notice, host: { parentPort?: { postMessage(m: unknown): void }; platform: NodeJS.Platform })`:
  - With a `parentPort` (inside Electron's utility process), it posts `{ type: "notify", notice: n }`.
  - Otherwise, on darwin, it calls `macNotify`.
  - Otherwise, it does nothing.
- Message type: `HostMessage = { type: "notify"; notice: Notice } | { type: "ready"; port: number }`.

- [x] Tests: each of the three branches; the waiting notice still hides the question when a password is set. Run them and watch them fail.
- [x] Implement, and drop the `darwin`-only check at `cli.ts:250`.
- [x] `pnpm check`.

### Task 5: Compiled build that runs under Electron's Node

**Files:**

- Create `tsconfig.build.json`, which extends `tsconfig.json` and changes these options:
  - `noEmit: false`;
  - `outDir: dist`;
  - `rootDir: .`;
  - `include: ["src", "electron"]`.
- Create `scripts/copy-public.mjs`.
- Modify:
  - `package.json` (scripts `build` and `app:dev`);
  - `src/runner/runs.ts:47,76-79`.
- Test: `tests/runs.test.ts`.

**Interfaces, produces:**

- `cliSpawn(execPath: string, versions: NodeJS.ProcessVersions, cliPath: string): { command: string; args: string[]; env: Record<string, string> }`. Under Electron (`versions.electron` set) it adds `ELECTRON_RUN_AS_NODE=1`.
- `CLI` resolves to the file next to the current module, keeping its extension, so the path ends in `.js` under `dist` and `.ts` in source.

- [x] Test: `cliSpawn` with and without `versions.electron`. Run it and watch it fail.
- [x] Implement:
  - `pnpm build` runs `tsc -p tsconfig.build.json`, then copies `src/dashboard/public` to `dist/src/dashboard/public`.
- [x] Check: `pnpm build && node dist/src/cli.js dashboard --port 4399` serves the page against a copy of `data/` and starts a fake run. Stop it afterwards.
- [x] `pnpm check`.

### Task 6: Electron shell

**Files:**

- Create:
  - `electron/main.ts`;
  - `electron/server.ts` (start, ready, restart);
  - `electron/tray.ts`;
  - `electron/port.ts`;
  - `build/icon.png` (1024 px), `build/icon.icns`, `build/icon.ico`, and `build/trayTemplate.png`.
- Modify `src/cli.ts`, the dashboard command: after it starts listening, post `{ type: "ready", port }` to `process.parentPort` if there is one.
- Modify `package.json`:
  - `"main": "dist/electron/main.js"`;
  - add `electron` as a devDependency.
- Tests:
  - `tests/port.test.ts` (unit);
  - `tests/electron.e2e.test.ts`, which runs only when `JOBBOT_E2E_ELECTRON=1`. `pnpm check` skips it.

**Interfaces, produces:**

- `pickPort(preferred = 4310, isFree = portFree): Promise<number>`, using `portFree` from `src/service.ts`.
- `src/dashboard/instance.ts`:
  - `writeInstance(dataDir, { pid, port })`, written when the server starts listening and removed on exit;
  - `readInstance(dataDir): { pid; port } | null`;
  - `liveInstance(dataDir, probe): Promise<number | null>`, which returns the port only when the pid is alive and `GET /api/auth` answers on that port.
- `startServer({ home, port, onNotify, onExit }): Promise<{ port; stop(): Promise<void> }>`:
  - when `liveInstance` returns a port, uses that server instead of forking;
  - otherwise forks `dist/src/cli.js dashboard --port <port>` with `JOBBOT_HOME=<home>`;
  - resolves on the `ready` message, or rejects after 20 s with the last 50 log lines.
- Main process behaviour, as in the spec:
  - single-instance lock;
  - `home = app.getPath("userData")`;
  - window security preferences;
  - `setWindowOpenHandler` and `will-navigate` send other-origin URLs to `shell.openExternal`;
  - developer tools only with `JOBBOT_ALLOW_DEVTOOLS=true`;
  - close hides the window;
  - tray menu: Open, Open at login (checkbox, `app.setLoginItemSettings`), Quit;
  - restart once on crash;
  - Quit sends SIGTERM to the server and exits after 10 s at most.

- [x] Test `pickPort`: 4310 when it is free, otherwise the next free port. Test `instance.ts` too: a missing file, a dead pid, a live pid that doesn't answer, and a live server. Run them and watch them fail, then implement.
- [x] Write the end-to-end test with `_electron.launch({ args: ["dist/electron/main.js"], env: { JOBBOT_HOME: tmp } })`. It checks that:
  - the window shows the dashboard title;
  - `window.open("https://example.com")` does not navigate the window;
  - a second launch exits and focuses the first;
  - with port 4310 held by a test server, the app uses another port;
  - a fake run (`JOBBOT_FAKE_BOT` through `tests/fakeBot.ts`) streams its log, and quitting during its question stops it within 10 s;
  - with a CLI dashboard already running on the same home, the app attaches to it, and quitting the app leaves that server running.

  Run it and watch it fail.

- [x] Implement `electron/*`. Add `pnpm app:dev`, which runs `pnpm build && electron .`.
- [x] Run the end-to-end test with `JOBBOT_E2E_ELECTRON=1 pnpm vitest run tests/electron.e2e.test.ts`; it should pass. Then `pnpm check`.
- [ ] Check by hand on this Mac:
  - the tray icon;
  - Open at login;
  - a waiting notification from a fake interactive run, shown through Electron.

### Task 7: First-run import from a project folder

**Files:**

- Create `src/importProject.ts`.
- Modify:
  - `electron/main.ts`, to show the offer when the home has no `data/jobbot.sqlite`;
  - `electron/tray.ts`, to add an "Import from a project folder…" item.
- Test: `tests/importProject.test.ts`.

**Interfaces, produces:** `importProject(from: string, home: string): { copied: string[]; apiKey: boolean }`.

- It copies `data/`, `cv.pdf` (or the first file `findCv` finds) and `instructions.txt`, and sets the `llm` key from `ANTHROPIC_API_KEY` in `from/.env`.
- It throws `ImportError("This app already has data; nothing was copied.")` when `home/data/jobbot.sqlite` exists.
- It throws `ImportError("No job bot data in that folder.")` when `from/data` is missing.
- It never copies `data/run.lock`, `data/browser-profile/SingletonLock` or `logs/`.

- [x] Tests:
  - a full import;
  - refusal into a home that already has data, which leaves the home unchanged byte for byte;
  - a missing `data/`;
  - lock files skipped;
  - a key in `.env`, and no key.

  Run them and watch them fail.

- [x] Implement it. The copy uses `fs.cpSync` with a filter. The SQLite files are copied while no server is running: the import runs before `startServer`, or after it is stopped.
- [x] Main process: offer the import on first launch with a dialog (Import… / Start fresh). From the tray, stop the server, import, then restart it.
- [x] `pnpm check`. Then import this project's real `data/` into a temporary home and check that the jobs, schedules and the Job sites keys are all there.

### Task 8: Packaging

**Files:**

- Create:
  - `electron-builder.yml`;
  - `scripts/fuses.mjs` (`afterPack` hook);
  - `.github/workflows/desktop.yml`.
- Modify `package.json` (scripts `dist`, `dist:mac`, `dist:win`, `dist:linux`; devDependencies `electron-builder` and `@electron/fuses`).

**Interfaces, produces:**

- `appId: com.jobbot.app`, `productName: JobBot`.
- Targets:
  - `mac: dmg [x64, arm64]`;
  - `win: nsis [x64, arm64]`;
  - `linux: AppImage, deb [x64]`.
- `files: dist/**, package.json, node_modules/**`; `asarUnpack: node_modules/playwright-core/**`.
- Fuses as in the spec.
- Workflow:
  - runs on `push` of tags `v*` and on `workflow_dispatch`;
  - a matrix of `macos-latest`, `windows-latest` and `ubuntu-latest`;
  - steps: `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm build`, `pnpm dist`, the end-to-end test against the unpacked app, and an upload to a draft release;
  - actions pinned by commit SHA and `permissions: contents: write` only on the release job.

- [x] Run `pnpm dist:mac` on this Mac. It should produce dmgs for x64 and arm64. Then:
  - install the arm64 dmg and launch it;
  - repeat the Task 6 checks against the installed app;
  - check the fuses with `npx @electron/fuses read --app <path>`.
- [x] Check the workflow with `actionlint` and `zizmor`, both with no findings.
- [x] Run `pnpm check`.
- [ ] Ask the user before pushing a branch to run the workflow.

### Task 9: The jobbot command from anywhere, and the service under the app

**Files:**

- Create:
  - `electron/shellCommand.ts`;
  - `build/bin/jobbot` (a POSIX sh script);
  - `build/bin/jobbot.cmd`;
  - `build/installer.nsh` (adds the bin folder to the user's PATH and removes it on uninstall);
  - `build/deb-postinst.sh`.
- Modify:
  - `electron/tray.ts` (menu item);
  - `electron-builder.yml` (`extraResources: build/bin`, `nsis.include`, `deb.afterInstall`);
  - `src/service.ts`, `ServiceSpec`: under Electron it adds `ELECTRON_RUN_AS_NODE=1` to the agent's environment, and `node` is the app binary.
- Test: `tests/shellCommand.test.ts` and `tests/service.test.ts`.

**Interfaces, produces:**

- `shellScript(platform, { exe, cli, home }): string`. The script sets `ELECTRON_RUN_AS_NODE=1`, sets `JOBBOT_HOME` only if it is unset, and runs `"$exe" "$cli" "$@"`. Every path is quoted.
- `installCommand(platform, deps): Promise<{ path: string } | { error: string }>`:
  - macOS writes `/usr/local/bin/jobbot` through one administrator prompt;
  - Linux writes `~/.local/bin/jobbot`, and says so when that folder is not on PATH;
  - Windows reports that the installer already did it.

- [x] Tests:
  - the script for each platform, with a home containing a space and `é`, keeps quoting right and does not override a `JOBBOT_HOME` that is already set;
  - a cancelled administrator prompt returns `{ error }`;
  - a service spec under Electron includes `ELECTRON_RUN_AS_NODE=1`.

  Run them and watch them fail.

- [x] Implement it, and add the tray item. After installing, it shows the path that was installed.
- [ ] Check by hand on this Mac with the installed app:
  - in a new terminal, `jobbot report` reads the app's data;
  - `jobbot service install` starts the service;
  - launching the app attaches to the service rather than starting a second server;
  - `jobbot service uninstall` removes it.
- [x] `pnpm check`.

### Task 10: Updates from GitHub Releases

**Files:**

- Create `electron/updates.ts`.
- Modify:
  - `electron-builder.yml` (`publish: { provider: github, owner: abdullahjavaid86, repo: job-bot, releaseType: draft }`);
  - `electron/tray.ts`;
  - `package.json` (dependency `electron-updater`);
  - `.github/workflows/desktop.yml` (publish with `GITHUB_TOKEN`; this uploads the `latest*.yml` update files).
- Test: `tests/updates.test.ts`.

**Interfaces, produces:**

- `updateMode(platform, { signed: boolean, format: "dmg" | "nsis" | "AppImage" | "deb" }): "install" | "notify"`. It returns `install` for nsis, AppImage, and signed macOS builds; otherwise `notify`.
- `UpdateController({ updater, mode, isRunActive, notify, every = 6h })`:
  - `install` mode: downloads the update, then offers "Restart to update to X";
  - `notify` mode: shows "Version X is available" with the release URL, opened with `shell.openExternal`;
  - a restart waits while `isRunActive()` is true;
  - errors are logged only.
- `isRunActive` comes from the server's summary (`activeRun` or `lockedBy`).

- [x] Tests, with a fake `updater` and clock:
  - the mode for every platform and format;
  - a check on start and every 6 hours;
  - a restart is deferred while a run is active and goes ahead after it ends;
  - an offline error never reaches `notify`.

  Run them and watch them fail.

- [x] Implement it and wire it into `main.ts` and the tray.
- [ ] Check it end to end. Publish `v0.1.0-test.1`, then `v0.1.0-test.2`, as pre-releases on a branch build, and check that:
  - the installed test.1 app on this Mac shows the notice for test.2;
  - CI shows the Windows build downloads it (an updater log line in the end-to-end test).

  Then delete the test releases. Ask the user before publishing anything.

- [x] `pnpm check`.

### Task 11: Close out

**Files:**

- Modify:
  - `README.md` (install per OS, unsigned-app steps, import, the API keys tab, browser, tray, the `jobbot` command, updates and how to release one);
  - `docs/memory.md` (Processes: the Electron shell, one server per home, the terminal command, updates; Data: `JOBBOT_HOME`, the `llm` key, `browsers/`, `dashboard.json`);
  - `docs/roadmap.md` (M3 status; add M7, data export);
  - `AGENTS.md` (`pnpm build`, `pnpm app:dev`, the end-to-end test command).
- Reference the skills: `verify-change` and `superpowers:verification-before-completion`.

- [x] Run the browser check of the dashboard inside the Electron window (`_electron`) at 1280 px and 900 px wide:
  - no page errors;
  - no horizontal overflow;
  - Settings → API keys shows every key masked;
  - Settings → General shows the browser status.
- [ ] Check on the other operating systems:
  - The CI artifacts from all three OSes pass the end-to-end test in the workflow.
  - Ask the user to install them by hand on an Intel Mac and on Windows; neither machine is available here.
- [x] Update the docs, and set the roadmap status to Done.
