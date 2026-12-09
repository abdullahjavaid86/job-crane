# Project memory

The whole picture in one read, so agents do not have to scan the code. Keep it current: any change
to architecture, data, commands, routes, or conventions updates this file in the same change.
Last updated: 2026-12-09.

## What it is

A local job-application bot for one user on one machine. It reads the user's CV, searches remote
job boards, filters and scores jobs with an LLM, and applies with a real browser (Playwright),
stopping for the user when it needs them. A local web dashboard runs and schedules all of it.

## How a run flows

```
cv.pdf + instructions.txt
  profile  src/profile/extract.ts   LLM → data/profile.json + data/criteria.json (cached by CV hash)
  search   src/sources/*.ts         job boards → jobs table (APIs; LinkedIn guest; Indeed/Toptal via browser;
                                    YC/Wellfound role pages; HN thread; Greenhouse/Lever/Ashby per company;
                                    Adzuna/Jooble/Findwork with keys). Registry + setup state: sources/index.ts
  filter   src/filter/*.ts          deterministic rules: remote, type, location, rate, applicants, AI-training gigs
  match    src/match/matcher.ts     LLM score 0–100 + reasons → matches table
  cv       src/cv/tailor.ts         optional tailored CV PDF per job → data/cvs/<job>/
  apply    src/apply/*.ts           browser fills forms (LLM maps fields), cover letter, asks before submit
  report   src/report.ts
```

