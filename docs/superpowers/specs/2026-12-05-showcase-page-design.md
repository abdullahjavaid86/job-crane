# Showcase page

## Goal

One static page (`site/index.html`) that presents the project: what it does, its main features,
the platforms, and that it is an open source hobby project that welcomes suggestions, bug reports
and fixes, security reports, and feature requests. It links to the GitHub repository.

## Decisions

- **Looks like the app**: the dashboard's colour tokens (navy ground, `#7fa6ff` accent, status
  colours), its display and body fonts, panel radius, chips, and the brand mark. Dark by default
  with the same light palette; a System / Dark / Light switch like Settings → Appearance
  (remembered in `localStorage`, page still works without it).
- **Interactive, in one place**: a sample run plays in a replica of the Overview: the funnel counts
  up, the run log streams, and the run stops to ask "Submit this application?"; the visitor's answer
  decides the result. Below it, a feature panel with tabs (Search, Score, Tailored CV, Schedules,
  Private): toggle job boards, drag the lowest match score and watch which sample jobs queue, flip
  a CV bullet between original and tailored, switch a schedule on.
- Clearly labelled as a sample run; no invented usage numbers or testimonials.
- **Self-contained**: one HTML file, inline CSS and JS, system fonts, no external requests, so it can
  be hosted anywhere (GitHub Pages, cranedev.com) or opened from disk.
- Platforms: macOS (Apple silicon and Intel, .dmg), Windows x64 (installer), Linux x64 (AppImage,
  .deb), and the terminal version (Node.js). Download links go to GitHub Releases; the builds are
  unsigned, and the page says what that means on first open.
- Contributions: issues for suggestions, bugs, and feature requests; pull requests for fixes;
  security problems through GitHub's private vulnerability reporting, not public issues.

## Non-goals

- Hosting or a deploy workflow (separate decision: GitHub Pages or cranedev.com).
- A build step, analytics, or third-party assets.

## Testing

Headless browser: no page errors, no horizontal scroll at 390 px and 1280 px, the sample run reaches
its question and both answers finish it, tabs and controls work by keyboard, reduced motion shows
the final state without animation, both themes.
