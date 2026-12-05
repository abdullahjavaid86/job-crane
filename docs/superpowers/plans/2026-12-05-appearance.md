# Appearance Setting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A System / Dark / Light choice in Settings → General that the page and the app window follow.

**Architecture:** One `ControlStore` setting, reported by the open `GET /api/auth` and saved by
`PUT /api/appearance`. The page sets `html[data-theme]`; the app sets `nativeTheme.themeSource`.

**Spec:** `docs/superpowers/specs/2026-12-05-appearance-design.md`

## Global Constraints

- Values exactly `"system" | "dark" | "light"`; default `"system"`.
- Option order and labels: System, Dark, Light.
- `pnpm check` with zero warnings after each task.

## Review Focus

- A stored value that is not one of the three → System everywhere (store, page, app).
- The app attached to a dashboard started from a terminal still follows the choice.
- A change made in a browser tab reaches the open app window (on focus).

---

### Task 1: Store and API

**Files:** `src/store/control.ts`, `src/dashboard/server.ts`, `tests/control.test.ts`,
`tests/dashboard.test.ts`, `tests/dashboardAuth.test.ts`

**Produces:** `Appearance` (zod enum) and `ControlStore.getAppearance(): Appearance`,
`setAppearance(v: Appearance): void`; `GET /api/auth` → `appearance`; `PUT /api/appearance`.

- [x] Failing tests: default `"system"`, round trip, unreadable stored value → `"system"`; auth
      reports it; PUT saves and returns it; `{appearance:"blue"}` and `{appearance:"dark",x:1}` → 400;
      PUT without a session when a password is set → 401.
- [x] Run them: FAIL.
- [x] Implement.
- [x] Run them: PASS; `pnpm check`.

### Task 2: Page

**Files:** `src/dashboard/public/app.js`, `src/dashboard/public/app.css`

- [x] CSS: light tokens under `@media (prefers-color-scheme: light) :root:not([data-theme="dark"])`
      and `:root[data-theme="light"]`.
- [x] `applyAppearance(value)` sets or removes `data-theme`; called from the auth bootstrap and after
      saving. The funnel's dark check reads the effective theme.
- [x] Settings → General: an "Appearance" panel with three radios, saved on change.
- [x] `pnpm check`.

### Task 3: App window

**Files:** `electron/window.ts`, `electron/main.ts`, `tests/desktopWindow.test.ts`,
`tests/electron.e2e.test.ts`

**Produces:** `themeSource(value: unknown): "system" | "dark" | "light"` in `electron/window.ts`.

- [x] Failing tests: `themeSource` maps the three values, anything else → `"system"`; e2e: choosing
      Light sets `nativeTheme.themeSource` to `"light"` and `data-theme="light"`; System → `"system"`
      and no attribute.
- [x] Run them: FAIL.
- [x] Implement: read `/api/auth` at server ready or attach, after a 200 `PUT /api/appearance`
      (`session.webRequest.onCompleted`), and on window focus.
- [x] Run them: PASS; `pnpm build`; app tests; `pnpm check`.

### Task 4: Verify and close out

- [x] Headless browser on a spare port with throwaway data: each option switches colours; 390 px and
      1280 px without horizontal scroll; no page errors.
- [x] Real app window screenshot in Light and Dark.
- [x] `docs/memory.md` (settings key, route), README (Settings → General), `docs/roadmap.md`.
