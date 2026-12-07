# 50 — vegetation rendering

Plan `docs/plan-phase-50.md` (§4 the items, §7 decisions and the independent review, §9 results), approved 2026-12-06
with every default; decision 50.1 answered 2026-12-07 with its defaults ("Continue until the phase is complete"). The
merge into main and the deploy follow this close on that word; the defaults below stand until you answer otherwise,
and an answer changes them in a later item.

## What changed
- **A neutral bench forest** (6,993 Basic Kit trees on a km² north of the town, placed and taken out by commands) with five forest pictures in every phase run (L57–L61: the ring's edge, 100 m, 300 m, 1 km, inside); plants have their own GPU reading (`plants`).
- **A species' drawing fields** (V1): `castShadow` with `shadowDistance` and `blobShadow`, `impostorSize` (large), `coverDistance` (cover), `sink` and `bendAway` (both), on the Dressing card's "How it is drawn"; absent, everything draws as before. **A species' model checked** (D843 fixed): Problems rows for a missing model, one level only, a last level over the advised triangles (cover 12, large 300: advice, never a refusal); the card lists triangles a level and where each takes over (E9, E11).
- **Impostors for plants**, opt-in by `impostorSize`: baked off the drawn frame (2 ms a frame, a new arbiter slice), within a per-tier memory entry (48 / 80 / 120 MiB, released when unused), in colour (D1150 white fixed) and the right way round (D1153 mirrored, fixed after the phase run); E30 shows model and impostor side by side.
- **Ground cover**: programs built before its first draw (D844: 0 built on drawn frames, was 3–9); a blade seen from behind shaded like its front (D847: the blue-grey blades gone, L25, L26).
- **Stamp colours** come only from the texels a material draws (at the next stamp); **wind by level**: a plant level drawn wholly past the wind's reach builds no wind code. Large plants no longer carry cover's internal `cover` flag on their draw rule.
## What is wrong
- **Trees are specks past about 50 m and gone past about 150 m** (L58–L60): the far cells lose a tree's crown (D1151, open): a coarse cell keeps a stamped object only where half its cells are the object's at half cover. The fix is a far-cache format step (V2, not built: question 2) or 52's work of drawing plants past the detail ring.
- **Impostors show only inside the detail reach today**: at `impostorSize` 0.12 a tree hands over at about 75 m, past low's 45 m reach, so low never shows one; medium shows the farthest few trees in the wood as impostors (paler, a little bluish, softer than the models beside them). They become useful when 52 carries plants past the ring.
- **Two more Problems lines on staging's town** than in 49h-b's pictures (E6, E12, E16, E20, E27: 15 against 13); the view is as before; the two lines were not identified (they come from the page, not the backend's log).
- Motion is unverified: wind at the far levels' hand-over while moving fast, cover's first draw in flight (no route reaches it), an impostor's look while turning. Medium and high frame times are unverified on target hardware.

## Numbers
- The phase run at ae72324d: units 1,089 files GREEN, boot 5, pictures 91 of 91 settled, 4,349 s, memory peak 12.0 GB. Read: 73 as before, 6 expected (D847's grass, the card's levels row), 5 a Problems count, 1 better (L51's slab not seen), 6 new ids (L57–L61 holding their known look; E30 wrong: mirrored, D1153, fixed in dd802dc2 and retaken).
- Perf (town, low, 720p, 30 Hz cap, three rounds): 30 fps, 0 of 89 missed, GPU frame 11.31 ms (9.18–11.7; 49h-b 9.14 one round), near 4.4, far 3.33, shadows 1.63, post 0.62 ms (readable since 53.0), page heap 658 MiB, GPU 1,043 MiB.
- The forest at low, inside the wood: 20 trees drawn as models (14,360 triangles), plants 0.0–0.5 ms GPU; at medium 40 (28,720), 1.1 ms. One impostor atlas 10.7 MiB, baked in 5–6 frames (13.6–22 ms in all).
- Travel at 150 m/s with cover (low): longest frame 124 ms, 1–3 frames over 100 ms, full detail 4.5–5.7 s, no fall-through to the true ground.
- Test time about 2 h 20 min, over the hour's budget: ten checks and one `--failed` (about 65 min), the phase run 72 min (the forest pictures add about 25 min to every run from now on).

## Questions
1. **Impostors** stay opt-in by `impostorSize` and today show only inside the detail reach (a few trees at medium, none at low). Default: kept as built; their real use is 52's, carrying plants past the ring (52's plan is read again against this before it starts).
2. **V2, crowns kept in the far cells** (D1151): a lower bar for a coarse cell to keep a stamped object's leaves, so a wood reads as crown blobs instead of specks at 100–300 m; every world's far cache is built again (355 MB to 5 GB on the test world). Default: not built; decided after 52 shows what models and impostors past the ring do there.
3. **The defaults chosen in this phase**: advised last-level triangles (cover 12, large 300), a field of the wrong class refused, the impostor memory entry 48 / 80 / 120 MiB, the wind's fade margin 42.5 m (a 150 m/s camera over the 0.25 s fade), the forest-inside camera, the bench's `impostorSize` 0.12. Default: all stand.
4. **The phase run's time**: the forest pictures (L57–L61) add about 25 min to every phase run (72 min now). Default: kept every phase; the other way is to take them only in phases that change plants.
5. **The close**: D1153 (mirrored impostors) was found by the picture read and fixed after the phase run in impostor code only (a check GREEN, E30 retaken and opened), and the run was not repeated. Default: accepted as recorded; merged and deployed.
