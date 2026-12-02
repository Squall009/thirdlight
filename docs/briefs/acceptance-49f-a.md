# 49f-a — fixes from the games, Play start and readiness, the lighting diagnosis

Plan `docs/plan-phase-49f.md` (§4's 49f-a rows, §7 decisions and the review, §9 results). Run through without stopping
for approval on the owner's word of 2026-12-02 night ("Commit, merge, then start the next phase until all of 49f is
finished"): the defaults below stand, merged and deployed at this close; an answer later changes them in a later item.

## What changed
- **Small fixes from the games**: `play(state, fade)` with no layer plays layer 0 (G30), a light is picked by its icon and not its range circles (G25), a stale retry record is dropped with a Problems line instead of blocking the open (G16), `setMaterial` without an id takes the smallest free one (X1), a decal-only trim table needs no rows (X2), Smooth and Flatten take a strength (X4, edit command v6); the engine's answers to Temporal and the demo are in `docs/requests/*-2026-12-02.md`.
- **Bodies and paths in buildings**: the hand-over lifts a body only out of solid it stands in (no roof lift under a 3 m ceiling) and a body waits for a structure's floor (G23); every resident chunk is walked, a path past the ring answers `unknown`, and rooms, portals and paths are read through `tl_game_observe` (G29, G22).
- **Voxel worlds renamed and deleted** (X3): every reference re-pointed, one undo step; refused while a scene names the world or a Play reads it; Rename world… / Delete a world… in the world object's Inspector section.
- **Play start**: first voxels about 3–4 s after Play on the cold town (was 38.3 s): a start no longer waits for texture arrays (it draws the editor's previews, else each layer's mean colour, and the next Play has the full textures); the start's stage is shown and a timeout names its stage; `ctx.scenes.ready` and a transition's `waitReady` (bounded at 30 s of game time) so a loading screen lifts on a ready scene.
- **Lighting diagnosed, not changed**: `docs/research/lighting-diagnosis-49f.md` (the settle is a scheduling fault of the update's dispatch, the blotches the estimator's noise in the finest level) and `docs/plan-phase-49g.md` PROPOSED for you, after 49f-c.

## What is wrong
- The phase run at bda991ab was RED: one unit file (`world-host.test.ts`: a path past the ring answered `unreachable`, a real fault from the walk graph change, fixed in e899d63f; the second failure was its leftover worker pool) and E6 unsettled (a race of the light volume's drain under the orbiting camera that predates 49f, D835; retaken settled at 69.9 s). Not rerun.
- Open from this phase: D928 (rooms touching a chunk cut by the ring's top or bottom read `unknown`), D929 (the 3D starter's editor page logs an invalid node-material pipeline), D933 (L32: Snell's window has hard-edged pieces again; no water code changed, likely the waves at that instant). TL-DEMO-06 (the copy warning) did not reproduce.
- Nobody has seen in a browser: the Inspector's world menu and its confirm, the Play button's stage label, a refused start's notice. Motion is unverified (the light settle, waves).
- Pictures: 51 as before, 2 changed as expected (E6 another point of its orbit, L33 another wave), 1 wrong (L32). None of 49f-a's own work shows in the set.

## Numbers
- Play start (staging's town, low, 8 GiB cap so the encoder has one worker): cold first chunk 38.3 s → 2.7–3.9 s, warm 2.3–13.8 s → 1.4–3.7 s, the 3D starter 3.1 s → 2.5–3.4 s; counts now settle later (25–36 s against 9–16 s: more, smaller swaps; perf row 52).
- Lighting at low (measured, unchanged): settle 16–32 s after a camera move (street, room), 8–16 s at night; update 5.3 ± 1.7 ms; with the update's share raised to 10 ms a room settles in 2–8 s.
- Perf (town, low, 720p, 30 Hz cap): 30 fps, frame p50/p95 33.3/38.9 ms, GPU frame 22.96 ms (49b 13.35 ms; inside the 7.6–23.3 ms swing 49b measured at one commit, D917), near 5.98, far 2.35, lighting 5.57 ms, page heap 599 MiB, GPU memory 999 MiB.
- Test time about 117 min against about 60 planned: 11 checks and 8 `--failed` (about 61 min), the slow list once at the opening (413 s, 29/29 green), the phase run 2,961 s (10.6 GB peak).

## Questions
1. A Play started before a voxel map's texture arrays are built draws each layer's mean colour (flat, no detail) for that whole Play; the arrays are built in the background and the next Play has them. Default: kept; swapping the arrays into a running Play when they land is noted for after (perf row 51).
2. Plan 49g (lighting) is proposed with four paths: A fix the volume (a wide dispatch whose pacing knows its floor, sun-lit faces as emitters, a filter that holds until the noise is down), B direct light and shadows only at low (reopens the 2026-11-16 store decision for low), C a screen-space hybrid, D a bake (a format entry). Default: A at medium and high, B at low, a project may choose (entry L1); 49g starts only after 49f-c and your reading of the plan.
3. TL-DEMO-05: a structure made by `createEntity` is moved by whole cells so its overhang starts at cell 0, while the object stays where it was sent (the demo's opening one cell off). Default: the engine stays as is and the manual says so; the alternative (the backend moves the object back by the anchor) changes what `createEntity` stores.
4. The editor defaults as built: renaming or deleting a world closes its undo store (earlier strokes in it cannot be undone, even after the delete is undone); a deleted world's files wait in `cache/voxel-trash/` until a later delete or rename; Smooth and Flatten show Strength at 100 %, but a browser that saved the shared brush strength (50 %) keeps it for those two. Default: kept.
5. The phase run was RED (above); the walk fault was fixed and proven alone, E6 retaken, L32 left open as D933, and the run was not repeated. Default: accepted as recorded; 49f-a merged and deployed on your overnight word, and 49f-b started.
