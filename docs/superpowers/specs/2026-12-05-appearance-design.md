# Appearance setting

Plan: `docs/superpowers/plans/2026-12-05-appearance.md`

## Goal

Choose the dashboard's colours in Settings → General: **System** (default), **Dark**, or **Light**.
In the desktop app the choice also sets the window's own theme (sidebar material, title bar).

## Non-goals

- Per-browser or per-tab choices: one choice per data folder, shared by the app and the browser.
- Other themes or accent colours.

## Behaviour

- Stored in `ControlStore` settings key `appearance` as `"system" | "dark" | "light"`; missing or
  unreadable means `"system"`.
- `GET /api/auth` (open) reports `appearance`, so the page applies it before the shell shows, even on
  the lock screen. `PUT /api/appearance` `{ appearance }` saves it (normal auth; not `sensitive`: it
  only changes colours, and asking for the password again for that would be in the way).
- Page: `html[data-theme="dark"|"light"]` overrides `prefers-color-scheme`; System removes the
  attribute. The choice applies at once, without a reload. Panel copy: "Appearance", options
  "System", "Dark", "Light", hint "System follows your computer's light or dark setting."
- App (`electron/main.ts`): sets `nativeTheme.themeSource` from `GET /api/auth` when the server
  starts or is attached, after a successful `PUT /api/appearance` from its window, and when the
  window gains focus (a change made in a browser tab). Windows' title bar buttons already follow
  `nativeTheme`.

## API

| Method | Path              | Body                                        | Returns           |
| ------ | ----------------- | ------------------------------------------- | ----------------- |
| GET    | `/api/auth`       | —                                           | adds `appearance` |
| PUT    | `/api/appearance` | `{ appearance: "system"\|"dark"\|"light" }` | `{ appearance }`  |

## Testing

- `tests/control.test.ts`: default, round trip, unreadable value.
- `tests/dashboard.test.ts`: `/api/auth` reports it; PUT saves; bad value and unknown field → 400;
  `tests/dashboardAuth.test.ts`: PUT needs a session when a password is set.
- `tests/desktopWindow.test.ts`: `themeSource(value)` maps the API value, anything else → `"system"`.
- `tests/electron.e2e.test.ts`: choosing Light in Settings sets `nativeTheme.themeSource` and the
  page's `data-theme`; System clears it.
- Headless browser: the three options switch colours in the browser dashboard, at 390 px and 1280 px.
