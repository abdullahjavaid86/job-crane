# Agent instructions

Read `docs/memory.md` first: it describes the architecture, data, processes, and conventions, so you
do not need to scan the code to orient yourself. Then read only the files your task touches.

## Workflow for every milestone or non-trivial task

1. **Spec** in `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`: goal, non-goals, behaviour,
   API, testing. Short; decisions, not prose.
2. **Plan** in `docs/superpowers/plans/YYYY-MM-DD-<topic>.md`: tasks with exact files, interfaces,
   and checkbox steps (test first, then code, then verify).
3. **Track**: add the milestone to `docs/roadmap.md`. Tick each plan checkbox as soon as that step is
   done, in the same working session, so anyone can see what is done and what is left.
4. **Build** test-first. Run `pnpm check` after each task.
5. **Verify in a real browser** for any dashboard change (headless Playwright against a dashboard
   started on a spare port with a copy of `data/`; never the user's live data or port 4310).
6. **Close out**: update `docs/memory.md`, the README, and the roadmap status.

Small fixes (one file, obvious change) skip the spec and plan but still need tests.

Every pull request that changes what users get raises the version in `package.json` once,
following `docs/versioning.md` (MAJOR breaks, MINOR adds, PATCH fixes).

## Commands

- `pnpm check`: typecheck, lint (oxlint), format check (oxfmt), tests (vitest). Must pass with zero warnings.
- `pnpm fmt`: format. `pnpm vitest run tests/<file>.test.ts`: one test file.
- `pnpm jobcrane dashboard --port <n>`: run the dashboard. `JOBCRANE_DATA_DIR=<dir>` points it at other
  data; `JOBCRANE_HOME=<dir>` points it at another app home (data, CV, instructions).
- `pnpm build`: compile to `dist/`. `pnpm app:dev`: build and open the desktop app.
- `JOBCRANE_E2E_ELECTRON=1 pnpm vitest run tests/electron.e2e.test.ts`: desktop app tests (after
  `pnpm build`; they open real windows). `pnpm dist:mac` (or `dist:win`, `dist:linux`) builds
  installers into `release/`; `node scripts/smoke-app.mjs <app executable>` checks a packaged app.
  `pnpm clean:releases` moves builds of older versions out of `release/` (`--dry-run` lists them).
  `node scripts/icons.mjs` redraws the logo, app and tray icons, and the installer background.

## Rules

- pnpm only; pin exact versions; look up the current version before adding a dependency, and justify
  every new one. Prefer Node built-ins.
- Never push to `main`; feature branches and PRs. Commit only when asked.
- A commit reaches `main` only after the "Desktop app" workflow passed on macOS, Windows and Linux
  for that exact commit on a branch (every branch push runs it). Local checks on one machine are
  not enough. The pre-push hook (`scripts/ci-gate.mjs`, installed by `prek install`) refuses
  anything else, except docs-only changes. Merge with `--ff-only` so `main` gets the tested commit.
- Never commit secrets (`.env`, `data/`, `cv.pdf` are gitignored).
- Never `rm -rf`; use `trash`.
- Validate at boundaries with zod; keep the dashboard `guard()` on every route; every new `/api`
  route goes through the auth check unless it is explicitly `open`.
- Test edges and errors, not just the happy path. Mock only slow, external, or non-deterministic things.
- Replace, don't deprecate: remove old code paths when replacing them.
- Comments explain why, not what. No commented-out code.
- Plain, factual wording in UI copy, commits, and PRs.
