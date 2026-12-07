# 50.1 — how plants draw past the detail ring: the decision pictures

Plan `docs/plan-phase-50.md` (§2c the cut, §6 q1 and q2, §9 "### 50.1"), approved 2026-12-06 with every default.
This page holds 50.1's owner stop: 50.2 does not start until you answer (or let the defaults stand). One bench forest
(6,993 of the Basic Kit's Woodland trees on a km² of the valley north of the town) was placed once on staging and
seen from five cameras, three ways, at low and at medium; then taken out (the project's files as they were).

## What changed
- **Three ways, side by side** (pictures L57–L61 and their `-b-`/`-c-` twins): (a) today, cells past the detail ring; (b) the trees' last model level (120 triangles) drawn on past the ring to the end of the mesh rings (192 m); (c) the trees' impostors (one baked picture-card a model) drawn there instead.
- (b) and (c) are a throwaway comparison switch on the page's address (`?plantsFar=models|impostors`): never a setting, never stored, nothing changes without it. The coarse cells still draw under the models in (b) and (c); making that hand-over clean is phase 52's.
- **Plants have their own GPU reading** (`plants` in the Profiler's GPU measurement), so their cost is no longer hidden in the frame's remainder.
- **Five new picture ids** (L57–L61, the bench forest from its five cameras), taken by every phase run from now on.

## What is wrong
- **Cells carry only the forest's edge.** Past the ring the first 40–50 m of wood read as dark, blocky trees; from about 100 m the wood is small specks on the valley floor; at 300 m thin specks; at 1 km nothing at low, a faint darker patch at medium (L57–L60).
- **(b) does not help past about 90 m**: the coarse cells are bigger than the far models and hide them (L58-b-low looks like L58). Near the ring (b) shows real trees, with blocky cells round each (L57-b-medium).
- **The impostors draw white** (D1150): right shape, no colour, on the voxel page. Their look cannot be judged until that is fixed.
- At 300 m and 1 km all three ways are the same picture: the wood lies past the mesh rings' end (192 m), where neither switch draws. Nothing here tests models or impostors in that band.
- One round each (a 70-minute run, 19 of them placing and removing the forest); the low ring camera's GPU readings are noisy and its (c) reading failed. Medium frame times are unverified on target hardware.

## Numbers
- In view at the ring, low: (a) 0 models; (b) 238 trees at their last level, 28,560 triangles, plants 0.64 ms; (c) 299 impostors, 598 triangles, reading failed. Medium ring: (a) 8 models 0.30 ms; (b) 238, 33,344 triangles, 1.03 ms; (c) 299, 6,326 triangles, 0.63 ms.
- At 100 m: (b) 158 trees, 18,960 triangles, plants 0.26 ms low / 0.74 ms medium; (c) 161 impostors, 0.24 / 0.09 ms (under the reading's resolution). Inside the wood: (a) under the reading's resolution / 1.24 ms, (b) 0.51 / 1.38 ms, (c) 0.06 / 1.13 ms.
- GPU frame (low, 30 Hz cap): 100 m 10.65 (a), 10.55 (b), 10.34 ms (c); inside 7.62, 8.49, 7.27 ms. Medium (60 Hz, unverified on target hardware): 100 m 17.24, 17.28, 16.83 ms; inside 13.67, 13.80, 12.98 ms. `near` at 100 m: 3.42 ms low, 7.85 ms medium; `far` 2.7–3.0 / 3.2–3.4 ms in every way.
- Memory: the copy rows' table 640–1,408 bytes; one impostor atlas 11.2 MB (10.7 MiB) of GPU memory for the one tree, baked in 15 ms at low, 30 ms at medium.

## Questions
1. **Where 50 ends and 52 begins.** The pictures show cells carry the wood's first 40–50 m past the ring and then turn to specks; drawing models there (b) only helps where the cells are taken away under them. Default: as plan §2c: 50 makes levels, shadows and impostors selectable and pictured; 52 carries models past the detail ring and takes the cells away under them. Before/after: L57 → L57-b-medium, L58 → L58-b-low. In a game: past about 50 m a wood looks like scattered dark blocks and specks, and walking towards it trees pop from blocks to models at 45 m (64 m at medium), until 52.
2. **Impostors.** The pictures cannot show whether impostors look right: they draw white (D1150), and they only reach 192 m here. Their cost is small (2 triangles a tree, 11.2 MB of atlas a model). Default: no as the default look; they stay an opt-in species field (`impostorSize`), and 50.4 is built only if cells fail between 100 m and 300 m. What the pictures do show: between 100 m and 300 m the cells are specks, not trees (L58, L59), which is the condition the default names; whether impostors would be better there is not shown (white, and drawn only to 192 m). Before/after: L58 → L58-c-medium, L61 → L61-c-low. In a game: a wood at 100–300 m would show tree shapes instead of specks, at about 11 MB of memory a tree model.
3. **V1, a species' drawing fields** (plan §3): `castShadow`, `shadowDistance`, `blobShadow`, `bendAway`, `sink`, `coverDistance`, `impostorSize`, each optional, added to dressing format 1 as H2 and H3 were. Default: yes, so 50.2 can build them. Before: L61 (no tree casts a shadow, every species drawn the same way); after: 50.2's L27. In a game: a tree species can cast shadows near the camera, take an impostor or sink into the ground, set on its Dressing card.
4. **Collision of rule-grown trees.** `stampNoCollide` (H4) is a placed object's field and does not reach trees grown by a dressing, so their stamped cells always collide. Default: not in 50; noted for after (a species field would be a format entry of its own). No picture: collision is not seen. In a game: a player walks into a grown tree's crown cells as into a wall.
