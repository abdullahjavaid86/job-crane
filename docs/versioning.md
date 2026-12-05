# Versioning

Jobcrane uses three-part versions, `MAJOR.MINOR.PATCH`, in `package.json` (`"version"`). The
version is what the app shows (sidebar `v<version>`, About box), what the installers are named
after, and what the updater compares: an installed app updates only to a higher version.

## Which part to raise

Look at everything that changed since the last release and raise the part for the biggest change.

| Change                                                                      | Raise     | Example       |
| --------------------------------------------------------------------------- | --------- | ------------- |
| Something a user or their setup relies on stops working without them acting | **MAJOR** | 1.4.2 → 2.0.0 |
| A new thing a user can do or see, and nothing existing breaks               | **MINOR** | 1.4.2 → 1.5.0 |
| A fix, with no new behaviour                                                | **PATCH** | 1.4.2 → 1.4.3 |
| Nothing a user gets changes                                                 | none      |               |

**MAJOR** (breaking):

- Data an older version wrote can't be read, or needs a manual step (a renamed or reshaped
  database, settings, or data file).
- A command, flag, environment variable (`JOBCRANE_*`), settings key, or `/api` route is removed or
  renamed.
- A platform, architecture, or minimum OS / Node.js version is dropped.

**MINOR** (features):

- A new page, setting, command, job source, run type, or menu item.
- A new database table or settings key that older data upgrades into without anyone acting.
- A visible change in how something works (a new layout, a new default) that breaks nothing.

**PATCH** (fixes):

- Bug fixes, security fixes, and dependency updates.
- Wording, styling, and performance changes that add nothing new.

**No change:** tests, docs, CI, build scripts, and refactors that change no behaviour.

## How to apply it

- One raise per pull request, decided before merge: compare `package.json` on the branch with
  `main`. If the branch already raised the version enough for its biggest change, leave it; raise
  it further only when a bigger kind of change is added (a PATCH branch that gains a feature
  becomes MINOR). Never raise it twice for the same release.
- Raising MINOR resets PATCH to 0 (1.4.2 → 1.5.0); raising MAJOR resets both (1.4.2 → 2.0.0).
- Edit `"version"` by hand, or with `pnpm version <major|minor|patch> --no-git-tag-version`.
- Merging is releasing: when a push to `main` builds on all three systems and its version has no
  release yet, CI publishes release `v<version>` (and creates that tag). A version raise is
  therefore a release decision; never raise it in a change that isn't ready to ship. Versions are
  never reused or lowered once released.
- Test builds use a pre-release suffix: `2.0.0-beta.1`, `2.0.0-beta.2`, then `2.0.0`. They are
  published as GitHub pre-releases, which the updater ignores, so installed apps only move to full
  releases.
- Breaking changes made before the first release (no `v*` release yet) don't count: there is no one
  to break.
- After a raise, say so in the summary to the user, with the reason ("MINOR: adds the Appearance
  setting").
