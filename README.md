# Jobcrane

Website: https://jobcrane.cranedev.io · Made by [Cranedev.io](https://cranedev.io)

A local command-line agent that reads your CV, searches remote/hybrid jobs across job portals,
scores every posting against your CV with Claude, and applies to the ones that pass your rules.

What it does end to end:

1. **Profile** – reads `cv.pdf` (or `resume.pdf`) and `instructions.txt`, and asks Claude to
   produce a structured profile (skills, experience, contact details, search keywords) plus your
   search criteria (employment types, remote/hybrid, hourly floor, applicant cap, country).
2. **Search** – pulls postings from Remotive, RemoteOK, Himalayas, Arbeitnow, Jobicy,
   We Work Remotely, Working Nomads and LinkedIn (public guest endpoints, including applicant
   counts). With `--browser` it also drives a real Chromium window for Indeed and Toptal.
3. **Prefilter** – deterministic rules: remote/hybrid only, allowed employment types, pay at or
   above your hourly floor when stated, fewer than N applicants when known, no "US only" style
   region locks, no duplicates, nothing you already applied to, and no AI-training data work
   posing as a job (phrases like "AI training project", "paid per task", or an AI-trainer
   title; weaker hints such as "AI interview" or a platform like Mercor or micro1 need two).
4. **Match** – Claude scores each remaining posting 0-100 against your profile, checks
   eligibility for a Pakistan-based / worldwide freelancer, estimates the hourly rate, and
   recommends apply or skip. Postings that recruit people to produce AI training data (grading
   model output, task quotas, interviews recorded for training) are marked ineligible.
5. **Apply** – opens the application in Chromium, inventories the form, asks Claude to map
   every field to a truthful answer from your profile, uploads your CV, and walks through
   multi-step forms. A cover letter is written only when the form has a field for it. By default
   it **stops before the final submit** and asks in the terminal: `y` submits, `s` skips the
   job, anything else leaves the tab open for you. At a login page or CAPTCHA it waits for you
   to clear it in the browser window and press Enter. `--auto` submits without asking; with
   `--headless` or no terminal it never waits and leaves those jobs for review instead.
6. **Report** – everything is tracked in a SQLite database (`data/jobcrane.sqlite`) and summarised
   in `data/report.md`.

## Desktop app

Jobcrane also comes as a desktop app for macOS (Intel and Apple Silicon), Windows, and Linux. It
needs no Node, pnpm, or terminal; the app window is the dashboard described below.

| System               | Download from the release page                                   | First launch                                                                                                                                                       |
| -------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS, Apple Silicon | `Jobcrane-<version>-arm64.dmg`                                   | Drag Jobcrane to Applications. The app is not signed yet, so macOS blocks it the first time: open System Settings → Privacy & Security and choose **Open Anyway**. |
| macOS, Intel         | `Jobcrane-<version>.dmg`                                         | As above.                                                                                                                                                          |
| Windows              | `Jobcrane-Setup-<version>.exe` (x64; Windows on Arm runs it too) | SmartScreen warns about an unknown publisher: choose **More info → Run anyway**.                                                                                   |
| Linux                | `Jobcrane-<version>.AppImage` or `jobcrane_<version>_amd64.deb`  | AppImage: make it executable and run it. `.deb`: `sudo apt install ./jobcrane_<version>_amd64.deb`.                                                                |

Releases: https://github.com/abdullahjavaid86/job-crane/releases

- **Your data** lives in the app's own folder (macOS `~/Library/Application Support/Jobcrane`,
  Windows `%APPDATA%\Jobcrane`, Linux `~/.config/Jobcrane`): `data/`, `cv.pdf`, `instructions.txt`.
- **Already used the terminal version?** On first launch the app offers to import a project
  folder: it copies `data/` (jobs, schedules, sign-ins, settings), your CV, `instructions.txt`, the
  API key, and the provider and model from `.env`. A CV or instructions already in the app are
  kept. Until the app has jobs or runs of its own, the tray's **Import from a project folder…**
  does the same.
- **It works like a desktop app:** a menu bar (⌘1–⌘5 or Ctrl+1–5 switch sections, ⌘, opens
  Settings, ⌘N starts a run), a right-click menu with spelling fixes in text fields, and the
  window's size and position remembered. On macOS the sidebar is translucent under the window
  buttons; on Windows the title bar buttons follow the light or dark theme. When a run needs your
  answer and the window is in the background, the dock icon shows a badge and bounces (Windows:
  the taskbar button flashes). Files the dashboard opens, such as a tailored CV, open in an app
  window.
