# Desktop Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Tick each box as soon as its step is done.

**Goal:** The installed app feels native; every M3 review finding is fixed; `pnpm audit` is clean.

**Architecture:** The main process tells the page it is the app through the user agent; the page
switches on `html.desktop` styles. Native pieces (frame, menus, window state, attention) live in
`electron/`. Review fixes go where each finding points.

**Tech Stack:** Electron 45, electron-builder 26, vitest, Playwright `_electron`.

**Spec:** `docs/superpowers/specs/2026-12-05-desktop-polish-design.md`

## Global Constraints

- Browser dashboard unchanged: every visual change is scoped under `html.desktop`.
- No preload script; window `contextIsolation`, `sandbox`, no Node.
- Packages published at least 24 hours ago, exact versions.
- `pnpm check` green after every task; app tests (`JOBBOT_E2E_ELECTRON=1`) green after tasks 1–3.

## Review Focus

- Dark mode: sidebar vibrancy and the Windows title bar overlay must follow a theme change while open.
- A saved window position on a monitor that was unplugged: the window opens centred on a visible screen.
- Text the user wants to copy (job descriptions, run logs, error text) must stay selectable.
- Keyboard shortcuts must not fire while typing in a field (⌘1 in a text box is fine; plain keys never navigate).
- A run waiting for an answer while the window is focused: no badge, no bounce.

---

### Task 1: Packages

- [x] Update direct: `zod` 4.6.7, `fast-xml-parser` 5.12.1, `vitest` 5.1.1, `electron-builder` 26.18.1.
- [x] Add `overrides` to `pnpm-workspace.yaml`: `tar` 8.0.5, `minimatch` 11.0.9, `glob` 14.0.6, `vite` 8.3.8, `source-map-js` 1.2.4.
- [x] `pnpm audit` reports nothing; `pnpm check` passes; `pnpm dist:mac` builds and the smoke test passes.

### Task 2: Desktop detection, frame, page styles

**Files:** `electron/window.ts` (new: `desktopUserAgent`, `windowOptions(platform, dark)`, window state), `electron/main.ts`, `src/dashboard/public/app.js`, `app.css`, `index.html`. **Test:** `tests/desktopWindow.test.ts`.

- [x] Tests: `desktopUserAgent("Mozilla/5.0 …", "0.1.0", "darwin")` ends with `JobBotDesktop/0.1.0 (mac)`; `windowOptions` per platform (mac hiddenInset + vibrancy; win hidden + overlay colours light/dark; linux framed); `loadWindowState`/`saveWindowState` round trip; an off-screen saved position falls back to centred; corrupt file → defaults.
- [x] Implement; the page reads the marker into `html.desktop` + `data-os`.
- [x] CSS under `html.desktop`: drag regions, traffic-light inset, translucent sidebar on mac, `user-select`/`-webkit-user-drag` rules, system font, theme-matched backgrounds. Load `frontend-design` for this step.
- [x] Main: theme-matched `backgroundColor`, `nativeTheme` updates the Windows overlay, pinch-zoom off, window state restored and saved.

### Task 3: Menus, context menu, attention, About

**Files:** `electron/menu.ts` (new: `appMenuTemplate(platform, actions)`), `electron/main.ts`. **Test:** `tests/desktopMenu.test.ts`, app tests.

- [x] Tests: template has the spec's menus; accelerators use `CmdOrCtrl`; navigation items call `navigate("#/jobs")` etc.; the mac app menu exists only on darwin.
- [x] Implement menu, right-click menu (text fields: cut/copy/paste/select all + spelling suggestions), dock badge/bounce and Windows flash when a run waits and the window is not focused (cleared on focus), About panel, `setAppUserModelId` on Windows.
- [x] App tests: UA marker and `html.desktop`; ⌘2 from the menu goes to Jobs; window size saved and restored across launches.
- [x] Screenshot review of the app on macOS, light and dark.

### Task 4: Quit and stop (C2, C3, I4, minor: quit during crash restart, IPC errors)

- [x] Tests (runs/host/cli): the dashboard removes its signal listeners once stopping; `browser install` forwards SIGTERM to the installer and exits; stop timeout ordering (app 15 s > run 10 s; app-quit runs get 5 s).
- [x] Implement in `src/cli.ts`, `src/runner/runs.ts` (`stop(id, graceMs)`), `electron/server.ts` (SIGKILL escalation, `on("error")`, `connected` guard), `electron/main.ts` (await a pending start in before-quit).
- [x] App test: quit during a run still records it as stopped within 15 s.

### Task 5: Keys and windows (C4, I1, I2, I3, minors: permissions, double restart, version compare, codesign)

- [x] Tests: PUT `/api/llm/settings` updates `process.env.ANTHROPIC_API_KEY` (and removing clears it); `UpdateController` ignores an older or equal version (semver compare) and only one restart wait runs.
- [x] Implement: refresh env in the route; current-origin variable for navigation; same-origin `window.open` opens an app window (same web preferences, no Node); `quitting = true` before `quitAndInstall`; deny all permission requests; `macSigned` evaluated lazily when the first update is found.
- [x] App test: a same-origin `window.open` creates a second app window and nothing goes to `shell.openExternal`; another origin still goes out.

### Task 6: Command, PATH, AppImage (C1, I5, minors: chcp, %, }, temp file)

- [x] Tests: the PowerShell script (read raw value, compare, ExpandString write, broadcast, UTF-8 output, abort on read failure) is built with the folder in an env var; `cmdScript` saves and restores the code page and escapes `%`; `shellScript` handles `}` in a home; AppImage refused; the mac temp file is removed after install.
- [x] Implement in `electron/shellCommand.ts` and `electron/main.ts`.

### Task 7: Import (I6, minors: JOBBOT_DATA_DIR, Ollama .env, CV kept)

- [x] Tests: a failure halfway leaves the home without `data/`; import offered again while the home has no jobs and no runs (`canImport(home)`); an existing `cv.pdf`/`instructions.txt` is kept; `JOBBOT_DATA_DIR` is honoured; `JOBBOT_PROVIDER`, `JOBBOT_MODEL`, `OLLAMA_HOST` from `.env` become run settings / are reported.
- [x] Implement; tray "Import from a project folder…" enabled only while `canImport`.

### Task 8: Browser record (I8) and attached-server watch (I9)

- [x] Tests: `chooseBrowser` keeps the recorded browser while it exists; a new profile records its choice; recorded browser missing → falls back and says so in the log.
- [x] Tests: the watcher calls `onGone` when the attached server stops answering.
- [x] Implement in `src/browserChoice.ts`, `src/browser.ts`, `electron/server.ts`, `electron/main.ts`.

### Task 9: CLI and CI minors (key applied lazily, .env precedence in runs, CI secrets and tag check, arm64 extras)

- [x] Tests: `--help` and `service status` do not create `data/jobbot.sqlite`; a `.env` key added after the dashboard started wins in a run.
- [x] Implement; workflow: secrets only on the build step, a step failing when the tag differs from `package.json` `version`; `supportedArchitectures` arm64 only matters on macOS (document; CI uses `--config.supportedArchitectures` default elsewhere).
- [x] actionlint and zizmor clean.

### Task 10: Close out

- [x] Rebuild installers; smoke test the installed app; app tests; screenshots light/dark.
- [x] README (desktop section), `docs/memory.md`, roadmap (M3.1), ledger rulings.
