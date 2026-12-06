# "Waiting on you": three at a time, cursor pagination

Plan: `docs/superpowers/plans/2026-12-06-waiting-pagination.md`

## Goal

The Overview's "Waiting on you" panel shows 3 applications at a time and pages through the rest
with a cursor, so a long list never makes the panel tall.

## Decisions

- "Open" means any status except `applied` and `skipped` (as the page filtered before).
- Order: newest first, `at DESC, job_id DESC` (the job id breaks ties, so the order is total).
- Cursor: the `(at, jobId)` of a page's last (`next`) or first (`prev`) item, base64url JSON,
  opaque to the page. Keyset paging stays correct while items are added or resolved, unlike offsets.
- `GET /api/applications` becomes the paged list (its only caller was this panel):
  query `limit` (1–50, default 3), at most one of `after` / `before` (a cursor); response
  `{ items, total, next, prev }` (`next`/`prev` are cursors or `null`). Bad cursor or both given → 400.
- Page: ← newer / → older icon buttons and "1–3 of 9". Paging re-renders only the panel; acting on
  an item reloads the same page (an emptied last page steps back one page).
- Index `applications_at` on `(at, job_id)`.
- Replaces the 5-item scrolling cap (`data-max-items`, `capLists`), which is removed.
- Version: MINOR (a visible change to how the Overview works, with the new hero layout) → 1.2.0.

## Testing

`tests/state.test.ts`: pages of 3 forward and back, ties on `at`, empty, bad cursor.
`tests/dashboard.test.ts`: the route's shape, cursors, 400s. App test: 3 shown, paging to the end
and back, counter text. Headless browser at 1440 / 390.