- **API key:** Settings → API keys.
- **Browser:** the app keeps using the browser your sign-ins were saved in. A new setup uses the
  bot's downloaded Chromium if there is one, otherwise Google Chrome, otherwise Microsoft Edge. If
  the saved browser disappears, the run log says so (you may need to sign in again). With none of them, Settings → General offers **Download browser**
  (about 600 MB).
- **Closing the window** keeps Jobcrane running in the menu bar (macOS) or notification area, so
  schedules keep firing. The tray menu has **Open at login**, **Install the jobcrane command**, and
  **Quit**. Quitting stops an active run first.
- **The `jobcrane` command:** the tray item installs `jobcrane` for any terminal (macOS
  `/usr/local/bin`, after your password; Linux `~/.local/bin`; Windows on your user PATH). It runs
  the app's own copy of the bot on the app's data: `jobcrane report`, `jobcrane service install`, …
- **One copy per data folder:** if a dashboard is already running for the same data (the
  background service, or `jobcrane dashboard` in a terminal), the app opens it instead of starting
  a second one, so schedules never run twice.
- **Updates:** the app checks GitHub Releases on start and every 6 hours. On Windows and the
  AppImage it downloads the update and offers **Restart to update** in the tray (never during a
  run). On macOS (until the app is signed) and the `.deb` it tells you a new version is available
  and links to the download.

## Setup (terminal)

Requirements: Node 24+, pnpm, an Anthropic API key.

```bash
pnpm install
pnpm exec playwright install chromium
cp .env.example .env          # put ANTHROPIC_API_KEY in .env (or run `ant auth login`)
```

Upload your CV as a PDF in the dashboard (Settings → Your CV), or copy it to `./cv.pdf` (or
`./resume.pdf`). Nothing runs without one. Then edit `instructions.txt`. Plain English is fine:

```
Looking for contractual, full time, part time, remote or hybrid roles.
Base rate per hour should be more than 25 USD.
I am based in Pakistan; only consider jobs open to Pakistan or to freelancers from anywhere.
Only apply to jobs with fewer than 50 applicants.
```

## Usage

```bash
pnpm jobcrane run                       # profile → search → match → apply (review mode) → report
pnpm jobcrane run --auto --max 5        # submit up to 5 applications without stopping
pnpm jobcrane run --browser             # also search Indeed and Toptal in a visible browser
pnpm jobcrane run --no-apply            # stop after matching; read data/report.md

pnpm jobcrane profile --force           # re-analyse the CV / instructions
pnpm jobcrane search -s linkedin,remotive --limit 50
pnpm jobcrane match --max 30
pnpm jobcrane apply --max 3
pnpm jobcrane report
```

Global flags: `--headless` (browser without a window), `--provider anthropic|ollama`,
`--model <id>` (default `claude-opus-5` for Anthropic, `llama3.1` for Ollama; or set `JOBCRANE_MODEL`),
`--ollama-host <url>`.

### Using a local model with Ollama

