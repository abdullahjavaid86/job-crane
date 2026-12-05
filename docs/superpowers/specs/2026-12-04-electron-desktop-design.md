# M3: Electron desktop app

Plan: [plans/2026-12-04-electron-desktop.md](../plans/2026-12-04-electron-desktop.md)

## Goal

A double-click desktop app for macOS (Intel and Apple Silicon), Windows (x64), and Linux
(AppImage and .deb), built from this repository. It needs no Node, pnpm, terminal, or project
folder. The dashboard you know is the app window.

## Non-goals

- Rewriting the dashboard page. It stays plain HTML, CSS, and JS served by the existing server.
- Exporting a backup of the app's data. Import is in this milestone; export is a later one.
- A download page on cranedev.com. It can come later as a free GitHub Pages site linking to the newest release.
- Buying signing certificates. Builds are unsigned unless signing credentials are in the
  environment (see Packaging).
- Mobile, or a Mac App Store or Microsoft Store build.

## Decisions

| Question                           | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Why                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Electron version                   | Electron 45 (Node 24), exact version at least two weeks old when installed                                                                                                                                                                                                                                                                                                                                                                               | Same Node major as today: `node:sqlite` and the rest work unchanged                                          |
| Where the server runs              | A child process: Electron's binary with `ELECTRON_RUN_AS_NODE=1` running `dist/src/cli.js dashboard`, with a Node IPC channel to the app (not a `utilityProcess`: pdf.js treats that as "not Node" and crashes)                                                                                                                                                                                                                                          | Synchronous SQLite calls never freeze the window; a server crash does not kill the app; same runtime as runs |
| Where bot runs run                 | Unchanged: `RunManager` spawns the CLI as a child, using Electron's binary with `ELECTRON_RUN_AS_NODE=1`                                                                                                                                                                                                                                                                                                                                                 | No new run model; stop, questions, and logs keep working                                                     |
| TypeScript in the package          | Compiled to `dist/` with `tsc` (`rewriteRelativeImportExtensions` is already on)                                                                                                                                                                                                                                                                                                                                                                         | No reliance on type stripping inside `app.asar`; no new bundler                                              |
| User files                         | One app home folder: `JOBBOT_HOME`, defaulting to the current folder (CLI) or Electron's `userData` (app). `data/`, `cv.pdf`, and `instructions.txt` live there                                                                                                                                                                                                                                                                                          | The app has no project folder; the CLI keeps working as now                                                  |
| API keys                           | A new Settings tab, API keys (`#/settings/keys`), holds every key, masked: the Anthropic key (new, ControlStore key `llm`) and the Adzuna, Jooble and Findwork keys, moved from Job sites. Job sites keeps the sign-ins and company boards. An environment variable or `.env` still wins for the Anthropic key                                                                                                                                           | Desktop users cannot edit `.env`; keys in one place                                                          |
| Browser for searching and applying | Playwright's Chromium when already downloaded (the bot's browser profile and its sign-ins were made with it), else installed Google Chrome, else Microsoft Edge. With none, Settings → General offers "Download browser" (Playwright's Chromium, about 600 MB, in Playwright's per-user cache)                                                                                                                                                           | Keeps sign-ins working and the installer around 160 MB                                                       |
| Background running                 | The app keeps running in the tray or menu bar when the window is closed. "Open at login" is a tray menu checkbox. `jobbot service` (macOS launchd) stays for terminal use                                                                                                                                                                                                                                                                                | Both ways stay available                                                                                     |
| One server per app home            | The server writes `data/dashboard.json` (`pid`, `port`) when it starts listening and removes it on exit. The app first checks that file: if the server it names is alive and answers `GET /api/auth`, the app opens that server instead of starting its own                                                                                                                                                                                              | Two servers on one home would fire every schedule twice                                                      |
| Terminal command                   | Tray menu item "Install the jobbot command". It installs a small `jobbot` script that runs the app's own CLI (the app binary in `ELECTRON_RUN_AS_NODE` mode), with `JOBBOT_HOME` defaulting to the app's home. Locations: macOS `/usr/local/bin/jobbot` (asks for an administrator password); Linux `~/.local/bin/jobbot`, and the `.deb` installs `/usr/bin/jobbot`; Windows: the installer adds `resources\bin` (with `jobbot.cmd`) to the user's PATH | Terminal and app share the same data; `jobbot service install` works from it                                 |
| Notifications                      | Electron `Notification` from the main process. The server reports "run waiting" over the IPC channel. The CLI on macOS keeps using osascript                                                                                                                                                                                                                                                                                                             | Works on Windows and Linux too                                                                               |
| Existing users                     | On first launch with no data, the app offers to import a project folder: `data/` (databases copied with `VACUUM INTO`), the CV, `instructions.txt`, and the API key from `.env`. Only offered while the app has no data; replacing data later is M7                                                                                                                                                                                                      | Keeps your jobs, logins, schedules, and settings                                                             |
| Packaging                          | electron-builder 26: `dmg` + `zip` (x64 and arm64), `nsis` (x64 only: the PDF reader's native canvas library has no Windows arm64 build; Arm PCs run x64 through emulation), `AppImage` and `deb` (x64)                                                                                                                                                                                                                                                  | One config for all three OSes                                                                                |
| Builds for all OSes                | GitHub Actions matrix (macOS, Windows, Ubuntu) on a version tag; artifacts attached to a draft release                                                                                                                                                                                                                                                                                                                                                   | A Mac cannot build or test the Windows app reliably                                                          |
| Updates                            | `electron-updater` (a runtime dependency) reading GitHub Releases of the public repo `abdullahjavaid86/job-bot`. Publishing the draft release is what ships a version                                                                                                                                                                                                                                                                                    | Free storage and download hosting, with nothing to run                                                       |

## Behaviour

- **Start.** A single instance only; a second launch focuses the existing window. The main process
  picks a free port (4310 first, then any free port), starts the server, waits for `GET /api/auth`,
  and then loads `http://127.0.0.1:<port>/` into the window. If the server does not come up within
  20 s, it shows an error window with the last 50 log lines and a Quit button.
- **Window.** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, and no preload
  script, because the page needs no Node access. Navigation away from the dashboard origin is
  blocked; links to other sites open in the default browser. Developer tools are disabled unless
  `JOBBOT_ALLOW_DEVTOOLS=true`, matching M5.
- **Close and quit.** Closing the window hides it; the tray icon and the macOS dock icon reopen it.
  The tray's Quit sends SIGTERM to the server. The server already stops an active run gracefully.
  The app exits when the server has exited, or after 10 s.
- **Password lock.** Unchanged. The session is per window load, as it is per tab today.
- **Runs.** The same as the dashboard today. Sign-in runs open the visible Chrome, Edge, or
  Chromium window.
- **Server crash.** The main process restarts the server once and reloads the window. A second
  crash within 60 s shows the error window.

- **Updates.** The app checks on start and every 6 hours.
  - **Windows and AppImage:** the update downloads in the background, then the tray shows "Restart to update to X" and a notification. The app never restarts on its own, and never during a run.
  - **macOS, unsigned:** macOS refuses to install unsigned updates. The app shows "Version X is available" with a link to the release page instead. Full updates start working once the app is signed.
  - **`.deb`:** the same notice only, since the package manager owns the install.
  - **A failed check** (offline, or GitHub rate limit) is logged and retried at the next check. It is never shown as an error.
- **Terminal command and service.** `jobbot service install`, run from the installed command, writes a launchd agent that runs the app binary with `ELECTRON_RUN_AS_NODE=1`. When the app starts and the service is already serving the same home, the app opens the service's dashboard. It does not start a second server.

## Packaging and security

- Fuses (`@electron/fuses`):
  - `RunAsNode` stays on, because runs need it.
  - `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments` are off.
  - `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation` are on.
- `asarUnpack: node_modules/playwright-core/**`, because Playwright reads files from disk.
- Signing is optional:
  - macOS: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` turn on signing and notarisation.
  - Windows: `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` turn on signing.
  - Without them, the README explains the Gatekeeper "Open anyway" step and the SmartScreen "Run anyway" step.

## Testing

- Unit:
  - app home resolution;
  - port picking;
  - CLI spawn command under Electron versus Node;
  - browser channel choice;
  - API key setting (masked, environment variable wins);
  - project import;
  - the instance file and attaching to a running server;
  - the terminal command script for each OS;
  - update notices for each platform.
  - notification routing.
- Electron end to end with Playwright's `_electron.launch` against the built app and a temporary app home:
  - the window shows the dashboard;
  - external links do not navigate the window;
  - a second instance focuses the window;
  - quitting stops the server;
  - a fake run streams its log;
  - with a server already running for the home, the app attaches to it and does not start a second.
- CI runs the end-to-end test on all three OSes against the packaged app, then uploads the installers.
- Manual: install the dmg on an Intel and an Apple Silicon Mac, and the exe on Windows. Check the import, a sign-in run, and a notification.
