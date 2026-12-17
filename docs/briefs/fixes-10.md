# Fix batch 10 — a far-work pause that holds through a scripted build (TOP W22)

Owner 2026-12-16: build W22 as a quick fix. TOP's whole-map build imports a heightmap, runs ~1,050 paint fills and
63 strokes, then swaps the world in by `renameVoxelWorld`. Every write was followed by far work nobody looks at, and
the rename waited for it (363–1,110 s). The editor's pause (`far/bake {run:false}`, `farBakeControl('pause')`) is
forgotten when the import releases the world (`voxel-worlds.ts` release: `farPaused.delete`). Lean: one
`tools/gate.sh check` before the merge.

| Row | What | State |
|---|---|---|
| 10.1 | A far-work pause stays until resumed: a release, an import (heightmap or any whole-world write), a rename (moves with the world) keep it; a delete drops it. Paused: no whole far build, no far follow of writes, no fine bake. Resumed: one whole far build when the cache is stale, equal to one built from scratch | done — pause kept by release/import, moved by rename, dropped by delete/project close; writes answer stale, no follow/build/fine bake; resume builds once, equal to scratch (voxel-far-pause.test.ts 2/2), 4b11d7ff1 |

Rules (lead's defaults; no format change):
- The pause is held by the backend in memory, keyed by the world (project + name), not by the loaded world's
  object; a rename moves it to the new name, a delete and a project close drop it. A backend restart forgets it
  (say so in the far bake's docs). Nothing is written to the world's files for it.
- While paused, writes mark the far cache stale as today (no follow); resume builds what is stale once.
- `createVoxelWorld` and the imports answer nothing new; the far info keeps answering `paused`.
- Test (HTTP against a real backend, counts not timing): pause a new world's far work, import a small heightmap,
  run many paint fills: far info answers `paused`, no far build started and no follow ran (count the far builds /
  follows); rename: the pause moved (far info under the new name `paused`, rename answers without waiting on far
  work); resume: one whole far build, and the cache equals one built from scratch on the same world (compare files
  or the far cache's digest). A release (close and reopen the world) keeps the pause.

## Internal calls

- 10.1: pausing also drops the follow's gathered, not yet started changes (the cache stays behind and resume builds it whole); `release(projectId, name, gone)` takes a flag the delete paths set, rather than a new method.
