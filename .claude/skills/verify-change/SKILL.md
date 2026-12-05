---
name: verify-change
description: Use before reporting any change in this repo as done - runs the checks, a real-browser check for dashboard work, and confirms docs and the plan tracker are current.
---

# Verify a change

1. `pnpm check` must pass with zero warnings. Paste the failing output if it does not.
2. Dashboard work: test the real page in headless Playwright (the project already depends on it).
   - Copy the data: `cp -R data "$SCRATCH/data-copy"`, then
     `JOBCRANE_DATA_DIR="$SCRATCH/data-copy" pnpm jobcrane dashboard --port 4399` in the background.
     Never use port 4310 or the live `data/`.
   - Script the flow with `chromium.launch()`, collect `pageerror` and console errors (expect none),
     check `document.documentElement.scrollWidth <= innerWidth` at 390 px and 1280 px, and take
     screenshots to look at.
   - Stop the dashboard afterwards.
3. For behaviour that tests cannot reach (launchd, notifications), run it once for real with a
   throwaway label or port, and clean up.
4. Tick the plan's checkboxes, update `docs/memory.md`, README, and `docs/roadmap.md`.
5. Report only what a tool result in this session shows; say what was not verified.
