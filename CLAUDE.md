@AGENTS.md
@docs/memory.md
@docs/versioning.md

# Claude Code specifics

Always load the skills that match the task before starting it (Skill tool). Project skills live in
`.claude/skills/`; process skills come from the superpowers plugin.

| Task                                              | Load                                                                 |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| New milestone or feature: write the spec and plan | `milestone-planning`, then `superpowers:writing-plans`               |
| Carrying out a plan                               | `superpowers:executing-plans`, `superpowers:test-driven-development` |
| Any dashboard API route or page change            | `dashboard-feature`                                                  |
| Database tables, settings keys, data files        | `storage-change`                                                     |
| Before saying work is done                        | `verify-change`, `superpowers:verification-before-completion`        |
| A bug or a failing test                           | `superpowers:systematic-debugging`                                   |
| Visual or layout work on the dashboard            | `frontend-design:frontend-design`                                    |
| Reviewing a change                                | `code-review`                                                        |
| Anything touching the Claude API or models        | `claude-api`                                                         |

## Worktrees

Do not create a git worktree unless the task needs one (for example, parallel jobs that would
otherwise edit the same checkout). When work in a worktree is finished, push its branch, open the
PR, and then delete the worktree.
