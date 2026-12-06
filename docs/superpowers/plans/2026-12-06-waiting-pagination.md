# Waiting Pagination Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** "Waiting on you" shows 3 at a time with cursor paging.

**Spec:** `docs/superpowers/specs/2026-12-06-waiting-pagination-design.md`

### Task 1: Store

**Files:** `src/store/state.ts`, `tests/state.test.ts`

**Produces:** `StateStore.openApplicationsPage(q: { limit: number; after?: Cursor; before?: Cursor }):
{ items: ApplicationRecord[]; total: number; next: Cursor | null; prev: Cursor | null }` with
`Cursor = { at: string; jobId: string }`; `encodeCursor` / `decodeCursor` (base64url JSON, zod).

- [x] Failing tests: 7 open + 2 resolved → pages 3/3/1 forward, back again, ties on `at`, empty.
- [x] Implement, index `applications_at`.
- [x] Tests pass.

### Task 2: Route

**Files:** `src/dashboard/server.ts`, `tests/dashboard.test.ts`

- [x] Failing tests: shape, default limit 3, following `next` then `prev`, 400 for a bad cursor,
      for both `after` and `before`, and for limit 0 / 51.
- [x] Implement; tests pass.

### Task 3: Page

**Files:** `src/dashboard/public/app.js`, `src/dashboard/public/app.css`, `tests/electron.e2e.test.ts`

- [x] Failing app test: 3 items shown, "1–3 of 10", → to the end, ← back.
- [x] Implement the panel, remove `capLists` / `data-max-items`; test passes.

### Task 4: Verify and close out

- [x] Headless browser at 1440 and 390, both themes, no errors.
- [x] `pnpm check`, all app tests; version 1.2.0; `docs/memory.md`, roadmap.