No API key needed. Install [Ollama](https://ollama.com), pull a model, and point the bot at it:

```bash
ollama pull qwen3:4b-instruct             # 2.5 GB, the default for --provider ollama
pnpm jobcrane run --provider ollama
# or in .env:  JOBCRANE_PROVIDER=ollama  JOBCRANE_MODEL=qwen3:4b-instruct  OLLAMA_HOST=http://localhost:11434
```

Model suggestions, measured on an Intel i9 MacBook Pro (CPU only, no GPU offload) scoring one
job posting:

| Model               | Size   | Time per job | Notes                                                        |
| ------------------- | ------ | ------------ | ------------------------------------------------------------ |
| `qwen3:4b-instruct` | 2.5 GB | see below    | default; instruct variant, no "thinking", 256k context       |
| `qwen2.5:7b`        | 4.7 GB | ~110 s       | reliable JSON, good reasoning                                |
| `qwen3:8b`          | 5.2 GB | ~140 s       | thinking is turned off by the bot; otherwise several minutes |
| `gemma3:4b`         | 3.3 GB | untested     | Google, 128k context                                         |
| `llama3.2:3b`       | 2.0 GB | untested     | fastest; weakest reasoning                                   |

The first call also loads the model from disk and warms Ollama's prompt cache; later calls
reuse the cached profile prefix. Model size barely changes speed on CPU because prompt
processing dominates, so pick the 4B model unless you have a GPU. Expect a full run to take a
while: 60 jobs × ~75 s is over an hour for the matching stage, plus 3-6 calls per application. Lower `maxJobsToMatch` in `data/criteria.json`
or pass `match --max 15` to keep runs short. Apple-silicon Macs or a machine with a GPU are
5-10× faster.

How the bot keeps local models workable:

- Replies are **streamed**, so a slow model never trips Node's 5-minute connection timeout. The
  bot only gives up if Ollama sends nothing at all for `OLLAMA_TIMEOUT_MS` (default 20 minutes).
- Requests run **one at a time** (Ollama serves one request at a time by default anyway).
- **Thinking is disabled** for models that support it (Qwen3, DeepSeek-R1); reasoning tokens
  multiply latency on CPU with little gain for this task.
- Inputs are trimmed to ~6,000 characters per call and a 16k context is requested
  (`OLLAMA_NUM_CTX`).
- Structured output uses Ollama's `format` parameter with the same JSON schemas as the Anthropic
  path; replies are validated and retried once.
- Ollama cannot read PDFs, so the CV is converted to text with pdf-parse. Scanned image-only
  PDFs extract nothing; use a text PDF or a `.txt` CV.
- Form filling and matching quality is lower than with Claude. Keep review mode (the default)
  with local models rather than `--auto`.

## Portal notes

| Portal                                                                             | How                              | Applicant count                                          | Apply                                                                                                    |
| ---------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Remotive, RemoteOK, Himalayas, Arbeitnow, Jobicy, We Work Remotely, Working Nomads | public APIs / RSS                | not published                                            | company ATS via Playwright                                                                               |
| LinkedIn                                                                           | public guest search + job detail | **yes** ("Over 200 applicants", "Be among the first 25") | Easy Apply or external ATS; needs you logged in                                                          |
| Indeed                                                                             | Playwright, `--browser`          | not published                                            | Indeed Apply; needs you logged in                                                                        |
| Toptal                                                                             | Playwright, `--browser`          | not published                                            | listed for information; applying requires joining the Toptal network, so these are always `needs_manual` |
| Y Combinator (`ycombinator`)                                                       | public role pages + job pages    | not published                                            | YC account: sign in once (Settings → Job sites)                                                          |
| Hacker News "Who is hiring" (`hackernews`)                                         | Algolia API, newest thread       | not published                                            | the post's first link; often an email, then `needs_manual`                                               |
| Wellfound (`wellfound`)                                                            | public role pages + job pages    | not published                                            | Wellfound account: sign in once                                                                          |
| Greenhouse, Lever, Ashby                                                           | public board APIs, per company   | not published                                            | the company's application form; list the companies in Settings → Job sites                               |
| Adzuna, Jooble, Findwork                                                           | APIs with a free key             | not published                                            | the posting's link; add the keys in Settings → API keys                                                  |

Only LinkedIn publishes applicant counts, so the "fewer than 50 applicants" rule is enforced
strictly there. For other portals the count is unknown; the default
(`applyWhenApplicantsUnknown: true`) lets them through. Set it to `false` in
`data/criteria.json` to only apply where the count is known.

Sources that need a key or a company list are skipped until they have one (the run log says
so); naming one in `--sources` before it is set up is an error that says what is missing. YC and
Wellfound are searched by role page, chosen from your search terms (engineering terms → software,
frontend, backend, full-stack, DevOps, or mobile pages; design, product, data, marketing, sales).
Wellfound sometimes answers with a bot check; the run keeps what it already found.

**Signing in.** Settings → Job sites lists YC, Wellfound, LinkedIn, and Indeed. **Sign in** starts
a run that opens the bot's browser at the site's sign-in page; sign in (two-factor too), press
**Done**, and the bot checks a members-only page and shows the result. The session lives in the
bot's browser profile (`data/browser-profile`), like a normal browser; no password is stored.
From a terminal: `pnpm jobcrane login yc` (or `wellfound`, `linkedin`, `indeed`).

**Keys.** Adzuna (developer.adzuna.com), Jooble (jooble.org/api/about), and Findwork
(findwork.dev/developers) keys are saved in `data/jobcrane.sqlite` on this computer, are never sent
back to the page (it shows only the last 4 characters), and never appear in run logs.

Indeed sits behind Cloudflare and frequently shows a "verify you are human" check to
automated browsers. The bot waits up to 90 seconds for you to solve it in the window. Toptal
is a vetted network, not an open board. LinkedIn's and Indeed's terms of service prohibit
automation; use `--browser` and LinkedIn applying at your own risk of account restrictions.

## Dashboard

```bash
pnpm jobcrane dashboard            # http://127.0.0.1:4310
```

A local web app (no build step, no external assets, bound to 127.0.0.1) that works on desktop
and phone widths. Runs and schedules live in the dashboard process, not the browser tab:
closing the tab changes nothing, but closing the terminal stops them. To keep it going without
a terminal, run it as a background service.

**Appearance** (Settings → General): System (default, follows the computer's light or dark
setting), Dark, or Light. The desktop app's window follows it too.

### CV

Settings has two sections: **General** (your CV, how runs work, what to look for) and
**Password and security**. General opens with **Your CV**: the current file and an upload button (PDF, 10 MB at most). An
upload replaces `./cv.pdf`; the next run reads it again, or press **Read CV now**. Until a CV
exists, every page shows a banner, start buttons are disabled, and schedules are recorded as
skipped.

### Password and lock

Off by default. Turn it on in Settings → Password and security (`#/settings/security`). With a
password:

- every new tab asks for it (a reload keeps the tab open);
- the dashboard locks after 15 minutes without activity (change it, or 0 for never);
- optionally it locks when you switch to another window or tab, after a short delay;
- changes to settings, search, schedules, and your CV ask for it again (then not for 5 minutes);
- the "waiting for you" notification leaves out the question.

While locked, the page holds no data, and hiding the lock screen (for example in developer tools)
reloads the page. The dashboard also locks while the browser's developer tools are open; set
`JOBCRANE_ALLOW_DEVTOOLS=true` in `.env` to allow them while developing. These two are deterrents: a
page cannot reliably detect developer tools, and anyone can switch the check off. What actually
protects the data is the server, which refuses every request from a locked tab.

It locks the dashboard only. The files in `data/`, `.env`, and the `jobcrane` terminal commands stay
open to anyone signed in to your Mac. Forgot it? `pnpm jobcrane password reset` removes it.

### Background service: Jobcrane Node Service (macOS)

```bash
pnpm jobcrane service install              # start now and at every login (--port to change it)
pnpm jobcrane service status               # running? which pid and URL
pnpm jobcrane service uninstall            # stop it and remove it from login
```

This installs **Jobcrane Node Service**:

- a small app, `~/Applications/Jobcrane Node Service.app`, so macOS lists the background item
  under that name (Login Items, the "background item added" notice) instead of "node".
  Opening it shows the dashboard in your browser.
- a launchd agent, `~/Library/LaunchAgents/com.jobcrane.node-service.plist`, that runs the
  dashboard through that app from this folder, restarts it if it crashes, and writes its output
  to `data/logs/dashboard.log`. The process shows as "Jobcrane Node Service" in Activity Monitor.

`uninstall` removes both. Stop the terminal dashboard first; both cannot use the same port.
The service reads `.env` like the terminal does, so keep `ANTHROPIC_API_KEY` there rather than
only in your shell. It records the current Node path, so run `install` again after switching
Node versions.

When a run started with "Ask me here" needs a decision (a login, a CAPTCHA, "submit this
application?"), you get a macOS notification with the question and the dashboard link, so you
know even with the tab closed. The run waits until you answer, and holds back scheduled runs
meanwhile. Turn the notification off in Settings.

- **Overview** – your pipeline as a rotating 3D funnel (one particle per job, by stage: seen,
  filtered out, scored, queued, applied), the applications waiting on you, quick-start buttons,
  and recent runs.
- **Jobs** – every scored job, paged, filtered (view, board, status, minimum score), searched,
  and sorted on the server; your filters are remembered in the browser. _Details_ opens the
  points to bring up, the gaps to be ready for, a CV tailored to the job, a cover letter you
  can write, edit, copy or rewrite, your contact details as copy buttons, your notes on the
  job (add, edit, delete; stored in `data/jobcrane.sqlite`), and what the bot logged. The
  application link and a status menu stay pinned at the bottom; the menu only offers
  statuses the job is not already in.
- **Runs** – start any command (full pipeline, read CV, search, score, apply, tailor CVs,
  report) with its options and watch the live log. When the bot needs a decision (a login,
  a CAPTCHA, "submit this application?") the question appears here and on every page, with
  answer buttons. Stop a run at any time; past runs keep their logs.
- **Schedules** – run any command on a cron timetable (presets or your own expression, with a
  time zone and a preview of the next runs). Schedules never wait for answers: anything that
  needs you is left for review. They are stored in `data/jobcrane.sqlite`.
- **Settings** – model provider and model, tailored CVs on or off, hidden browser,
  notifications when a run is waiting for you, and every search criterion from
  `data/criteria.json`.

Only one bot run goes at a time, wherever it was started. Every command that does work takes
a lock (`data/run.lock`): the dashboard disables its start buttons and says what is running, a
schedule that fires during a run is recorded as skipped, and a second terminal command stops
with a message. `report` and `dashboard` don't need the lock. A lock left by a crashed process
is reclaimed automatically.

The apply/skip decision is computed from the stored verdict fields against the **current**
`minMatchScore`, so lowering the threshold re-qualifies jobs that were scored earlier without
re-running the model.

## Tailored CVs

When a form asks for a CV, the bot uploads one tailored to the job (turn this off in Settings
or with `--no-tailor-cv`). The first time, your `cv.pdf` is transcribed into
`data/cv-base.json`; fix anything the transcription got wrong there and your edits are kept
until the PDF changes. For each job the model reorders and rewords that content for the
posting, and code then puts back your name, contacts, roles, dates, education, and earlier
roles from the original and drops any skill, project, or headline part that is not in your CV.
The result is rendered in your CV's layout (centred name and rule, blue section headings,
serif body) to `data/cvs/<job>/<Your-Name>-CV.pdf`. If tailoring fails, the original CV is
uploaded and the application notes say so.

```bash
pnpm jobcrane cv                 # tailored CVs for the top 5 queued jobs
pnpm jobcrane cv linkedin:123    # for specific jobs
pnpm jobcrane cv --force         # rewrite existing ones
```

## Data

```
data/
  profile.json      structured profile extracted from your CV
  criteria.json     search criteria (edit by hand if you like)
  jobcrane.sqlite     all jobs seen, prefilter rejections, match verdicts, applications
                    plus dashboard settings, schedules, and run logs
                    (tables: jobs, matches, applications, notes, rejected, meta, settings, schedules, runs)
  cover-letters/    one tailored cover letter per application
  cv-base.json      your CV as data (edit to fix the transcription)
  cvs/              one tailored CV per job
  run.lock          present while a bot command is running
  dashboard.json    the running dashboard's port, so the app and terminal share one dashboard
  logs/             dashboard.log from the background service
  screenshots/      review / submitted / error screenshots
  report.md         latest summary
  browser-profile/  persistent Chromium profile (your logins)
```

Delete `data/jobcrane.sqlite` to start fresh (the bot will re-see and re-match every job). The
database uses Node's built-in `node:sqlite`, so there is nothing extra to install.

Handy queries:

```bash
sqlite3 data/jobcrane.sqlite "select score, recommendation, title, company from matches join jobs on jobs.id = job_id order by score desc limit 20"
sqlite3 data/jobcrane.sqlite "select status, count(*) from applications group by status"
```

## Development

```bash
pnpm check        # tsc --noEmit, oxlint, oxfmt --check, vitest
pnpm test
pnpm build        # compile to dist/ (what the desktop app runs)
pnpm app:dev      # build, then open the desktop app on this machine
pnpm dist:mac     # installers in release/ (also dist:win, dist:linux; each on its own OS)
JOBCRANE_E2E_ELECTRON=1 pnpm vitest run tests/electron.e2e.test.ts   # app tests (opens windows)
node scripts/smoke-app.mjs release/mac/Jobcrane.app/Contents/MacOS/Jobcrane  # packaged-app check
```

### Releasing a version

Releases are automatic. Every push to `main` builds and tests the installers on macOS, Windows, and
Ubuntu (the **Desktop app** workflow). When all three pass and `package.json` has a version with no
release yet, the workflow publishes release `v<version>` with the installers and the `latest*.yml`
update files; installed apps see it at their next check. So to release: raise the version in the
pull request (see `docs/versioning.md`) and merge it. A version like `1.2.0-beta.1` is published as
a pre-release, which installed apps don't update to.

Signing is optional. With the repository secrets `CSC_LINK` and `CSC_KEY_PASSWORD` (macOS, an
Apple Developer ID certificate) or `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` (Windows), the
workflow signs the installers; signed macOS builds can then update themselves in place.

Local builds land in `release/`. `pnpm clean:releases` moves the builds of older versions to the
Trash and keeps the current one (`pnpm clean:releases --dry-run` lists them first). The macOS
installer window uses `build/background.png`; `node scripts/icons.mjs` redraws it with the logo
and icons.

Tests cover salary parsing, prefilter rules, every portal's response mapping (recorded
fixtures), the LinkedIn HTML parsers, the state store, the matcher with a fake Claude client,
and the form filler against a real page in headless Chromium. Anything that talks to the live
API or portals is exercised manually, not in the suite.

## Costs

Each scored job is one Claude call with the profile cached; each application is roughly one call
per form page, plus one for the cover letter when the form asks for one (two if the first draft
uses stock phrases and gets rewritten). `maxJobsToMatch` (default 60) and
`maxApplicationsPerRun` (default 10) in `data/criteria.json` cap a run.

## License

MIT. See [LICENSE](LICENSE).
