# Handoff: phase 64 (quit, fewer set draws, static map steps)

For a fresh lead session. The plan is `docs/plan-phase-64.md`; the reviewer approved it with changes, and its
verdict is binding. The owner answers its five decisions (§8) before 64.0 starts. If he answered "defaults", log them
in `docs/decisions/owner-decisions.md` in the opening commit.

## State on 2026-12-18

- Main head: phase 63 merged and deployed (cd7e094ae), plan 64 plus its review (4a075722b), and this brief.
  `thirdlight.service` runs main's `dist/`.
- Backups in `~/backups`: thirdlight-pre-61-20261217, -pre-62-20261217, -pre-63-20261218. Keep 3: delete the
  oldest before writing a new one.
- Disk: 50 GB free. It has dipped to 11 GB on this shared host.
- Open rows this phase works on:
  - D1751: a first render per object, which fix 5 addresses.
  - D1700: draws in the main pass.
  - D1704: static map steps, about 50 a minute at about 12.7 ms.
  - Also open: D1650, D1651 and D1553.
  - Reserve D1800–D1849 for branch `phase-64`.
- Phase 63 readings on this host, from a town walk: the page is about 23 ms, the first render 9–10 ms with about
  940 render objects, and the second render 1.1 ms.
- The untracked `compose.mts` in main is not ours. Leave it.

## Order

1. 64.0 opening:
   - Check three.js and assess it; never update.
   - Reserve the D-rows.
   - Read whether this host's Iris Xe offers `indirect-first-instance`; if not, stop before 64.2 and tell the owner.
2. 64.1 U15 quit, first. Prove the shell's exit path (`window.close()` under Xvfb) before building the rest.
3. 64.2–64.6 fix 5.
4. 64.7 D1704.
5. 64.8 the after bench and docs.
6. One gate check, then merge and ship.

Per the reviewer's R9, if fix 5 runs long, 64.7 is still built and the rest of fix 5 moves to the next phase. Fix 5 is
never merged half done.

## Lean run pattern

- Worktree `/home/dadmin/projects/thirdlight-p45` on a new branch `phase-64` from main. Set it up with
  `NODE_ENV=development npm ci --include=dev`, then `npm run build`.
- Builder sub-agents run in the foreground (`run_in_background: false`), one at a time. Brief them with
  `docs/briefs/lean-agent-brief.md` plus the plan items you give them. A cut agent is replaced by a fresh one that
  reads git state and `progress.txt`; it is never resumed by message.
- Unit tests by counts, never timings.
- One `tools/gate.sh start check` before the merge, then repeat bounded `timeout 540 tools/gate.sh wait`. On a red,
  fix it, then run `tools/gate.sh check --failed`. No reruns to see whether a test passes.
- Benches run on this host, which is the same hardware as Steam-CT: an Iris Xe and an i5-12600H. Never test on
  Steam-CT (owner 2026-12-18). User scopes need `XDG_RUNTIME_DIR=/run/user/1000`; linger is enabled.
- Questions about formats, architecture or security go to an independent reviewer sub-agent (model `fable`, in the
  foreground). Follow its verdict and record it in the plan.

## Ship

1. `df -h /`.
2. Back up `~/thirdlight` to `~/backups/thirdlight-pre-64-<date>`, keeping 3.
3. `git merge --no-ff phase-64` into main. Run `npm ci` if the lockfile changed, then `npm run build`.
4. `sudo -n systemctl restart thirdlight.service || systemctl --user restart thirdlight.service`, then confirm :8501
   answers 200.
5. Push.
6. Delete the worktree, the branch (local and remote) and the build output.
7. Update STATUS, the roadmap (item 31), the plan's Progress and Results, the register, and the TOP answer
   `docs/requests/top-reborn-<date>.md` for U15.
8. Update memory `fixes8-phase60-run.md`.
9. Summarize to the owner: what he would notice in a game, and what is unverified on the device.

## Hard limits (owner, verbatim)

- Never touch a game repo (read their request docs only) or ~/thirdlight.
- Never write to /tmp. Use TMPDIR=$HOME/.cache/tmp.
- Main's checkout is production. No building or testing there, except the merge build.
- Every command runs under `timeout 540`, with the tool timeout at 600000.
- No background agents, timers, crons or Monitor.
- Run `df -h /` before heavy runs. Disk has dipped to 11 GB free on this shared host.
- Stop any systemd-run scope you start. A forgotten test scope once ran for 37 hours.
- Scope is fixed. Anything new is one line under the roadmap's "noted for after".
- Questions about formats, architecture or security go to an independent reviewer sub-agent (model "fable"), and
  you follow its verdict. Ask me only what I'd notice in a game.
- No art assets in git.

## Steam-CT (for reference only, do not test there)

- The owner's machine is `ssh dadmin@10.0.10.110`. The name `steam-ct` resolves to an unrelated host.
- The game is at `~/Games/TOP-Reborn`. Its `flags.txt` carries `--tl-capture=60`; the backup is
  `flags.txt.bak-before-capture`.
- Its old captures are copied to `~/.cache/thirdlight-voxel-bench/steamct/`.
- It needs a fresh TOP export, built in TOP's own session, to get phases 62–64.