`src/pipeline.ts` wires these steps; `src/cli.ts` (commander) exposes them as `jobcrane <command>`:
`profile`, `search`, `match`, `apply`, `cv`, `run` (all steps), `report`, `dashboard`,
`service install|uninstall|status`, `password reset`, `login <yc|wellfound|linkedin|indeed>` (sign in
once in the bot's browser; also a dashboard run from Settings → Job sites; never scheduled).

## Processes

- **Dashboard** (`jobcrane dashboard`, port 4310): `src/dashboard/server.ts` (plain `node:http`, a
  route table of `[method, regex, handler, flags?]`), static page in `src/dashboard/public/`
  (vanilla JS SPA `app.js`, `app.css`, `index.html`, hash routes `#/overview|jobs|runs|schedules|settings`;
  Settings sub-pages `#/settings` (General; `#/settings/cv` scrolls to the CV), `#/settings/sites` (sign-ins, API keys, company boards), and `#/settings/security`).
- **Runs**: the dashboard never runs bot code in-process. `src/runner/runs.ts` (`RunManager`) spawns
  `node src/cli.ts <command>` as a child, streams its output over SSE, relays "questions" (the bot
  asks on stdin) to the page, and stores logs. **One run at a time** (`RunBusyError`); terminal runs
  hold `data/run.lock` (`src/runner/lock.ts`).
- **Schedules**: `src/runner/scheduler.ts` (croner). A schedule that fires while busy, or without a
  CV, is recorded as a skipped run. Scheduled runs never ask questions.
- **Background service (macOS)**: `src/service.ts` installs a launchd agent `com.jobcrane.node-service`
  that runs the dashboard through `~/Applications/Jobcrane Node Service.app` (so macOS shows that
  name). Crash restart only; graceful SIGTERM stops the active run first. Installed from the app's
  `jobcrane` command it runs the app binary (`serviceEnv` adds `ELECTRON_RUN_AS_NODE`).
- **Notifications**: `notifyWaiting` in `src/notify.ts` when an interactive run waits for an answer:
  inside the desktop app it goes to the app over IPC (`src/host.ts`); from a terminal, osascript on
  macOS only.
- **Desktop app** (`electron/`, compiled to `dist/` by `pnpm build`; packaged by electron-builder,
  `electron-builder.yml`):
  - `electron/main.ts`: one copy per home (`userData` = the home); tray (`electron/tray.ts`):
    Open, Open at login, update items, Install the jobcrane command, Quit.
  - The server is the CLI's `dashboard` command, started by `electron/server.ts` as a child:
    Electron's binary with `ELECTRON_RUN_AS_NODE=1` and a Node IPC channel
    (`JOBCRANE_HOST_IPC=1`). Messages: server→app `ready`, `notify`; app→server `stop`. The server
    also stops when the channel disconnects (app force-quit).
  - It is not an Electron `utilityProcess`: there `process.type` is `utility`, pdf.js decides it
    is not in Node and crashes on `DOMMatrix`.
  - `data/dashboard.json` (`src/dashboard/instance.ts`) names the running server (pid, port, random
    id that `GET /api/auth` reports as `instanceId`). The app attaches to it and watches it; when it
    stops, the app starts its own. A second `jobcrane dashboard` for the same data refuses to start.
  - Stopping: `stopSignal` (`src/host.ts`) removes its handlers once stopping; app quit gives a run
    5 s (`runs.stop(id, 5000)`) and kills the server after 15 s.
  - Window: `contextIsolation`, `sandbox`, no preload. Other origins open in the default browser;
    the dashboard's own pop-ups (files) open in app windows. All page permission requests are
    denied. Developer tools only with `JOBCRANE_ALLOW_DEVTOOLS=true`.
  - Native feel (`electron/window.ts`, `electron/menu.ts`): the window's user agent ends with
    `JobcraneDesktop/<version> (mac|windows|linux)`; `app.js` then sets `html.desktop` and
    `data-os`, and every desktop-only style in `app.css` is under `html.desktop`. macOS:
    `hiddenInset` + sidebar vibrancy (transparent page background, `main` paints the ground);
    Windows: `titleBarOverlay` following `nativeTheme`; Linux: native frame. Menu bar, right-click
    menu, window state in `<home>/window-state.json`, dock badge / taskbar flash for a waiting run.
  - Import (`src/importProject.ts`): offered while `canImport` (no jobs, no runs), at first
    launch and from the tray. Builds the data in a staging folder (databases via `VACUUM INTO`),
    then renames it into place; keeps an existing CV and instructions; maps `.env` provider/model.
  - `electron/shellCommand.ts`: the `jobcrane` command (sh, or `.cmd` on Windows) runs the app binary as
    Node on `app.asar/dist/src/cli.js`, with the app's home.
  - `electron/updates.ts`: electron-updater against GitHub Releases. It downloads and offers a
    restart on Windows and AppImage; it only notifies on unsigned macOS and on `.deb`. It never
    restarts while `runActive()` (`src/runner/lock.ts`) is true.
  - Links (`electron/links.ts`): website https://jobcrane.cranedev.io, company Cranedev.io
    (https://cranedev.io), repository `abdullahjavaid86/job-crane`. Help menu, About box, the
    sidebar's version link, and Settings → General → About use them.
  - Version: `appVersion()` (`src/paths.ts`) reads the nearest `package.json` named jobcrane;
    `GET /api/meta` reports it; the sidebar's last line shows `v<version>` (a link to the website)
    beside the lock button.
  - Branding: `scripts/icons.mjs` draws everything from one SVG mark (app icon, tray icons,
    `src/dashboard/public/logo.svg`, and the macOS installer background `build/background.png`
    - `@2x`, laid out for `dmg.contents` in `electron-builder.yml`).
  - Fuses: RunAsNode on (runs need it); the inspect flags, `NODE_OPTIONS` and file-protocol
    privileges off; asar-only with integrity validation.
  - Windows is x64 only: `@napi-rs/canvas`, which pdf.js needs, has no win32-arm64 build.
  - Checks: `tests/electron.e2e.test.ts` (dev build, Playwright, `JOBCRANE_E2E_ELECTRON=1`) and
    `scripts/smoke-app.mjs` (packaged app over HTTP; Playwright cannot drive it with inspect off).
    CI: `.github/workflows/desktop.yml` builds and tests on every branch push; on `main` it publishes
    release `v<version>` when that version has no release yet (pre-release for `x.y.z-beta.N`).

## Data (`data/` in the app home, gitignored; override with `JOBCRANE_DATA_DIR`)

The app home (`appHome()`, `src/paths.ts`) is `JOBCRANE_HOME`, else the current folder. The desktop app
sets it to its `userData` folder; it holds `data/`, `cv.pdf`, `instructions.txt`, `.env`.

- `jobcrane.sqlite` holds both stores (separate tables, one file):
- `StateStore` (`src/store/state.ts`): `jobs`, `matches`, `applications`,
  `rejections`, `notes`, profile hash. `queryMatches()` does server-side filter, sort, search, paging.
- `ControlStore` (`src/store/control.ts`): `settings` (key `run` = `RunSettings`,
  key `auth` = password hash + lock policy, key `sources` = API keys + company slugs
  (`src/sources/settings.ts`, masked to the page), key `logins` = last sign-in check per site, key `appearance` = `system|dark|light` (Settings →
  General; reported by the open `GET /api/auth`, saved by `PUT /api/appearance`; the page sets
  `html[data-theme]`, the app sets `nativeTheme.themeSource` via `syncTheme` in `electron/main.ts`),
  key `llm` = Anthropic API key from Settings → API keys (`src/llm/keySetting.ts`; order: shell,
  `.env`, Settings. Runs drop a key inherited from Settings (`forgetInheritedKey`) before reading
  `.env`; saving the key refreshes the dashboard's own env),
  `schedules`, `runs` (with logs).
- `profile.json`, `criteria.json` (editable), `cvs/`, `cover-letters/`, `screenshots/`,
  `browser-profile/` (persistent Playwright login), `logs/dashboard.log`, `dashboard.json`.
- Browser (`src/browserChoice.ts`): the profile's browser is recorded in
  `browser-profile/jobcrane-browser.json` and kept while installed (a profile without a record was
  made by Playwright's Chromium). A new profile picks Playwright's Chromium if downloaded, else
  Chrome, else Edge. Settings →
  General shows it and offers the `browser_install` setup task. Setup tasks (`isSetupTask`: login,
  browser_install) are hidden from pickers, never scheduled, need no CV.
- Project folder: `cv.pdf` (uploaded from Settings or copied in; `resume.pdf` also accepted),
  `instructions.txt`, `.env` (`ANTHROPIC_API_KEY`, `JOBCRANE_PROVIDER`, `JOBCRANE_MODEL`, Ollama vars).

## Dashboard security model

- `guard()`: Host must be `127.0.0.1:<port>`/`localhost:<port>`, cross-origin refused, writes must
  be `application/json` (only `PUT /api/cv` also takes `application/pdf`). This is the CSRF and
  DNS-rebinding defence; keep it on every route.
- Optional password (`src/dashboard/auth.ts`): scrypt hash in `ControlStore`; in-memory sessions; the
  tab keeps its token in `sessionStorage` and sends `Authorization: Bearer`; `/api/file` and the SSE
  route accept `?t=`. Sessions end on idle (policy), 3 min without requests, lock, password change,
  or restart. Sensitive routes need a 5-minute "confirm" window (`403 code: confirm`). Login
  throttled after 5 failures.
  Page-side deterrents (not a boundary): `body.booting` hides the shell until auth is known; a locked
  tab empties `#view`; tampering with `#lock` reloads; a `debugger`-timing check locks the tab while
  developer tools are open unless `JOBCRANE_ALLOW_DEVTOOLS=true` (`devtoolsAllowed` in `GET /api/auth`). Error codes: `locked` 401, `bad_password` 401, `confirm` 403,
  `throttled` 429, `no_cv` 409.
- Files are only served from `data/screenshots`, `data/cover-letters`, `data/cvs`.

## LLM

`src/llm/` has `anthropic.ts` (default model in `src/config.ts`) and `ollama.ts`, behind one `LLM`
interface (`src/llm/types.ts`). Run settings (Settings page) choose provider and model per run.

## Conventions

- TypeScript run directly by Node (type stripping; imports use `.ts`). ESM. zod at every boundary.
- Tests in `tests/*.test.ts` (vitest), fakes in `tests/fakeBot.ts` and `tests/helpers.ts`; the
  dashboard is tested over real HTTP on port 0.
- `pnpm check` = `tsc --noEmit` + `oxlint` + `oxfmt --check` + `vitest run`; zero warnings.
- User-facing copy: plain, sentence case, says what happens ("Back in the queue", not jargon).
- Small repeated actions (close, cancel editing, edit, delete, remove, copy) are icon buttons:
  `iconButton(name, label, attrs, cls)` in `app.js` (label = `aria-label` and tooltip). Buttons
  whose words say what happens (Upload CV, Save…, Stop, Run now) keep their text.
- Switching pages starts at the top (`route()`); scrolls that happen on arrival are instant, since
  a smooth scroll still running carries into the next page.
- Overview: grid rows `minmax(400px, 1fr) auto`, so the bottom row never stretches the funnel row.
  The funnel draws on the right half of a card ≥ 560 px wide (`.funnel.side`, caption keeps to the
  left 48%), above the caption when narrower. "Waiting on you" shows 3 open applications at a
  time: `GET /api/applications?limit&after|before` (keyset cursor on `(at, job_id)`, base64url,
  `StateStore.openApplicationsPage`) → `{ items, total, next, prev }`; the page keeps the
  current cursor (`waitingState`) so acting on an item stays on the same page. `.cursor-pager` is
  this ←/count/→ control; `.pager` is the numbered pager of Jobs and Runs.
- Feature work: spec → plan → tasks with checkboxes (see `AGENTS.md`). Milestones: `docs/roadmap.md`.

## Gotchas

- `node:sqlite` is used directly (no native addon). WAL mode, so a terminal and the dashboard can
  share the databases.
- `tests/fixtures` are byte-exact captures and excluded from oxfmt (it rewrote HTML attributes once).
- Keyed sources must never put the request URL in errors: Adzuna/Jooble carry the key in it.
- Jooble ids are 64-bit; they are kept as strings before JSON parsing.
- Job boards send incomplete postings (Findwork: `role: null`). `keepValidJobs`
  (`src/sources/common.ts`) checks each source's jobs against the `Job` schema in `pipeline.ts`
  and skips bad ones with a warning, since one bad row fails the whole `upsertJobs` transaction.
  schema.org JSON-LD fields can be one value or a list (Wellfound's `applicantLocationRequirements`).
- The page is plain JS with no build; event handling is delegated (`document` click/change/submit
  listeners dispatch on `data-*` attributes).
- Playwright's own Chromium is launched with no `executablePath`: given one, headless pages use the
  full browser instead of the headless build (about 3x slower).
- `pnpm build` copies `src/dashboard/public` into `dist/` without deleting first; trash `dist/` if a
  page file was removed.
- Desktop drag areas (`-webkit-app-region: drag`) are only the empty `::before` strips at the top of
  the sidebar and page. Never make an element with controls inside draggable and punch `no-drag`
  holes: Electron updates the holes late after scrolling, and clicks move the window instead.
- App tests quit the app only through `quit()` / `quitOrFail()` in `tests/electron.e2e.test.ts`,
  never a bare `app.close()`: on CI's macOS machines Chromium's helper processes never exit, and
  `app.close()` waits for them without limit.
- `findCv` looks for `cv.pdf`, `resume.pdf`, `CV.pdf`, `Resume.pdf` in the project folder, in that order.
- Background tabs get throttled timers: the 8 s summary poll can slow to once a minute, which is why
  the session heartbeat expiry is 3 minutes.
