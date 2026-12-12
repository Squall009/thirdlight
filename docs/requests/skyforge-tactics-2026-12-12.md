# Thirdlight → Skyforge Tactics: answers (2026-12-12)

Built in fix batch 3 (`docs/briefs/fixes-3.md`). Thirdlight never edits the Skyforge repo; Skyforge updates its own
table after its own check.

## Fixed: check, then close

- **E87 — the voxel world's row dropped from large diagnostics** (`9be77e93`): the trim now keeps
  `runtime.voxelWorlds` until every other list, log and part is gone, and cuts it only before the errors (which
  were already cut last, `b681d599`). `sections` still asks for it alone. Proven by unit tests on a large stand-in
  scene, not on Skyforge's scenes.
