# Brief for a building sub-agent (lean runs)

The lead's run is lean (owner, 2026-12-10): build and ship. You build the rows you are given of the list the lead
names (e.g. `docs/briefs/fixes-2.md`).

**Where.** The worktree `/home/dadmin/projects/thirdlight-p45`, on the branch the lead names (already built,
npm installed). Work and push only there. Never build or test in `/home/dadmin/projects/thirdlight` (production).
Game repos (`~/projects/temporal`, `sprout`, `thirdlight-demo`, `top-reborn-client`, ...) are read only: read their
reports to understand a fix, never edit them. Never touch `~/thirdlight`. Never write to `/tmp`:
`export TMPDIR=$HOME/.cache/tmp` in every shell. Every command is one blocking call: prefix it with `timeout 540` and
set the tool timeout to 600000. No `run_in_background`, no Monitor, no timers, no sub-agents of your own.

**Read first.** `AGENTS.md` (no history comments or phase numbers in source comments, constants defined once, file
and function size limits, role traits, boundaries, canonicalizers field by field, the export scan), the list, and the
manual pages and code of the system you change. `docs/architecture/voxel-engine.md` §6 and
`docs/decisions/owner-decisions.md` as needed.

**How.**
- Build each row complete: schema and commands, runtime/host, editor, exporter, tests, docs as it needs. No
  placeholder code. Unit tests at the boundary (real workers, servers and files where claimed; counts, not timings;
  no pixel bounds).
- You make internal calls yourself; note each in one line under the list's table.
- Per row: run the unit tests you touched (`npx vitest run <files>`), `npm run build`, `npm run lint`. Do not run
  `tools/gate.sh`, pictures, perf rounds or reviews.
- When a row is done: set its State to "done — <one short line>, <commit>". Commit with a clear message ending with
  the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, then `git push`. Commit and push each green
  row at once.
- Append one line per step to `/home/dadmin/projects/thirdlight-p45/progress.txt` (git-excluded), and read it at the
  start: earlier agents' lines are there.
- Scope is fixed. Something new or out of scope: one line under `docs/roadmap.md`'s "noted for after".
- What you cannot verify (browser-only behaviour, hand runs) is "unverified" in the row; never invent results.
- A fix closes a D-row in `docs/audit-2026-09-22.md` if one exists (set its status).
- `df -h /` before any heavy run; delete caches you made and no longer need.

**Your final answer to the lead.** Per row: what was built (files), tests (counts passed), commits, what is left
unverified or broken, and any API added (exact signatures). Under 60 lines.
