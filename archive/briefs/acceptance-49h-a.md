# 49h-a — voxel material files KTX2 only, 16 textures, Static props, the backend's exits

Plan `docs/plan-phase-49h.md` (§4 items, §7 decisions and the independent review, §9 results), approved 2026-12-05
and changed by you the same day (D-A to D-F, `docs/briefs/49h-plan-changes-2026-12-05.md`). The merge into main and
the deploy follow this close on your word in the phase prompt; the defaults below stand until you answer otherwise,
and an answer changes them in a later item.

## What changed
- **Voxel textures are KTX2 files shipped by material** (H1, D-A): no backend join and no 256 MiB cap; binding a set to a texture that is not a single-image KTX2 with a full mip chain is refused with the reason; an old project's image sets draw flat with one Problems line each; Play leaves a bad file out, an export refuses. One size a map stays until the slot pool (49h-s). Every layer is still resident (24 MiB for the town at every tier).
- **Every voxel program within 16 textures** (E88, E105): see-through mask and cut columns in one texture, the material table (with cracks) and the cluster lists as storage buffers, the far shade without local lights: near 14, near + decals 16, kit 13/15, far 15. D699 fixed: the fallback ends when a program fits and draws the material's colour, never white. L47 (see-through on the textured town) added.
- **Static props in Play** (E92): not reproduced on this engine (merger + real culler tests, LOD levels, four Plays); a `viewDrawn` count beside `cells` in Play's diagnostics; L48 (Static stamped props in Play) added. Skyforge is asked for its count on this engine.
- **The backend's exits** (E104): `tools/start.mjs` exits 128 + the signal when the backend is killed (an out-of-memory abort is 134), so systemd restarts it as a failure; the stop's signal is logged.
- **A large heightmap import no longer takes the backend down** (D1050): the answer, undo step and feed name a box and its region files instead of every chunk (8 km: answer 126 MB → 0.34 MB, heap peak 1,285 → 87 MB); editors and Play re-read the box.

## What is wrong
- **D1051**: a Static prop reached by a projected decal still binds 17–18 textures (the surface cache's read +2); on the Iris Xe it draws its plain fallback colour.
- E92's cause is not found; the likeliest candidate (the same +2 at the engine Skyforge ran, with see-through) explains why only Static props were hit but not "nothing drawn".
- An 8 km heightmap import still takes about 20 minutes in one request (the write itself).
- Looks: the town's dirt patches read pinker and its grass a shade paler since its sets were re-imported as KTX2 at 1024² (expected, 21 pictures). L33's grey band at the waterline is the underwater view when the eye lands under a wave; main draws it too (the bench's eye sits on the still surface).
- The Scene view's quick first draw was removed at the review (it fetched every file twice); not seen in any picture: cracks from the storage buffer, the flat fallback, a flat layer, an albedo with no alpha (reads mid height). Medium and high frame times are unverified on target hardware.

## Numbers
- The phase run at cc3fd93d was GREEN: units 1,060 files, boot 5, pictures 75 of 75 settled, 3,844 s, memory peak 11.2 GB. Read: 51 as before, 21 expected (the KTX2 re-import), 2 new (L47, L48), 1 wrong (L33, traced to main's own look). The check at the close's last code commit 3c10dd8f GREEN 387 s.
- Perf (town, low, 720p, 30 Hz cap): 30 fps, GPU frame 8.28 ms (49g 11.06), page heap 625 MiB.
- Memory per tier in Play (town): voxel arrays 24 MiB everywhere; Play page GPU textures peak 397–399 MiB low, 585–675 medium, 623–1,058 high; renderers' memory peak 2.4–2.5 GiB low, 2.9–3.0 medium, 2.6–3.3 high (medium, high unverified on target hardware).
- 62 sets at 2048²: the first build went from 1,657 s to none (files ship as stored).
- Test time about 140 min (over the hour's budget): nine checks and two `--failed` runs (about 70 min), the slow list at the opening (341 s), the phase run 3,844 s.

## Questions
1. A PNG texture can still be turned into KTX2 by the engine's import (an author's choice, once, per texture; the manual names it beside the Studio's Texture Designer), while a voxel set never encodes and refuses images. Default: kept as an import option; the alternative is to drop it so only finished KTX2 files come in.
2. The KTX2 check runs when a texture is bound to a set; re-importing a bound texture as a PNG later is not refused, it draws flat and is named in Problems. Default: kept.
3. D1051 (a Static prop reached by a decal is over 16 textures). Default: fixed in 49h-b beside 49h.6 (materials reaching every drawer), moving the surface cache's lookup or the decal records to storage buffers; the alternative is the list after 49h.
4. The 8 km heightmap import takes about 20 minutes in one request. Default: on the list after 49h for the performance pass (53); the alternative is a background import job in 49h-b.
5. The phase run was GREEN; L33's band is main's own look and stays; the town's pinker dirt is the KTX2 re-import. Default: accepted as recorded; merged and deployed.
