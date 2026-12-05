# Plan — phase 49g: lighting, from the diagnosis

**Status: APPROVED 2026-12-04 by the owner with the defaults of §6 ("All of the defaults are acceptable"), and one
addition: the voxels properly loaded and waited for by the ready flag so loading screens work (49g.4b).** Proposed
2026-12-02 (49f.6). One branch
(`phase-49g`) in the worktree `~/projects/thirdlight-p45` from `main` after 49f-c's merge (the order the owner fixed:
49f-a → 49f-b → 49f-c → 49g → 50), merged and deployed at its close on the owner's word.

The owner, 2026-12-02: the GI is "completely unusable in its current form": blotchy, a distracting settle, slow even
on an RTX 5090. Temporal's G26: low should be direct light and shadows only. The measurement behind this plan:
`docs/research/lighting-diagnosis-49f.md` (49f.6; raw output `~/.cache/thirdlight-phase49f/work/49f.6/`).

## 1. What the diagnosis found

- **The settle is a scheduling fault.** The light volume's update dispatch costs about 2.5–3 ms whether it holds 3
  bricks or 133 (one thread a cell and face walks its 4 rays one after another, so a small dispatch is bound by one
  thread's latency, not by the GPU). The pacing divides that floor by the bricks and collapses to 3–4 bricks a frame in
  a room (0.73 ms "a brick" against a real 0.04–0.06). With the share raised to 10 ms for a comparison the same room
  settled 3–8 × sooner (2–8 s against 16–32 s; street 8–16 s against 16–32 s). At 60 Hz the share is 3 ms, at that
  floor: medium and high collapse too; a 5090 does not shorten one thread's latency much (inferred). D852 is this.
- **The settle shows** because a restart keeps the old light until each brick is rewritten nearest first (a wave across
  the picture after a look switch, an edit, a lamp change), because a brick not yet lit reads the bright outdoor
  ambient (a room at Play's start is a lit-and-dark patchwork, D731), and because "settled" (8 updates) is still noisy
  and refining takes minutes.
- **The blotches are the estimator.** Four rays a face an update of a small bright source (the sun patch through a
  window), the mean keeping about a quarter of the history (a face holds about 19 rays' weight when settled, 117 when
  refined at low): neighbouring cells stay 0.29–0.42 apart in a room. The filter fades as 1/(updates + 1), faster
  than the noise falls. More rays are unaffordable as built (16 rays: one brick a frame, nothing settled). The level-0
  read alone keeps them; the coarse levels are smooth but leak through walls. Outdoors part of the "blotchy" look is
  the bench town's placeholder textures (equal with the volume off).
- **Direct light does not need the volume.** With `?voxelLight=off` the sun, the lamps and their shadows are lit per
  pixel as today (the night street is nearly the same picture). What the volume alone gives: the sky's occlusion
  (rooms dark), one bounce, glow lighting neighbours. Off, a room reads the street's ambient.
- **Cost at low** (Iris Xe, 30 Hz): the update about 5.3 ms at the orbit (one run, ± 1.7), the read about +2 ms of near.
  Medium and high: unverified on target hardware.

## 2. Options for the owner

Each can stand alone; A and B together are the default (§6).

### A. Fix the volume (every tier where it stays on)

What changes: (1) the update dispatched wide (the rays of a face spread over the threads of a workgroup and summed,
or many bricks a dispatch) and paced by a floor plus a cost a brick, read from its own timestamps; (2) the first
bounce sampled at its source: the sun-lit faces of each kept brick become emitters in its list, as glowing faces are
today (the glow's emitter path, `voxel-light-volume-emitters.ts`), so a cell aims at the sun patch instead of finding
it by luck; (3) a filter that holds while the cells are noisy (by the rays a face holds, not its update count),
stopped at faces that differ in normal or region, and on the coarse levels too (D717); (4) the restart shown as a
blend, never as the bright flat term indoors: the stand-in read under a roof from the sun field's cover or the open
regions' enclosed flag whatever the bricks' state (D731), a new brick seeded from its coarse level.

What the owner would see: rooms and the street settled within a few seconds of a start or a change (the share ×3
comparison settled the room in under 8 s with today's rays; a wide dispatch should reach that inside today's share:
expected, not measured); the sun patch's bounce indoors smooth instead of metre-wide patches (expected from the
estimator's change; proven first in the update's Node model against the path-traced reference); no bright flash in
rooms at a start. Cost: the same shares (3.5 ms at low, 3 ms at 60 Hz) by design; the emitters add list entries (the
16-entry lists are shared with lamps and glow, D718). Risk: medium; the walk and its WGSL twin change together, the
lit look changes everywhere (the picture set retaken), D692 and D852 close only if the pictures and numbers show it.
Format entries: none (run-time, derived).

### B. Direct light and shadows only at low (G26)

What changes: low's `voxelLightVolume.enabled` false (a tier table entry, not stored); in its place an indoor term
that needs no volume: the flat ambient taken at the tier's `indoorShare` where the sun field's near tops cover a
point (`sunCovered`, read per vertex today inside the volume's read) or the open region is enclosed. Lamps, spots,
area lights and the sun stay lit per pixel with their shadows (already so). Lost at low: the sky's occlusion beyond
"under a roof", every bounce, glowing materials lighting what is beside them (they still draw their own glow).

What the owner would see at low: no settle and no blotches; a clean, immediate picture; rooms evenly dim (one share of
the sky's ambient everywhere under a roof), corners and window light no different from the room's middle; the street
at noon nearly as now (the volume changed its mean by under 1 %). Cost: frees the update (about 5 ms at the orbit) and
the read (about 2 ms) on the Iris Xe. Risk: low. **It reopens the 2026-11-16 decision** (the volume is the lighting
store of voxel worlds; 46e.14c switched it on at every tier) for the low tier only; shadows and the sun field stay on
at every tier as decided. The survey's line "lamps on voxels live only in the volume" (G26) is not so: only their
bounce does (49f.6, A2). Format entries: none for the tier; **L1** (below) if a project or a level may choose.

### C. A hybrid: screen-space light near, the volume far

What changes: a screen-space pass near the eye (ambient occlusion and a short screen-space bounce, temporally
accumulated) in place of level 0, the volume's coarse levels for what the screen does not hold. What the owner would
see: fine contact shading near; view-dependent light (what is off screen does not bounce; a turn of the camera changes
a wall's light), disocclusion trails at speed. Cost: a new post pass (2–4 ms on the Iris Xe expected, not measured);
the coarse levels' update stays. Risk: high (a new system beside the volume; the post stack's performance pass comes
later; the existing `ssao` post effect is the only part that exists). Format entries: none.

### D. A baked volume

What changes: the editor bakes the volume's cells per world with many rays (a converged, smooth result), stored beside
the far cache; Play reads the bake and adds the run-time changes (lamps' direct light as today; edits and portals mark
bricks for a run-time update). What the owner would see: smooth, settled light at once on the baked world; stale light
where the game digs, builds or moves the sun (a day cycle) until the run-time update catches up there. Cost: bake time
(hours for the 8 km town, not measured), disk per world (six colours a surface cell: tens of MB per km² expected, not
measured), a read path for the bake. Risk: medium-high; a stored, versioned file. The register lists "baking the light
volume to disk" as a possible later item that needs a format entry (2026-11-16). Format entries: **L2** (below).

## 3. Format entries (only if the owner picks them)

| # | Entry | What changes |
|---|---|---|
| L1 | A quality level's `voxelLight` (`volume` \| `off`), optional | A project's level may turn the light volume off (or on) whatever its tier; absent: the tier's. Add-only; a project without it draws as before. |
| L2 | A baked light file per world (option D) | Versioned, beside the far cache, never exported unbaked; a world without it lights at run time as before. Its layout proposed in its own item before it is built. |

## 4. Items (the contract, for options A and B; C and D are items only if chosen)

Order inside an item: settings and schema, then the adapter's passes and their CPU twins, then the editor, tests,
docs.

| Item | Builds | Proven by |
|---|---|---|
| 49g.0 | **Opening.** three.js check; the diagnosis' runs as the before (settle table, dispatch table, the five lighting cameras and the night sequence), the slow list run once. | the tables in §9 |
| 49g.1 | **A wide update and a pacing that knows its floor.** The update's threads share a face's rays (summed in the workgroup) or a dispatch holds many bricks; the pacing models a fixed time a dispatch plus a cost a brick from its own timestamps and never shrinks a dispatch below its floor's worth. | unit: the pacing over readings with a floor holds the share (Node); the CPU twin of the new thread layout equal to the WGSL's on a real world's bricks; the settle table before and after (recorded, never a gate) |
| 49g.2 | **The first bounce sampled at its source.** Each kept brick's sun-lit faces (the sun walk's result) listed as emitters beside its lamps and glow; a cell's update aims a share of its rays at them; counted once (the glow rule). | unit: the update's Node model against the path-traced reference on the bench room: neighbours' spread at 8 and 64 updates and mean error before and after; the WGSL pairs with it |
| 49g.3 | **A filter that holds until the noise is down.** The same-face filter's share by the rays a face holds; stopped across normals and regions; the coarse levels filtered (D717). | unit: the model's spread and its error against the reference (no light carried across a wall); pictures of the room and the street opened and read |
| 49g.4 | **The restart shown as a blend, the indoor stand-in always.** A restarted brick blends from its old light; a new brick starts from its coarse level; under a roof the flat term is taken at `indoorShare` from the sun field's cover or the enclosed region whatever the bricks' state (D731). | unit: a jump into a room never reads the outdoor ambient (the read's twin); a picture sequence after a look switch and at Play's start in a room, opened (motion unverified) |
| 49g.4b | **Ready waits for the world and its light** (owner 2026-12-04: "make sure voxels are properly loaded and being waited for that flag so loading screens work correctly"). `ctx.scenes.ready` (so a `waitReady` transition and a loading screen bound to `$flow.scenes`) is true only once the near chunks round the focus are drawn by the page, not only sent, and the light round the focus has settled (or the tier draws no volume), within the existing bound; Play's first scene is held the same way. | unit: ready false while the near chunks are only sent or the near light bricks are unsettled, true after (real streamer and the volume's CPU twin); a `waitReady` load holds its fade until then; a picture sequence of a load into a room read |
| 49g.5 | **Direct only at low (option B, if the owner keeps it).** Low's tier entry `enabled: false`; the indoor term without the volume; L1 if approved. | unit: the tier table; the read with no volume takes the indoor share under a roof; L1 over HTTP if built; pictures of the five cameras at low |
| 49g.6 | **Close.** Review, fixes, the phase run, the read, the acceptance page (before and after pictures, a sequence for the settle), merged on the owner's word. | as every close |

## 5. How this phase is run

As 49f (`voxel-agent-brief.md`, the "49f" section, with a "49g" section added at the start): one foreground agent an
item with a written brief, one check an item, the generators, build and lint by hand before it, the lead reads each
diff and opens each picture, §4 never edited by an agent. Lighting is measured as the 46e-b section says (low, WebGPU,
1280 × 720, the 30 Hz cap, each run alone, same-hour A B A B for a claimed difference); medium and high are shares,
"unverified on target hardware". The light walk and its WGSL twin change together, in one commit, with the test that
pairs them. The picture set is retaken at the close (every lit picture changes). **Estimate** (agent time): A 25–40 h
(49g.1 and 49g.2 the largest), B 4–6 h, the close 6–8 h; C or D would each add 30 h or more.

## 6. Questions for the owner (each with the default that stands if unanswered)

1. **Which path?** Default: **A at medium and high, B at low** (low becomes direct light and shadows with the indoor
   share; the fixed volume at medium and high). Alternatives: A everywhere (low keeps the volume, fixed); B alone (no
   volume work now).
2. **May a project or level choose?** (entry L1). Default: **yes**, `voxelLight: volume | off` on a quality level,
   absent the tier's, so a game such as Temporal can set its own.
3. **Indoors without the volume** (B): one share of the ambient under a roof. Default: **the sun field's cover at the
   tier's `indoorShare` 0.2** (no minimum brightness otherwise, as 2026-11-18); a game raises its lamps or exposure.
4. **The bake** (D, entry L2). Default: **not in 49g**; asked again after A is seen in motion.
5. **The screen-space hybrid** (C). Default: **not built**; the existing `ssao` post effect stays as each level sets it.

**The owner's answers (2026-12-04):** "All of the defaults are acceptable." So: q1 A at medium and high, B at low;
q2 yes, L1 built (`voxelLight: volume | off` on a quality level, absent the tier's); q3 the sun field's cover at the
tier's `indoorShare` 0.2; q4 no bake in 49g (asked again after A is seen in motion); q5 no screen-space hybrid. With
the note: "make sure voxels are properly loaded and being waited for that flag so loading screens work correctly"
(item 49g.4b, added to §4 by the lead at the approval commit, on the owner's word).

## 7. Decision log

- 2026-12-04 (owner): plan approved with the defaults of §6; format entry L1 approved, L2 not; 49g.4b added on the
  owner's note. Acceptance 49f-b and 49f-c: every default stands.
- **49g.0** (default chosen, owner to confirm): the ready flag's before-measure uses a new bench switch
  (`light-shots --ready-trace`, bench code only) since `play-start` records neither the flag nor the light; one run a
  configuration; medium's headroom is recorded but not read (the page missed 60 Hz at no load), high's not run.

- **49g.1** (default chosen, owner to confirm): (1) the thread layout: a face's rays dealt round four lanes of each
  cell (every tier casts four rays: one ray a thread), the brick's cells holding light listed first in the workgroup
  so only their lanes cast rays; chosen over "more bricks a dispatch" alone because low's dispatch already held 22–31
  bricks (the GPU's width) and its time was one thread's four rays in turn. (2) The pacing: a least-squares line
  (ms = floor + cost × bricks) over the last 16 readings; the bricks a frame stepped a quarter above and below the
  target in turn (one more at least) so the fit has sizes to read; where the floor alone takes the share, the dispatch
  takes the share's own bricks (it runs over by the floor, paid anyway); growth capped at twice the most bricks read.
  (3) The settle bound was reached (two measured attempts, room not moved): no third attempt.
- **49g.2** (default chosen, owner to confirm): (1) the sun's emitters are **records a level-0 brick keeps itself**, one
  an axis (its facing toward the sun): the sun-lit faces of one plane under cover (a walk straight up from the open cell
  stops within the rays' reach), lit by the share of four fixed points of each face, as a mask of the plane's 16 faces
  and a power, spread over their bounding rectangle; written by the brick's own update (its face toward the sun), so
  they follow the sun, edits and looks as its light does; a storage buffer of 3 × 16 bytes a slot (+3 % a slot). Not in
  the lamp table and its 16-entry lists: those are rebuilt only when lamps change, and a list built before a neighbour
  has a record misses it; so **the lamps' and glows' lists are untouched (no priority between them)**, and each brick's
  face picks its own 4 records from the 5 × 5 × 5 bricks round it (power over squared distance; a packed maximum in the
  workgroup, four rounds). (2) **The ray share: one ray more than the tier's (5 at every tier today), aimed, for cells
  under cover only**; cells open to the sky cast as before. Taking one of the four rays (the first build) raised the
  room's and the street's `cells` at the town's noon (sky through windows, one ray fewer for it; below). (3) Fixed face
  points, not a jitter: with a jitter a face lit on one draw was counted by the aimed ray when picked and by the rays
  when not (the patch's edge up to twice: +14 % in the model). (4) Faces open to the sky are left out: the room's cells
  picked the street's sunny ground behind their wall and wasted their aimed ray. (5) `?voxelVolume=sunAim:0` turns it
  off for a comparison (diagnostics `sunAim`).

- **49g.3** (default chosen, owner to confirm): (1) **the share**: 1 / √(rays a face holds), the rays held its brick's
  rays an update over the variance of its blended mean (tracked through every blend, 1 after a replace; about 19 rays at
  the settle, 117 refined at low), capped at 0.5; none at a brick's first update, as before. K 0.5, 0.75, 1, 1.4 and 2
  were tried in the model: 1 gave the lowest refined error with the spread well down (2 left the settle's spread higher:
  a checkerboard flips at a large share). (2) **The kernel**: the same face of the four cells beside it along the
  surface, each against the face's own light as held (unchanged); no wider kernel, so nothing reaches past a solid cell.
  (3) **"Normal"**: a neighbour counts only where a solid lies behind its face exactly when one lies behind the cell's
  (one flat surface; the air in front of a window or past an edge is filtered apart). (4) **"Region"**: the cover (a
  walk straight up from the cell's centre stops within the rays' reach), the indoor flag the update can read on the
  GPU; the open regions and their portals live in the derive workers and are not read: a doorway's threshold (under its
  lintel) is filtered with the room, so its own light spreads in a little (+6 % of the room's light in the model's
  doorway case, +19 % with no stops). (5) **The coarse levels** filtered by their own level's neighbours, backing (a
  coarse cell solid where a level-0 cell in it is) and cover. (6) The workgroup reads backing and cover once into a tile
  of the brick and its ring (144 words of workgroup memory, 64 more threads walk up in the first phase); `?voxelVolume=
  filterStops:0` takes every neighbour holding light, for a comparison.

- **49g.4** (default chosen, owner to confirm): (1) **the blend**: a brick's first update after a start blends its
  estimate in by ½ (the history's weight after one update) over its own light from before, so the old light counts as
  one estimate (under 1 % left at the settle count); chosen over weighting more updates in, which would slow the settle.
  (2) **the scale**: a jump of the sun or sky scales every slot's light at once, colour by colour, by the light the known
  terms give now over then (the sky's band-0 irradiance plus the sun's bounce off level ground at `BOUNCE_ALBEDO`), only
  ever darker (a lamp's bounce scaled up by a day's ratio would flash; a brightening keeps the old light and the blend
  brings it up); a sky that arrives as followed steps (the night look did, once) is scaled once its darkening since the
  last scale passes 10 % (`VOLUME_STEP_SCALE`). (3) **the seed**: a new brick's first update starts from the first
  coarser level holding light at the cell half a coarse cell off toward the face (a cell beside a wall from the open
  side), coarse bricks first in each nearest bucket so the seed is there. (4) **the stand-in's cover**: where the sun
  field's near window does not know a column, the far window's 4 m tops, only while the eye is under a roof and within
  the level-0 window's half (48 m): the far columns cannot tell a wall's two sides apart, so outdoors nothing changes.
  The enclosed-region flag was not used: the page holds no region per point (the stitch answers see-through subjects
  only) and it arrives with the same chunks the near window waits for. (5) **D835**: a walk block arriving or leaving
  marks nothing round it (only an edit of a held block does): a level flip, or the world streaming in, no longer starts
  the light within the rays' reach again; bricks lit against the coarser blocks are brought on by the refining.
- **49g.4, the second agent** (default chosen, owner to confirm): (1) **the coarse cap**: a voxel surface or kit piece
  under a roof (the stand-in's cover) inside the level-0 window reads each coarse level at most as bright as the flat
  stand-in there (its RGB sum held to the flat term's at `indoorShare`, the colour kept), only ever darker; props and
  particles are left out (in a room's air they read the coarse levels settled, and a lamp-lit room at night would lose
  their bounce). Chosen over a cap by the bricks' state (the read cannot tell a level-0 brick not lit yet from none) and
  over clamping the coarse update (it does not know the flat term). (2) **"Settled" round a moving eye**: while the
  volume's windows moved within the tier's `historyUpdates` dispatches, it counts as settled once every stale brick lies
  in its window's edge rows (an eighth of the window at each side across: 6 m at level 0), however long they waited; with
  the windows still, nothing stale, as before. An age bound was tried first and dropped: on the town's orbit every stale
  brick lay in the edge rows from about a minute in, waiting 3 to 10 s (the update only just keeps up with the rows).
  (3) **The order**: stale bricks waiting half that count first (the longest first), then nearest first: nearest first
  alone left level 3's far bricks stale for as long as the eye moved (about 160 in every trace). (4) Comparison switches
  `?voxelVolume=startSeed:0` (no coarse seed) and `arrivalMarks:1` (the old rule: a block arriving marks round it).
- **49g.4, the third agent** (D1000; default chosen, owner to confirm): (1) **the order's share**: stale bricks waiting
  half the history count take at most half of each dispatch (`VOLUME_OVERDUE_SHARE`), the longest first; the rest is
  nearest the eye first over every stale brick, waiting or not. Waiting first alone (the second agent's order) starved
  the room round the eye at every start and jump: the whole window goes stale at once, all of it waits past the bound
  within a second, and the room then waited behind the window's ~9,000 bricks in the order they were found (stale for
  16 s and more, §9). Chosen over resetting the wait at a start (a jump while moving is the same case) and over a share
  by level. (2) **No change to an unknown cover**: on the GPU the read's cover was traced as "under a roof" over the
  whole room from 3 s in three runs (the probes, §9); the "open sky" in `F1`/`F2` was the stand-in itself (below), so
  an unknown cover is left as it was (read open outdoors at a start is the right answer in the street). (3) **Owner
  question, not changed (§6 sets it)**: the stand-in at `indoorShare` 0.2 draws an unlit room at the street's shade
  (plaster 82–89 of 255 against the street's shaded walls and grass 64–82; the settled room 3–17), since 0.2 of the
  light is about half the brightness on screen. `?voxelVolume=indoorShare:0.05` drew the same unlit room at 20–38
  (`P6`). With the order fixed it shows only in the first 2 s, on bricks farther than about 8 m. (4) Bench switches:
  `?surfaceRead=cover` / `share` / `weight` draw the read's cover, its ambient share in bands and the volume's weight
  in place of the light (the GPU's own answer, which a CPU twin can only predict); `?voxelVolume=overdueShare:1` the
  order before; the volume's diagnostics carry `eyeRound` (round the eye: blocks still queued, bricks kept, stale,
  published), recorded at each arrival shot with `--cover-probe`.

- **49g.4b** (default chosen, owner to confirm): (1) **the near field**: every chunk of the world's box within
  `SCENE_READY_NEAR_M` = 16 m of the focus (box distance on each axis: the focus's chunk and the ring of 32-cell chunks
  beside it, 27 chunks), inside the load ring, drawn at level 0 (never past the level-0 ring's radius; while level 0 is
  held back at speed, any level) and reported drawn back by the page, a chunk with nothing to draw counting as drawn.
  Chosen over "the near streaming idle round the focus" (the near count was still growing 40 s after Play, past the
  30 s bound) and over the whole level-0 ring. (2) **"Drawn by the page"** is read from the page's existing answer to
  each batch (`voxels.drawn`, the chunks' GPU bytes): the batcher keeps the chunks drawn anew and not yet answered
  (`pageDrew`), handed to the runtime on the world's connection; no new channel. A draw sent again over one shown (an
  edit, the relief ring) leaves the chunk drawn. (3) **The light**: `lighting.nearSettled` in the page's stats (the
  existing page→simulation path; a new field of `ctx.stats.lighting` / `$flow.stats.lighting`, not of `ctx.lighting`):
  the light volume's level-0 bricks within 4 bricks (8 m) of the eye at their settle count and no level-0 block within a
  block of the eye's still to be looked at; true when the page's store is not the volume (its tier, WebGL 2,
  `?voxelLight=off`), false while the volume is the store and not made. Only a report the page made after its near field
  was found drawn is taken (one sent before it drew the chunks would read the volume before they reached it), and only
  for worlds a page draws (no page, no stats: nothing to wait for). The volume's whole settle (40 s and more at Play) is
  not waited for: it would always run into the bound. (4) **Play's first scene**: held only when the project asks with
  the existing opt-in: `ctx.scenes.load(startScene, {waitReady: true})` on a scene already loaded and not ready starts
  the same `settling` transition (it was a no-op); nothing stored, no automatic hold for projects that do not ask.
  (5) `SCENE_READY_WAIT_S` unchanged (30 s).
- **49g.5** (default chosen, owner to confirm): (1) **the stand-in without the volume** is a light of the scene
  (`VoxelIndoorLight`, `voxel-indoor-light.ts`) built where the volume's read is (after the held ambient and hemisphere
  lights): the read's own cover (`sunFieldCover`) and share (`volumeStandInShare`) at weight 0, nothing else; present
  only while a voxel world is drawn (its sun field made) and the volume is not the store, so a page without voxel
  worlds is unchanged; lit particles keep the plain term and the far shade opts out, as from the volume. The enclosed
  region flag is not used (49g.4's reason). (2) **`?voxelLight=off`** now draws low's look (with the stand-in), so a
  comparison against it is against direct-only-with-indoor-share, not 49f.6's A2. (3) **L1** sits on the quality level
  in project schema 8, add-only; `levelLighting` lays it over the tier's switch alone (every other volume setting the
  tier's); the editor's Quality panel shows it as a select (*Light volume* / *Direct only*, empty: the tier's). (4) Low's
  `lightVolume` memory row is kept (a level may turn the volume on there); with it off nothing is allocated (no volume,
  no walk feed).

### Independent review (close)

2026-12-05, a fresh agent that built none of 49g; read only (`git diff 8f7dce97..HEAD`, AGENTS.md, the charter, this
plan, the register, the brief's 49g section); no tests, gate or pictures run. §3–§6 are unchanged against 8f7dce97 (the
diff starts in §7). The rows against §4: **49g.1 partly met**: the wide update and the fitted pacing are built and unit
proven, but the settle the item was for did not move (street/room/night 16–32 s, room from Play 41–49 s; D852 open);
**49g.2 partly met**: the model's spread fell, the town's cells did not, a brick costs 25–30 % more and the settle is
slower; **49g.3 met** in the model and the town's cells; **49g.4 partly met** (its own row says so; D1000);
**49g.4b met** (real streamer and runtime, the page's answers by hand; stills read); **49g.5 met** (five cameras and
the sequence read). "CPU twin equal to the WGSL" (49g.1, 49g.2) is proven as a one-thread model against a workgroup
model on the town's bricks plus the WGSL's text (`light-lanes.test.ts:43`, `light-sun.test.ts`): the GPU's own result
is seen only in pictures and the `?surfaceRead=` probes. Formats: only L1, and whole (validator `materials.ts:985`,
descriptor and Quality panel, canonical form, export, docs, `quality-voxel-light.test.ts` over HTTP with a reopen).
Rules: no file past 2,000 lines but the generated ones, the size ratchet only shrank, no eslint-disable, no history in
source comments, no runtime import of editor/server/MCP, `AmbientHold` and the chunk box moved, not copied; no
per-project cap.

**MUST (before the phase run)**
- The picture set runs at low (`docs/pictures.md:14`), and low now draws no volume (`quality-levels.ts:271`): the
  close's L1–L8 and E6 would show none of 49g.1–49g.4 (all of option A) nor E6's settle race (D835). Take the lighting
  cameras and E6 once more at medium (or at low with `&voxelLight=volume`) for the read and the acceptance page.

**SHOULD**
- `ctx.scenes.ready` can turn false after it was true: `voxel-worlds.ts:692` reads the last report's `nearSettled`,
  which any edit, lamp change or walk change within about 8 m of the camera makes false
  (`voxel-light-volume-eye-round.ts:55-63`) at medium and high; a loading screen bound to it flashes while a player
  digs. Not observed (the room trace stood still). D1002.
- `volumeBricksFor` (`voxel-light-volume-pacing.ts:74-76`) jumps where the fitted floor crosses the share: floor 3.4
  of 3.5 ms gives 2 bricks, 3.6 gives 70. The fit's floor wanders by a third (the test's own 1.9–3.7 for 2.8), so at
  60 Hz (3 ms share) a dispatch may swing between the two. D1003.
- A near brick that waits for a slot stays stale (`markStale` takes it slotless, `volumeStaleOrder` skips it), so ready
  holds to its 30 s bound when the slot budget is full round the eye; and the timeout's message
  (`runtime-scenes.ts:393`) still names only "drawn or colliding", not the light.

**NOTE**
- Tests changed: the pacing bounds loosened (`pacing.test.ts:77` 1.25 → 1.4, `:119` 2.8 → 2.6; the "falls from the
  fifth frame" check dropped): fair, the probe steps sizes ±25 % on purpose and following within a second is still
  held. The window room's reference now the mean of four seeds (`reference.test.ts:139`): fair for a bias check, but
  one seed sits at the ±10 % bounds. `gate-failed.mjs` counting the three checklist as code: fair. No wall-clock assert.
- A sun or sky jump scales every slot's light, lamps' bounce included (`voxel-light-volume.ts:808`,
  `voxel-light-volume-start.ts:81-95`): a lamp-lit room at a noon → night switch goes dark and comes back over its
  settle; the coarse cap does the same to lamp light read from coarse levels at night (the stand-in is near 0 then).
- Sun records are read across workgroups of one dispatch while others write them, and a slot taken anew holds its
  last owner's record until its first update: a transient phantom patch for an update, if any; unmeasured.
- "Settled" round a moving eye (`following.ts:69-83`) also passes an edit's or a lamp's stale bricks in the edge rows,
  and counts x/z edges only (a vertical move never settles: the safe side).
- Constants sized to the bench: `VOLUME_SUN_REACH_BRICKS` 2 (a sun patch past 4 m is left to the rays),
  `SCENE_READY_NEAR_M` 16 ("a room's width"). Algorithm constants, not caps; worth a line in the register.
- The render spec's L1 row says "a project without it draws as before": at low it now draws without the volume.

**For the owner's eyes**: the low look (rooms evenly lit at 0.2: D1000; a sealed cellar or a deep cave is never dark
at low, which 2026-11-18's "no minimum brightness" may not have meant; the cave's ring, D1001); option A at medium in
motion (the settle is still 16–49 s; is it now acceptable?); 49g.2 kept or dropped (cost +25–30 % a brick against a
smoother model and an unchanged town); ready at medium about 8–9 s from Play (was 2.8 s); the §7 defaults; D835.

- **Close fixes** (default chosen, owner to confirm): (1) **the volume's pictures** are taken at low with the volume on
  (`--query '&voxelLight=volume'`, the page's switch L1 lays over the tier), not at medium: the same tier, resolution
  and cap as every picture before 49g.5, so L42–L46 and E27 stand beside 49f-c's L1–L4, L7 and E6 with only 49g.1–49g.4
  between them; medium's other settings (its shadows, its own volume settings, 60 Hz) would change more than the
  volume. New ids, never reused: L42–L46 (runs `dayVolume`, `lampsVolume`) and E27 (`play-profiler-volume`); a camera
  now comes once a run (it came once in the list). (2) **Ready once** (D1002): the near field and the light round the
  camera are waited for only until the scene is first ready after its load (or reload: a new batch); collision under
  the characters and the far field are still asked each time (as before 49g.4b), so a player who outruns the collision
  still reads false. Chosen over "true for good once its transition ended" (a scene loaded without a transition has
  none). (3) **The pacing** (D1003): a dispatch's bricks take max(share − floor, min(floor, share)) of room: as before
  while the floor is under half the share; past it the floor's own time of work (at least half of what a dispatch
  costs is work), the share's at the share and over it. Continuous in the floor; a dispatch then runs over the share by
  at most the floor, as before past the share (it ran over by the floor there already). (4) **A slotless near brick**
  (waiting for a pool slot, never updated while the pool is full round the eye) is not waited for by
  `nearSettled`: it reads its coarse levels meanwhile; holding ready for a slot that may not free while the eye stays
  would always run into the 30 s bound. (5) **The timeout's message** names each wait still open, per world: the world
  opening, near chunks drawn round the focus, collision under a player, the far field, the light round the camera.

## 8. Progress

| Item | Status |
|---|---|
| 49g.0 | DONE 2026-12-04: no three newer than r187; slow list green 355 s; before tables in §9: low settle street/room 16–32 s, night 8–16 s; medium/high room not in 32 s; dispatch floor ~3 ms; room cells 0.35; low lighting 5.05 ms; ready at 1.8–2.8 s, light settled 41–45 s from Play |
| 49g.1 | DONE 2026-12-04 (bound reached): update wide (4 lanes a holding cell, cells compacted) + pacing by a fitted floor and brick cost; floor ~3 ms → 0.2–2 ms, ~0.05–0.09 ms a brick; settle not moved: low street/room/night 16–32 s (room stale at 16 s 2,253 → 1,614; night was 8–16 s); low lighting 4.49 ms (was 5.05, not resolved); look unchanged |
| 49g.2 | DONE 2026-12-04 (bound reached): sun-lit faces under cover kept as 3 records a brick; each brick face picks 4 from the 5³ bricks round it; cells under cover cast a 5th ray aimed at them, rays leave picked faces' sun (counted once). Model: spread 0.405→0.270 (8), 0.227→0.193 (64), error not up. Town noon: cells not moved (room .346/.343 off); a brick +25–30 % dearer; settle slower |
| 49g.3 | DONE 2026-12-04: filter share 1/√(rays held), stops across surface backing and cover, coarse levels filtered (D717). Model: spread .270→.213 (8), .193→.100 (64), error not up. Town low cells room .346→.226–.277, street .137→.117–.124, night .182→.131–.147; L02 not clearly calmer; no leak seen; cost a brick not moved (A/B) |
| 49g.4 | DONE 2026-12-05, partial: start as a blend, coarse cap at the stand-in, settled round a moving eye; stale bricks waiting long take at most half a dispatch so a start's room is lit first (unit): room at Play dark from 4 s (was 8–16 s), its far part at the stand-in 1–2 s; GPU cover traced covered (probes); stand-in 0.2 looks street-shade bright: owner question (D1000 open) |
| 49g.4b | DONE 2026-12-05: ready waits for the near field (16 m round the focus, level 0) drawn by the page (its `drawn` answers) and a later stats report with the light round the camera settled (`lighting.nearSettled`, 8 m; true with no volume); `waitReady` on a loaded scene holds the start scene. Room at Play: ready 2.8 s, 8 chunks → 8.2–8.9 s, 212 chunks, lit |
| 49g.5 | DONE 2026-12-05: low draws no volume (tier entry), the flat term at `indoorShare` under the sun field's cover in its place (`voxel-indoor-light.ts`); L1 `voxelLight` (volume \| off) through schema, `setEnvironment`, adapter, Quality panel, export, docs. Low orbit: lighting 5.8 ms → absent, near 5.1 → 2.4, ballast 44 → 176 (B A B). Rooms evenly lit, no settle (D1000 brightness, D1001) |
| 49g.6 | DONE 2026-12-05: review (89cbeecb), close fixes (L42–L46, E27; D1002, D1003, D1004 fixed); phase run GREEN at 146476af (73/73 settled, 3,325 s); read 43 as before, 28 expected, 2 wrong (E5 fixed, L45 D1005); acceptance-49g (five questions) on the review page with 49f-c |

## 9. Results

### 49g.0

Measured 2026-12-04 18:57–19:28 UTC on this host (Intel Iris Xe, WebGPU, 1280 × 720, the tier's own cap: low 30 Hz,
medium and high 60 Hz) on staging's 8 km town (`voxel-slice`, world `far`; far cache current: revision 1677 = the
world's), from the built head of `phase-49g` (8f7dce97), each run alone in a `systemd-run` scope capped at 10 G, one run
a configuration (a baseline; no difference is claimed). Load (1 min) beside each run. Raw output, logs and pictures:
`~/.cache/thirdlight-phase49g/work/49g.0/` (`B1-low-on`, `M-medium`, `M-high`, `H1-low-on.json`, `H-medium.json`,
`R-room`, `R-street`, `*.uptime`). Commands: 49f.6's (`light-shots --only street-noon,room-window,night-lamps
--arrival-shots --arrival-at 1,2,4,8,16,32 --refine-wait 150 --edits 0`; medium and high `--only room-window,night-lamps
--arrival-at 2,8,16,32`; `headroom --quality low --copies none --scales none --tag on`).

**three.js.** No release newer than the pinned 0.187.0 (r187): npm's `latest` is 0.187.0 (published 2026-10-30), no
0.188 exists. Nothing to assess against `docs/three-upgrade-checklist.md`; three stays at 0.187.0.

**Slow list** (`tests/slow-unit-files.json`, 29 files, run once in two parts at 6 workers in a 10 G scope): GREEN.
Part 1 (the six largest) 6 files, 77 tests, 204 s (load 4.6); part 2, 23 files, 241 tests, 151 s (load 5.6). 355 s in all.

**Settle** (stale bricks 0, from the camera's move; the arrival pictures' progress; 49f.6's in brackets):

| Camera | low (B1, load 7.5) | medium (load 2.0) | high (load 3.1) |
|---|---|---|---|
| street at noon (first camera) | 16–32 s, 4,224 stale at 16 s [16–32 s] | — | — |
| room with a window | 16–32 s, 2,253 stale at 16 s [16–32 s] | not in 32 s, 4,271 stale; first camera after Play [not in 32 s] | not in 32 s, 5,378 stale [not in 32 s] |
| night with lamps | 8–16 s [8–16 s] | 8–16 s [8–16 s] | 16–32 s [16–32 s] |
| refined (every brick at its history) | not in 150 s more at the street [same] | — | — |

Play's start to settled (`--ready-trace`, below): street 41.2 s [about 38 s], room 42–45 s.

**Dispatch** (the last 16 dispatches when each shot was taken, `storeState.timings`):

| Run, camera | bricks a dispatch (median) | ms a dispatch (median) | the pacing's ms a brick |
|---|---|---|---|
| low, street | 20–32 (22) | 2.3–7.3 (3.2) | 0.126 [0.13] |
| low, room | 22–31 (28) | 2.7–4.6 (3.2) | 0.123 [0.73: 3–4 bricks] |
| low, night | 69–149 (96) | 2.7–9.3 (3.8) | 0.046 [0.025] |
| medium, room / night | 20–41 (27) / 60–96 (82) | 2.5–5.2 (3.2) / 1.6–4.2 (2.6) | 0.144 / 0.030 |
| high, room / night | 33–35 (34) / 43–65 (56) | 2.5–5.1 (3.0) / 1.6–5.8 (2.8) | 0.090 / 0.051 |

The floor stands (about 2.6–3.2 ms a dispatch whatever it holds). This run's room did not sit in the 3–4-brick collapse
49f.6 caught (it read 22–31 bricks at 0.12 ms); the pacing's state there depends on what came before. The settle times
are the same as 49f.6's.

**Blotches** (`cells`: mean relative difference of same-face neighbours in a ±4 m box, at the settled shot): low street
0.135, room 0.348, night 0.175 [0.14, 0.36, 0.18]; medium room 0.358, night 0.166; high room 0.316, night 0.189.

**Cost** (headroom on the town orbit). Low (load 2.5): lighting 5.05 ms (spread 0.63) [5.29 ± 1.69], near 5.1 (1.9),
far 3.26 (1.2), shadows and post below resolution; frame GPU 7.62 ms [16.65] with the ballast reading 0.23 ms a unit
[0.126]: the frame GPU line differs run to run and is not compared. Medium (load 4.4): the page did not hold 60 Hz at no
load (40 of 154 frames missed, ballast held 12), so its lighting 1.85 ms (spread 1.04) is not a reading; high not run.
Medium and high: **unverified on target hardware**; their share is 3.0 ms live, 1.5 ms idle at 60 Hz. The volume-off
headroom (49f.6's H2 fault) was not rerun.

**Ready against the light (49g.4b's before).** `run.mjs play-start` records neither `ctx.scenes.ready` nor the light
and starts at the project's own camera, so a bench switch was added: `light-shots --ready-trace` (the camera's behaviour
counts `ctx.scenes.ready` over the loaded scenes each step; the bench samples it, the page's drawn near chunks and far
nodes, and the volume's progress every quarter second from Play at the first camera of `--only`; the camera is sent
there 0.2 s after the page answers). Low:

| Play's start in | ready true | near chunks drawn then (final) | near count still | light settled |
|---|---|---|---|---|
| the room (load 1.9) | 2.8 s | 8 (268 at 16 s; 329 at 42 s) | 42 s | 42–45 s (4,877 bricks waiting at ready; 9,300 stale at 9 s) |
| the street (load 3.7) | 1.8 s | 9 (267 at 18 s) | 17.9 s | 41.2 s |

Ready turns true as soon as the focus' chunk is drawn, about 40 s before the light round it has settled and 15–40 s
before the near field is all drawn: a loading screen bound to it lifts onto a half-streamed, unlit world (as the
voxel-ready module says: the light is not waited for).

**Pictures** (opened; the lighting cameras' stills are 49f-c's pack, not retaken):
- `B1-low-on/room-window-arrive-2s.png`: a dark room, windows bright, faint metre-wide light blobs on the walls beside
  them, the floor tiles barely visible, ceiling black.
- `B1-low-on/room-window-arrive-8s.png`: the floor a little lighter with blotchy patches on the tiles near the windows;
  the wall blobs as at 2 s.
- `B1-low-on/room-window.png` (settled): as at 8 s; patches about a metre on the floor, streaks beside each window.
- `B1-low-on/night-lamps-arrive-2s.png`: the houses still lit as at noon (pale grey gables under a black sky).
- `B1-low-on/night-lamps-arrive-8s.png`: the left gable dark brick with the lamp's warm light, the far left house half
  dark; the right front's upper half still pale.
- `B1-low-on/night-lamps.png` (settled): the far left house dark, the fronts lit by the lamps; as 49f.6's.
Motion is unverified (stills over time).

**Check**: the generators (no change), build (first red: check-size, the bench's `main` 406 lines with the switch; the
first shot moved into a helper, same code, after the runs), lint, docs check by hand; `tools/gate.sh check` GREEN, 342 s
(`gate-check-20261204-193119`, load mean 8.8).

### 49g.1

**What was built** (two commits, each the WGSL and its CPU twin with the test pairing them): `15570cca` the update
dispatched wide (a workgroup a brick's face of 256 threads: four lanes a cell, a face's rays dealt round them, ray r to
lane r mod 4, its number in the brick's sequence unchanged; the lanes' sums added in lane order in the workgroup) and
the pacing by a fitted floor and brick cost (`voxel-light-volume-pacing.ts`); `bf0d86be` the second attempt: the
brick's cells holding light listed in the workgroup first (one thread a cell, then a count before each), so only
their lanes cast rays and the threads past them have none. The estimator is unchanged (same rays, blend, filter,
emitters): only the order a face's sum is taken in differs. CPU twin: `voxel-light-volume-lanes.ts`
(`volumeWorkgroupSums`, `volumeRayUv`, `volumeRayHash`).

**Tests.** `light-lanes.test.ts` (tools/voxel-bench, the town's derived bricks, about 6 s): the layout deals each ray
of a holding cell to one lane exactly (rays 1–13), the WGSL carries that layout (the list, the slot and lane, the ray
loop, the barriers, the lane sums' order, the jitter hash), and on 24 of the town's level-0 bricks at 4 and 6 rays each
face's workgroup sum equals the one-thread-a-face sum of the same rays (each ray cast once, none for a cell holding no
light, f32 to 1e-6). The pacing test: a fitted floor and cost from readings; 2.8 ms a dispatch and 0.05 ms a brick
after a dear spell hold about (3.5 − 2.8) / 0.05 = 14 bricks (the pacing before sank to one brick there and stayed:
run once on a copy of it); a floor past the 60 Hz share fills to the share's bricks; stalls, a rise, a short reading.

**Measured** 2026-12-04 19:46–20:21 UTC, staging's town (far cache 1677 = world 1677), WebGPU, 1280 × 720, the tier's
own cap, each run alone in a 10 G scope, one run a configuration (a baseline; no difference is claimed past it); 49g.0's
commands. Raw: `~/.cache/thirdlight-phase49g/work/49g.1/` (`B1-low-on` attempt 1, `B2-low-on` attempt 2, `M-medium`,
`M-high`, `H1-low-on.json`, `*.uptime`).

| Camera (low) | before (49g.0) | attempt 1 (15570cca, load 3.8) | attempt 2 (bf0d86be, load 5.4) |
|---|---|---|---|
| street at noon | 16–32 s, 4,224 stale at 16 s | 16–32 s, 3,985 | 16–32 s, 4,027 |
| room with a window | 16–32 s, 2,253 | 16–32 s, 1,693 | 16–32 s, 1,614 |
| night with lamps | 8–16 s | 16–32 s, 1,047 | 16–32 s, 840 |

Medium (load 3.3; shares, unverified on target hardware): room not in 32 s, 2,211 stale [4,271]; night 16–32 s
[8–16 s]. High (load 4.3): room not in 32 s, 4,203 stale [5,378]; night 16–32 s [16–32 s].

| Dispatch (last 16, attempt 2) | bricks (median) | ms (median) | fitted floor, ms a brick |
|---|---|---|---|
| low street / room / night | 26–46 (36) / 24–45 (34) / 50–91 (67) [22 / 28 / 96] | 3.52 / 3.61 / 3.68 [3.2 / 3.2 / 3.8] | 0.50, 0.085 / 2.05, 0.052 / 0.92, 0.040 |
| attempt 1 low street / room / night | 28–54 (39) / 26–54 (37) / 54–114 (77) | 3.88 / 3.50 / 4.45 | 0.18, 0.088 / 0.54, 0.071 / 0, 0.049 |
| medium room / night | 17–41 (27) / 46–88 (64) [27 / 82] | 2.49 / 2.74 | 0.38, 0.079 / 0, 0.045 |
| high room / night | 29–51 (40) / 37–65 (49) [34 / 56] | 2.96 / 2.96 | 0.49, 0.064 / 0.13, 0.055 |

**What it shows.** The floor went (a dispatch's fixed time fits at 0–0.5 ms in most runs, 0.9–2 ms in two, against
about 3 ms a dispatch whatever it held), but the settle at low did not move: the update was already as wide as the GPU
at low's 22–31 bricks, and it is now bound by its throughput inside the share: about 0.04–0.09 ms a brick, so the
3.5 ms share holds 35–70 bricks a frame, about 1,000–2,000 a second, and a jump into a room restarts the level-0
window's ~6,000 bricks at 8 updates each (about 48,000 brick updates: 25–45 s). The same share held three to eight
times more bricks only when raised to 10 ms (49f.6's A4). The night camera's settle slowed from 8–16 s to 16–32 s:
the pacing now holds the share (a median dispatch 3.7 ms) where the old one ran past it (96 bricks at 3.8 ms); one run
each, so not resolved. Blotches unchanged (cells: street 0.136, room 0.335, night 0.177 [0.135, 0.348, 0.175]). The
bound was reached after the second attempt (two measured runs, 15 minutes): no third.

**Cost at the orbit** (low, `headroom`, load 3.5–4.2): lighting 4.49 ms (spread 0.8) [5.05, spread 0.63]; near 5.36
(2.28), far 2.77 (1.29); one run each at different hours: not resolved.

**Pictures** (opened against 49f-c's pack `~/.cache/thirdlight-pictures/gate-phase-20261203-050829/`; packs
`~/.cache/thirdlight-phase49g/work/49g.1/pictures/` (L1–L5) and `pictures-b/` (L6–L8, E6); all taken and settled):
- L1 street at noon: Sees the same street, fronts, fences and shade as before. Wrong: nothing new. Sure: yes.
- L2 room with a window: Sees the dark room, bright windows, blotchy patches on the floor and walls by the windows.
  Wrong: the patches sit in other places (another noise draw), as large and as many; the blotches stand (49g.2, 49g.3).
  Sure: yes, same look.
- L3 cave: Sees the same tube, the mouth and the valley. Wrong: nothing new. Sure: yes.
- L4 street at night: Sees the lamps' pools on the fronts and the ground as before. Wrong: two or three more lit specks
  on the dark slope top left (one in the baseline). Sure: the rest the same.
- L5 far view: the same town and massif, the same pink specks at the frame's edges. Sure: yes.
- L6 many lamps, street: Sees the same lit fronts, the glowing strip, the ground's pools. Wrong: the round soft blobs on
  the two gables in the middle are as before, placed differently. Sure: yes.
- L7 many lamps, room: the same warm room, stair, ceiling. Wrong: nothing new. Sure: yes.
- L8 many lamps from 45 m: the same lit streets and teal glow. Sure: yes.
- E6 Play with the Profiler: the town orbit drawn, the timeline and the frame's spans readable; settled this take
  (D835's race did not show in one take: not claimed fixed). Problems reads 7 (6 in the baseline), not looked into.
- Arrival stills (`B2-low-on`): room at 2 s a dark room with faint metre-wide blobs on the walls, the floor barely seen;
  at 8 s the floor's tiles show with blotchy patches near the windows: as 49g.0's. Night at 2 s the houses still lit as
  at noon (pale gables); at 8 s the left gable dark brick with the lamp's light, the far left house and the right
  front's upper part still pale: as 49g.0's. Motion unverified.

**Check**: the slow list's light-volume files (`voxel-light-volume-glow`, `-reference`) once in a 10 G scope: GREEN, 23
tests, 45 s. The generators (no change), build (first red: the STATUS row 406 characters, shortened), lint, docs check
by hand; `tools/gate.sh check` GREEN, 392 s (`gate-check-20261204-202555`, load mean 13.0).

### 49g.2

**What was built** (commits `5c7f3574` the Node model and CPU twin with the bench-room test; `5c44c169` the WGSL, its
twin and the test pairing them; the docs' commit after). `voxel-light-volume-sun.ts` (the twin: records, picks, the hit
test, the aimed ray), `voxel-light-volume-sun-wgsl.ts` (its WGSL), the update's entry point (`voxel-light-volume-wgsl.ts`:
cover a cell, a record built by the face toward the sun, two candidates a thread weighed, four rounds of a packed
maximum, the aimed ray on the lane after the last ray's with its own sequence, `direct_light` without the sun at a face a
pick counts), `volumeWorkgroupEstimates` (`voxel-light-volume-lanes.ts`), the model's `sun` option
(`VolumeUpdateModel`, `voxel-light-volume-reference.ts`), a 3-record storage buffer a slot (`VolumeGpu`), the flag
`?voxelVolume=sunAim:0`. Nothing stored; the lamp and glow lists unchanged. Decisions in §7.

**The model** (the bench room of `voxel-light-volume-reference.test.ts`: 4 × 2.5 × 5 m, a 1 m window in the west wall, sky
0.8, the sun 3 low from the west: a patch on the floor, a lit sill; low's 4 rays, the filter on; 2 seeds; 56 of the
336 surface faces against the path-traced reference at 1,024 rays and 5 bounces; `voxel-light-volume-sun.test.ts`):

| | spread (`cells`) at 8 | at 64 | mean relative error at 8 | at 64 | mean / reference at 8 | at 64 |
|---|---|---|---|---|---|---|
| before | 0.405 | 0.227 | 0.520 | 0.188 | 0.672 | 0.849 |
| after | **0.270** | **0.193** | 0.422 | 0.179 | 0.706 | 0.863 |

The model's light sits under the reference before and after (its cells only the room's: the street's bounce through the
window has no held light; 0.85 refined, as before). Counted once: with no sky, 128 updates, the room's light with the
aimed ray is 1.016 of without (1.63 with a hit's sun kept on picked faces). On the way: a jittered face point counted a
patch's edge twice (+14 %, fixed points); a ray taken from the four (not added) gave 0.394 → 0.270 at 8 and 0.229 →
0.198 at 64 on 3 seeds; per-cover picks were needed (the patch was never picked: roofs and the street outweighed it).

**Tests.** `voxel-light-volume-sun.test.ts` (Node, 3 tests, about 23 s): the records (the sill's two faces under the
lintel, the street's ground beside it left out, the power of two lit faces), the picks of the room's ceiling cells, the
hit test; the bench room before/after (fails with the aimed ray off: spread not lower); counted once (fails at 1.63 with
the hit's sun kept). `tools/voxel-bench/light-sun.test.ts` (the town's bricks, about 2 s): the WGSL carries each step
(records, candidates, rounds, the aimed lane and sequence, the hit test, the estimate, five barriers in uniform control);
on 12 of the town's level-0 bricks under a low sun each face's workgroup estimate (lanes, the aimed ray on lane 0)
equals one thread's (rays in turn, then the aimed ray), f32 to 1e-5: 1,542 faces, 358 aimed, 137 picks, 64 hits leaving
their sun. `light-lanes.test.ts`: five barriers. `voxel-light-volume-settings.test.ts`: the flag.

**Measured** 2026-12-04 21:02–22:20 UTC, staging's town (far cache 1677 = world 1677), WebGPU, 1280 × 720, low's 30 Hz
cap, each run alone in a 10 G scope; 49g.0's commands (`light-shots --only street-noon,room-window,night-lamps
--arrival-shots --arrival-at 1,2,4,8,16,32 --refine-wait 150 --edits 0`, `headroom --quality low --copies none --scales
none`). Raw: `~/.cache/thirdlight-phase49g/work/49g.2/` (`B2-on`, `B3-on`: a ray taken; `B4-off`: `sunAim:0`, the page
reported `sunAim: false` at all three cameras; `B5-on`: the ray added; `H-on.json`, `H-off.json`; `*.uptime`).

| `cells` (low) | 49g.0 / 49g.1 | off (B4, load 2.5) | a ray taken (B2, B3, load 6.0–6.5) | a ray added (B5, load 6.3) |
|---|---|---|---|---|
| street at noon | 0.135 / 0.136 | 0.137 | 0.141 / 0.140 | 0.137 |
| room with a window | 0.348 / 0.335 | 0.343 | 0.368 / 0.362 | 0.346 |
| night with lamps | 0.175 / 0.177 | 0.175 | 0.182 / 0.181 | 0.182 |

| Settle (low; stale units at 16 s; settled) | off (B4) | a ray added (B5) | a ray taken (B2 / B3) |
|---|---|---|---|
| street | 3,707; 16–32 s | 4,988; not at 32 s (725) | 5,277 / 4,124; not at 32 s |
| room | 2,222; 16–32 s | 2,557; 16–32 s | 3,297 / 3,008; 16–32 s |
| night | 762; 16–32 s | 2,103; 16–32 s | 2,434 / 2,049; 16–32 s |

Dispatch (median of the last 16): off 33 bricks at 3.2–3.7 ms (0.087–0.098 ms a brick at noon); on 24–29 bricks at
3.1–3.4 ms (0.104–0.108 ms a brick): a brick costs about 25–30 % more (the cover walk a holding cell, the record's
four sun walks a face on the face toward the sun, 375 candidates read and four rounds a workgroup, the fifth ray). The
night (no sun: no records, picks or aimed ray) also read fewer stale units off (762 against 2,049–2,434): its update is
dearer with the bigger program alone, or the host's load (2.5 against 6.0–6.5): one run each, not resolved.
Headroom at the orbit (low): lighting 4.60 ms (spread 0.58) on, 5.58 (1.31) off, same hour [49g.1 4.49]: not resolved.

**What it shows.** In the model the aimed ray halves the sun's share of the noise (the patch is found every update),
but the town's noon has little sun indoors: the sun is high (0.89 up) and the walls 0.5 m thick, so the room's windows
let in almost no patch; its blotches are the sky through the windows (49f.6 §4 cause 1), which this item does not aim at.
So the room's `cells` did not move (0.346 against 0.343 off), and taking a ray made it worse (0.362–0.368). The bound
was reached after the second attempt (a ray added): no third. Not measured: a low sun in the town (no camera has one).

**Pictures** (opened against 49f-c's pack `~/.cache/thirdlight-pictures/gate-phase-20261203-050829/` and 49g.1's
retakes; `~/.cache/thirdlight-phase49g/work/49g.2/pictures/` (L1–L5) and `pictures-b/` (L6–L8, E6), all taken and
settled):
- L1 street at noon: Sees the same street, fronts, fences and shade. Wrong: nothing new. Sure: yes.
- L2 room with a window: Sees the dark room, bright windows, the blotchy patches on the floor tiles and the wall blobs
  by the windows. Wrong: the metre-wide blotches are **not smaller or fainter**: as many and as large, in other places
  (another draw); no doubled or brighter patch, no light through a wall. Sure: yes.
- L3 cave: the same tube, mouth and valley. Sure: yes.
- L4 street at night: the lamps' pools as before; the few lit specks on the slope top left as in 49g.1. Sure: yes.
- L5 far view: the same town and massif, the pink specks at the frame's edges as before. Sure: yes.
- L6 many lamps, street: the same lit fronts and the gables' soft blobs (placed differently). Sure: yes.
- L7 many lamps, room: the same warm room, stair and ceiling, nothing brighter or darker. Sure: yes.
- L8 many lamps from 45 m: the same lit streets and teal glow. Sure: yes.
- E6 Play with the Profiler: the orbit drawn, the timeline and spans readable, settled this take. Problems reads 10
  (7 in 49g.1, 6 in the baseline): not looked into.
Motion unverified (stills).

**Check**: the slow list's light-volume files (`voxel-light-volume-glow`, `-reference`) once in a 10 G scope: GREEN, 23
tests, 44 s. The generators (no change), build (first red: the STATUS row 503 characters, shortened), lint, docs check
by hand; `tools/gate.sh check` GREEN, 380 s (`gate-check-20261204-222333`, load mean 12.8).

### 49g.3

**What was built** (commit `34e9d581`: the filter's CPU twin, the update's Node model, its WGSL and the tests pairing
them; `d3910bb9`: the comparison flag). `voxel-light-volume-filter.ts`: the share (1 / √(rays held), the variance of a
brick's blended mean kept on the brick, `volumeHistoryVariance`), the rule (`volumeFilterTakes`: holding light, the same
backing, the same cover), the write, the workgroup's tile (`volumeWorkgroupFilterTakes`) and its WGSL. The update's entry
point (`voxel-light-volume-wgsl.ts`): the brick's cells and the ring round it across the face's axis fill the tile in the
first phase (threads 64–127 the ring), the write reads it for its four neighbours, every level (`volume_level_word` reads
a coarse level's words through its own index rows). `sun_covered` takes a level. The old share (0.5 / (updates + 1)) is
gone from the layout. `?voxelVolume=filterStops:0` (diagnostics `filterStops`) takes every neighbour holding light.
Decisions in §7.

**The model** (`voxel-light-volume-filter.test.ts`, the bench room of 49g.2 moved to `voxel-light-volume-room-fixture.ts`:
4 rays, the sun's aimed ray on, 2 seeds, 56 of 336 surface faces against the reference at 1,024 rays and 5 bounces; before
= the old share, every neighbour holding light):

| | spread at 8 | at 64 | mean relative error at 8 | at 64 | mean / reference at 8 | at 64 |
|---|---|---|---|---|---|---|
| before | 0.270 | 0.193 | 0.422 | 0.179 | 0.706 | 0.863 |
| after | **0.213** | **0.100** | 0.389 | 0.178 | 0.710 | 0.865 |

Rays held: 18.9 at 8 updates, 117 at 64 (share 0.230 and 0.092, against 0.056 and 0.0077 before). The furnace keeps its
light with the filter (1.020 against 1.022). **No light across a wall**: the two rooms behind one cell of wall
(`voxel-light-volume-reference.test.ts`, a lamp in one) stay exactly 0 with the new filter. **Through a door** (a room
whose only light comes from the sky through a 1 × 2 m door): the room's mean is 1.064 of the unfiltered with the stops,
1.188 without them; the test fails if the stops let the street's cells count (the threshold, under its lintel, is
covered; the street is not). The room test of the reference file read eight faces of one draw, which the draw alone moves
0.90–1.10 of the reference unfiltered; it now takes the mean of four draws (0.919 after; 0.984 before on the same four):
the filter lowers those eight faces' peaks a little, the room's mean is unchanged.

**WGSL and twin.** `tools/voxel-bench/light-filter.test.ts` (the town's bricks, about 3 s): the WGSL carries each step
(the tile, the ring, the stops flag, every level, the barriers still five); the ring's 64 places are exactly those a brick
cell's neighbour can take; on the town's level-0, level-1 and level-2 bricks beside solid each holding cell's counted
neighbours from the tile equal the model's rule cell by cell (13,506 faces, 42,269 counted, 3,294 refused by backing,
1,669 by cover). `light-sun.test.ts` and `voxel-light-volume-settings.test.ts` follow the changed lines.

**Measured** 2026-12-04 22:52–23:18 UTC, staging's town (far cache 1677 = world 1677), WebGPU, 1280 × 720, low's 30 Hz
cap, each run alone in a 10 G scope, 49g.0's commands. **The host was loaded** (load 15–34: another session's Blender and
a production headless browser on the GPU), so the settle and cost are not comparable with 49g.2's hours; B2 and B3 are a
same-hour pair. Raw: `~/.cache/thirdlight-phase49g/work/49g.3/` (`B1-on`, `B2-off` = `filterStops:0`, the page reported
`filterStops: false` at all three cameras, `B3-on`, `H-on.json`, `*.uptime`).

| `cells` (low) | 49g.2 | B1 on (load 34) | B2 stops off (load 20) | B3 on (load 15) |
|---|---|---|---|---|
| street at noon | 0.137 | 0.124 | 0.092 | 0.117 |
| room with a window | 0.346 | 0.277 | 0.238 | 0.226 |
| night with lamps | 0.182 | 0.147 | 0.108 | 0.131 |

| Settle (low; stale units at 16 s; settled) | 49g.2 (B5) | B2 stops off | B3 on |
|---|---|---|---|
| street | 4,988; not at 32 s (725) | 7,393; not at 32 s (5,865) | 4,717; not at 32 s (719) |
| room | 2,557; 16–32 s | 2,671; 16–32 s | 2,777; 16–32 s |
| night | 2,103; 16–32 s | 50; 16–32 s | 1,026; 16–32 s |

Dispatch (the pacing's ms a brick, street / room / night): B2 off 0.108 / 0.096 / 0.050, B3 on 0.102 / 0.095 / 0.046:
the stops' cover walks cost nothing that resolves. B1 read 0.154 / 0.124 / 0.331 under load 34 (the night's dispatches
1.9–11.9 ms for 8–35 bricks): the host, not the update (B3 an hour later read 0.046). Headroom at the orbit (low, load
14–17): the page missed 38 of 88 frames at no load (30 Hz not held), lighting 2.57 ms (spread 1.67): not a reading; not
rerun (the measuring bound). **What it shows**: the cells' spread fell 20–35 % in the room and 10–30 % outdoors against
49g.2's (beyond the run-to-run spread of B1 against B3, about 0.05 in the room); with the stops off it is lower still
outdoors (more neighbours), not resolved in the room.

**Pictures** (opened against 49f-c's pack `~/.cache/thirdlight-pictures/gate-phase-20261203-050829/` and 49g.2's
retakes; `~/.cache/thirdlight-phase49g/work/49g.3/pictures/` (L1–L5) and `pictures-b/` (L6–L8, E6), all taken and
settled):
- L1 street at noon: Sees the same street, fronts, fences and shade. Wrong: nothing new; the gable's grey patches (its
  texture) as before. Sure: yes.
- L2 room with a window: Sees the dark room, bright windows, patches on the floor tiles near the windows, soft blobs on
  the walls. Wrong: the blotches are **not clearly smaller or fainter**: the floor's patches a little fewer and softer in
  the middle, but a round blob about a metre across on the left wall between the first two windows is plainer than in
  either earlier take, and a faint one above the back wall's middle window. No light through a wall, a corner or the
  floor; the stair corner on the right stays dark. Sure: about the walls' blobs, yes; the floor's change is small.
- L3 cave: the same tube, mouth and valley. Sure: yes.
- L4 street at night: the lamps' pools on the fronts and ground as before, the lawn's faint patches the same. Sure: yes.
- L5 far view: the same town and massif, the pink specks at the frame's edges as before. Sure: yes.
- L6 many lamps, street: the same lit fronts and strip; the middle gable's soft round blobs as before (not fainter).
  Sure: yes.
- L7 many lamps, room: the same warm room, stair and ceiling; the walls perhaps a shade smoother; no corner brighter, the
  stair's corner not lit from outside. Sure: yes, same look.
- L8 many lamps from 45 m: the same lit streets and teal glow. Sure: yes.
- E6 Play with the Profiler: the orbit drawn, the timeline and spans readable, settled this take; Problems reads 6.
Motion unverified (stills).

**Check**: the slow list's light-volume files (`voxel-light-volume-glow`, `-reference`) once in a 10 G scope: GREEN, 23
tests, 57 s. The generators (no change), build (first red: the STATUS row 521 characters, shortened), lint, docs check
by hand; `tools/gate.sh check` GREEN, 532 s (`gate-check-20261204-233642`, load mean 27.3: the host's other work).

### 49g.4

**What was built** (commit `8272d448`, the step scale in the docs' commit after). `voxel-light-volume-start.ts`: the start's
blend (`VOLUME_START_BLEND`, ½), the coarse seed (`volumeStartSeedCell`, `volumeStartSeed` and the update's
`volume_start_seed`, chosen by a seeded bit in the listed brick's level word for a brick its slot does not hold), the
jump's scale (`volumeJumpScale`, `volumeScaleWord` and a pass over the pool's rows, `volumeScaleWgsl`, `VolumeGpu.scale`;
the steps' darkening in `VolumeSunSkyWatch.scale`); `volumeNearestFirst` lists coarse bricks first in each bucket; the
update model's `restart` (`voxel-light-volume-reference.ts`). The stand-in: `sunCoveredStandIn` (`@thirdlight/voxel`
sun-heights), `SunField.covered` with the eye and a reach and its twin `coveredAt`, `volumeStandInShare` and
`VOLUME_STAND_IN_REACH_M` in the read. D835: `volumeWalkChange` (`voxel-light-volume-changes.ts`). Nothing stored.

**Tests** (Node; each red with its part undone). `voxel-light-volume-start.test.ts`: on the bench room's model a noon →
night switch scales the held light at once (noon 74 × the night's settled light, 3.2 × after the scale; with the scale
off it stays at noon's), every surface face still holds light (never the flat term), and the first update moves each
face exactly half as far as a replacing update did (ratio 0.500; with the blend undone, 1); 12 updates on it reads 0.99
of the night refined at 48 (the night from nothing reads 0.72 at 12). A new brick: the read before its first update
gives the coarse level's light (weight > 0.5); a cell beside a wall seeds its face away from the wall from the open
side's coarse cell and its face toward the wall from none; the first write is half way from the seed to its estimate.
The update's WGSL carries the seeded bit, the seed's cell rule and the scale pass its twin's step; the scale's twin keeps
a held word held; only darker; a sky darkening by 3 % steps is scaled once at 0.885. `voxel-light-volume-stand-in.test.ts`
(a real `SunField`, a house in a street): through a jump (near window held), the let-go, the tiles composed with the
house's column not arrived, the floor reads the indoor share (by the near window alone it read the street's); with the
eye in the street nothing is taken from the far window; past the reach neither; once the column arrives the near window
decides (inner wall face covered, outer not). `voxel-light-volume-changes.test.ts`: a block arriving and leaving six
times (the flip) leaves the settled bricks round it settled; with the old rule the first arrival marks a box (red); a
hole dug marks over a thousand.

**Measured** 2026-12-05 00:16–00:33 UTC, staging's town (far cache 1677 = world 1677), WebGPU, 1280 × 720, low's 30 Hz
cap, each run alone in a 10 G scope; load 9–23 (another session's work): not comparable with 49g.3's hours.
`light-shots --quality low --only room-window,night-lamps --arrival-shots --arrival-at 1,2,4,8,16 --edits 0` (the room
first: Play's start in a room; then the noon → night switch at the street). Raw: `~/.cache/thirdlight-phase49g/work/49g.4/`
(`S1` before the step scale: the night's sky came as a followed step and only the sun's ratio was scaled; `S2` the
built head; `S3` the room with `?surfaceRead=level0`; `*.uptime`).

| Picture mean (low) | 1 s | 2 s | 4 s | 8 s | 16 s | settled |
|---|---|---|---|---|---|---|
| night, before (49g.0 B1) | 30.8 | 40.3 | 29.8 | 25.6 | 23.4 (settled) | 23.2 |
| night, after (S2) | **6.4** | 11.0 | 18.6 | 22.8 | 23.1 (1,961 stale) | 23.1 |
| room at Play, after (S2) | 74.1 | 24.4 | 25.3 | 8.0 | 7.3 | 9.1 |
| room at Play, level 0 read alone (S3) | 89.0 | 38.4 | 38.5 | 39.8 | 39.9 | 9.9 |

Settle (stale 0): night 16–32 s [49g.3 16–32 s; 49g.0 8–16 s]; the room from Play's start 49 s (S2), 41 s (S1)
[49g.0 ready trace 42–45 s]. Not resolved against the load.

**Sequences** (opened; motion unverified). Night, before (`49g.0/B1-low-on/night-lamps-arrive-1s.png`, `-2s`): the
houses lit as at noon under a black sky; after (`S2/night-lamps-arrive-1s.png`): the street dark at once, the right
fronts lit by the lamp's own light, the left gable dark; at 4 s (`-4s`) the lamp's bounce on the left gable and the
grass, as settled by 8 s. The bright noon front crossing the picture is gone; what moves now is the lamps' bounce
coming in, nearest first. Room at Play, before (`49g.0/R-room/room-window-1s.png`: a dark room, grey walls with blobs;
49f.6 `M-medium` at 8 s: the back wall lit as outdoors); after (`S2/room-window-arrive-2s.png`, `-4s`, `S1 -4s`, `-8s`):
the near floor and walls dark, the back wall, its floor and the stair as bright as the street until 4–8 s, then dark
(`-8s`); at 1–2 s in S1 a pale washed view before the near chunks were drawn. With level 0 read alone (`S3 -8s`) the
same unlit room is one even, dimmer light (the indoor share): the bright back half is the coarse levels' light, not the
flat term (D1000).

**D835.** Traced 25 minutes: the flip's marks were one cause (fixed, tested). E6 did not settle in its one take after it
(582 stale, 0 waiting, Problems 6): the other candidate, the level-0 window following the orbiting eye (a slab of new
bricks at its edge each 2 m), was not traced (bound); D835 stays open with this.

**Pictures** (opened against 49g.3's retakes and 49f-c's pack; `~/.cache/thirdlight-phase49g/work/49g.4/pictures/` (L1–L5,
all settled) and `pictures-b/` (L6–L8 settled, E6 UNSETTLED)):
- L1 street at noon: Sees the same street, fronts, fences, shade, the far hill's pink patches. Wrong: nothing new. Sure: yes.
- L2 room with a window: Sees the dark room, bright windows, soft patches on the floor and walls. Wrong: as 49g.3's (the
  wall blob between the first windows fainter, the floor a little lighter near the windows: another draw). Sure: yes.
- L3 cave: the same tube, mouth, valley and red roofs. Sure: yes.
- L4 street at night: the lamps' pools on the fronts and the ground as before; the few lit specks on the dark slope top
  left of 49g.3's take are gone. Sure: the rest the same.
- L5 far view: the same town and massif, the specks at the frame's bottom edge as before. Sure: yes.
- L6 many lamps, street: the same lit fronts and strip; the middle gables' soft blobs as before. Sure: yes.
- L7 many lamps, room: the same warm room, stair and ceiling. Sure: yes.
- L8 many lamps from 45 m: the same lit streets, the teal glow at the left. Sure: yes.
- E6 Play with the Profiler: the orbit drawn, the timeline and spans readable, Problems 6; **UNSETTLED** ("the light
  volume settling", 582 stale): D835 above.

**Check**: the slow list's light-volume files (`voxel-light-volume-glow`, `-reference`) once in a 10 G scope: GREEN, 23
tests, 61 s. The generators (no change), build (first reds: a variable named twice, a test's type; check-size: the
volume's class at 81 members, the scale's bookkeeping moved to `VolumeSunSkyWatch`; the docs rows 443 and 404
characters, shortened), lint, docs check by hand; `tools/gate.sh check` GREEN, 438 s (`gate-check-20261205-004346`, load
mean 20.9).

**The second agent (D1000, D835)**, 2026-12-05 00:55–02:20 UTC, staging's town (far cache 1677 = world 1677), WebGPU,
1280 × 720, low's 30 Hz cap, each run alone in a 10 G scope, load 5–15. Raw: `~/.cache/thirdlight-phase49g/work/49g.4-fix/`
(`C1`, `R1`–`R6`, `F1`, `F2` room runs; `T1`–`T5` E6 traces; `pictures`, `pictures-b`; `*.uptime`, `progress.txt`).
Commits `8a5c15a4`, `9e001fa6` (and the docs' commit after).

*D1000, the cause.* `light-shots --only room-window --arrival-shots --arrival-at 1,2,4,8,16 --edits 0` with
`?surfaceRead=coarse` (`C1`, opened): the whole room as bright as the street at 1–8 s (mean 69–79), no edge, dark at
16 s (9.2): the coarse levels hold the street's light in the room for seconds (lit over a world whose walls had not
arrived), and are read wherever level 0 holds none. The first agent's hard edge (`49g.4/S1 -4s`) is the front of lit
level-0 bricks (the floor strip and wall within a brick of the back wall), not a window or chunk boundary.
*The fix built*: the coarse cap (§7). Unit (`voxel-light-volume-stand-in.test.ts`, the read's twin `volumeReadLevels` +
`volumeSurfaceAmbient` on the bench room, level 0 unknown or unlit, every open coarse cell holding the street's light):
the floor, back wall, ceiling and a side wall read at most the stand-in (sum ≤ 0.2 of the street's, colour kept), where
without the cap they read over 0.9 of it (red with the cap undone); outdoors, past the window and with level 0 lit
nothing changes. The generated WGSL carries it as written (a Node build with a sun field, checked by hand).
*Not fixed in the pictures.* The room's Play-start sequence after (`F1`, the S1 command, opened): 1 s, 2 s, 4 s
(`F1/room-window-arrive-1s.png`, `-2s`, `-4s`) the whole room as bright as the street; 8 s (`-8s`) the near floor dark,
the rest still bright; 16 s (`-16s`) dark, as settled. `F2` (`?surfaceRead=coarse --cover-probe`): still street-bright at
2–8 s while the sun field's CPU windows are shown and its `coveredAt` reads every floor point of the house covered
(`--cover-probe`, new: the near and far tops and the stand-in's cover round the eye at each arrival shot). The read's
indoor share took effect in `R6` (level 0 read alone: the room the stand-in's even dim light, 43–47) and not in
`F1`/`F2`: on the GPU the cover (or its windows' textures) reads open sky in those runs; not traced further (time).
Also seen: with level 0 read alone, level-0 bricks themselves street-bright in 2 m brick shapes at 2–4 s in some runs
(`R3`, `R4`, `R5`; `R4` with `?voxelVolume=startSeed:0`, so not the coarse seed; `R5` with `arrivalMarks:1`, the old
rule, the same), dark by 8 s. D1000 stays open with both.

*D835, the cause* (traced with stale-cause counters in the diagnostics and E6's settle logged every 5 s, `T2`–`T5`):
every stale brick added under the Perf camera's orbit is a new brick of a window following the eye (about 190 level-0
and 30 coarse a second; no marks), the update takes about 1,900 a second and needs 8 each: the stale set is never
empty, and level 3's far bricks (about 160) were never reached by nearest first. From about a minute in every stale
brick lay in the windows' edge rows, waiting 3 to 10 s. *Fix*: the order and "settled round a moving eye" (§7). Unit
(`voxel-light-volume-following.test.ts`, red with either part undone): the volume's order and settle driven through an
endless orbit of a 24-brick window (2 m bricks, 6 m/s, 25 bricks a dispatch): nothing stale in under 6 % of the steps
(settled by that alone as often), settled round the moving eye in over 80 %; 10 bricks a dispatch, never; a far brick
taken after 32 dispatches under 20 new near bricks a dispatch (never by nearest first); what keeps it unsettled.
E6 after (`pictures --only E6`): `T5` settled at 65.5 s (stale at 55 s 1,034, all in the edge rows). In the pack's take
(`pictures-b`, right after the lamps' light-shots run) UNSETTLED at 120 s: 3,150 stale, 2,200 in the edge rows, the update
taking 6–9 thousand bricks in 10 s against 17–21 thousand in `T2`–`T5` (load 5.5, lower than theirs): with a third of the
throughput the rows fall inside the edge. The Profiler there reads the GPU's render passes at 96 %. Why the update is
that slow after the lamps run was not traced (bound): D835 stays open with this; 49f's note "once, started right after
a light-shots run on the same staging, did not" is the same case.

*Pictures* (opened; against 49g.4's retakes and 49f-c's pack; `work/49g.4-fix/pictures/` L1–L5 settled, `pictures-b/`
L6–L8 settled, E6 UNSETTLED):
- L1 street at noon: Sees the same street, fences, gables, the far hill's pink patches. Wrong: nothing new. Sure: yes.
- L2 room with a window: Sees the dark room, bright windows, the blue box, faint floor patches. Wrong: the soft lit blob
  high on the right wall by the stair (49g.4's take) is gone: another draw of the same estimator or the settle's order;
  not resolved. Sure: the rest the same.
- L3 cave: the same tube, mouth, valley and red roofs. Sure: yes.
- L4 street at night: the lamps' pools on the fronts and ground; a few lit specks on the dark slope top left again
  (49g.4's take had none, 49g.3's had them). Sure: the rest the same.
- L5 far view: the same town and massif; specks at the frame's bottom edge and right edge as before. Sure: yes.
- L6 many lamps, street: the same lit fronts, strip and gables' soft blobs. Sure: yes.
- L7 many lamps, room: the same warm room, stair and ceiling. Sure: yes.
- L8 many lamps from 45 m: the same lit streets, the teal glow at the left. Sure: yes.
- E6 Play with the Profiler: the orbit drawn, timeline and spans readable, Problems 5 (6 before); **UNSETTLED** (above).

*Slow list*: `voxel-light-volume-glow`, `-reference` once in a 10 G scope: GREEN, 23 tests, 46 s.
*Check* (second agent): the generators (no change), build, lint, docs check by hand; `tools/gate.sh check` GREEN, 442 s
(`gate-check-20261205-020710`, load mean 13.6).

**The third agent (D1000)**, 2026-12-05 02:15–03:15 UTC, staging's town (far cache 1677 = world 1677), WebGPU, 1280 × 720,
low's 30 Hz cap, each run alone in a 10 G scope, load 5–8. Raw: `~/.cache/thirdlight-phase49g/work/49g.4-cover/` (`P1`–`P6`
probe runs, `A1` the room after, `L6A`/`L6B`, `pictures`, `pictures-b`, `pictures-c`, `*.uptime`, `progress.txt`).
Commit `78817757` (and the docs' commit after).

*What the GPU reads* (the read's own answer drawn in place of the light, opened; `light-shots --only room-window
--arrival-shots`): `P1` (`?surfaceRead=cover`) the walls and floor "under a roof" with the coarse cap on at 4 and 8 s
(at 1–2 s this run had not drawn the room yet); `P4`, `P5` (`share`, in bands) every surface under a roof at 3–8 s,
lit level-0 bricks under 0.1 of the outdoor flat term, every unlit one 0.1–0.25 (the stand-in and the capped coarse
levels), nothing above 0.25, no level-0 brick street-bright. So the cover did not read open sky in these runs, and
the bright room is the stand-in's own level: plaster at 0.2 of the light draws at 82–89 of 255 (`P2` at 4–8 s), the
street's shaded walls and grass at 64–82 (49f-c's L01), the settled room at 3–17. `P6` (`?voxelVolume=indoorShare:0.05`)
the same unlit parts at 20–38. The level-0 bricks street-bright in 2 m shapes (`R3`–`R5`) were not seen in six runs;
not traced further.

*The cause of the wait* (`eyeRound` in the volume's diagnostics at each arrival shot, `P6`): the 292 level-0 bricks
within 8 m of the eye kept from 1 s, all 292 stale and 23 published at 1, 2, 4, 8 and 16 s, the picture unchanged from 4
to 16 s, while about 9,000 bricks were stale. The second agent's order (waiting half the history count first, longest
first) takes the whole dispatch once the whole window has waited that long, a second after a start: the room waited
behind the window's bricks in the order they were found. *Fix*: §7 (the order's share). Unit
(`voxel-light-volume-following.test.ts`, "a start"): a 48 × 4 × 48 window stale at once, ten bricks a dispatch: every
brick within 4 of the eye has its first update within 324 × 8 / 5 dispatches, far bricks waiting are taken meanwhile;
with waiting first alone none of them within 2,000 (red). The moving-eye tests are unchanged and green.

*The room at Play's start after* (`A1`, the F1/S1 command, opened; region means of 255: back wall, floor, left wall):
- 1 s (`A1/room-window-arrive-1s.png`): the near half dark (14, 14); the back wall, its floor strip and the stair at the
  stand-in's light (75), with a hard edge where the lit bricks end. Wrong: that back part is as bright as the street's shade.
- 2 s (`-2s`): the same, the lit front a little farther (back wall 86, near floor 15).
- 4 s (`-4s`): the whole room dark (1, 16, 20), a pale strip at the stair's opening. Settled-looking.
- 8 s, 16 s (`-8s`, `-16s`): dark as settled (4, 18, 22); the floor's soft window patches as in the settled picture.
- Before (`49g.4-fix/F1`): street-bright at 1, 2, 4 s (82–93), 8 s the near floor only dark, 16 s dark. The room settled
  at 32.6 s (F1 about 50 s). The night camera after it: 13 → 23 over 1–16 s as before (S2).
D1000 stays open: in the first 2 s the bricks past about 8 m are not lit yet and read the stand-in at 0.2 (§7's owner
question); the open cover the earlier agents suspected was not found.

*L6 and the order* (`L6A`/`L6B`, `light-shots --lamps 128 --only lamps-street`, back to back): with the order before
(`?voxelVolume=overdueShare:1`) the volume lit 47.1 s after the camera (0.157 ms a brick); with the new one 0.8 s after it
(83.5 s from Play, 0.094 ms a brick). One pair: not a claimed difference. The pack's L6 (`pictures-b`) was UNSETTLED (lit
"never" in 136 s; 7.3 bricks a dispatch at 0.233 ms a brick against 12.2 at 0.168 in the second agent's take: the
update's throughput, as D835's last take); retaken alone (`pictures-c`) settled.

*Pictures* (opened; against the second agent's `work/49g.4-fix/pictures*` and 49f-c's pack; `pictures/` L1–L5 settled,
`pictures-b/` L7, L8, E6 settled, `pictures-c/` L6 settled):
- L1 street at noon: Sees the same street, fences, gables, the far hill's pink patches. Wrong: nothing new. Sure: yes.
- L2 room with a window: Sees the dark room, bright windows, the blue box, the floor's faint patches. Wrong: the left wall
  between the first two windows a little lighter than the second agent's take (the same estimator's draw). Sure: the rest the same.
- L3 cave: the same tube, mouth, valley and red roofs. Sure: yes.
- L4 street at night: the lamps' pools on the fronts and the ground; a few lit specks top left as in the second agent's
  take. Sure: yes.
- L5 far view: the same town and massif; specks at the bottom and right edges as before. Sure: yes.
- L6 many lamps, street (retake): the same lit fronts, the glowing strip, the gables' soft blobs. Sure: yes.
- L7 many lamps, room: the same warm room, stair and ceiling. Sure: yes.
- L8 many lamps from 45 m: the same lit streets, the teal glow at the left. Sure: yes.
- E6 Play with the Profiler: the orbit drawn, timeline and spans readable, light settled at 70 s; Problems 10 (5–6 in
  the earlier takes; not read: unverified what they are).

*Slow list* (third agent): `voxel-light-volume-glow`, `-reference` once in a 10 G scope: GREEN, 23 tests, 52 s.
*Check* (third agent): the generators (no change), build, lint, docs check by hand; `tools/gate.sh check` GREEN, 409 s
(`gate-check-20261205-030809`, load mean 13.8).

### 49g.4b

**What was built** (commit `2877b919`, docs `35862eb6`). Voxel `chunk-batch.ts`: the batcher keeps the level-0 chunks
drawn anew and not yet answered by the page (`unseen`, cleared by the page's `drawn` report, by an undraw or a chunk
left with nothing to draw) and answers `pageDrew`; game-host `voxel-play.ts` hands it to the runtime on the world's
connection (`VoxelWorldConnection.pageDrew`, `VoxelWorldHost.drawnByPage`). Runtime `voxel-ready.ts`:
`nearDrawnAround` (every chunk within `SCENE_READY_NEAR_M` of the focus, in the box and the load ring, drawn at level 0
and shown by the page); `voxel-worlds.ts` `readyFor` takes the light from the stats (`EngineStatsHolder.nearLight`:
reports counted, `lighting.nearSettled` of the last) and only from a report made after the near field was found drawn;
`runtime-scenes.ts`: a `waitReady` load of a loaded scene not ready starts `settling`. The page: three-adapter
`volumeNearSettled` (`voxel-light-volume-eye-round.ts`, read by `VoxelLightVolume.progress().nearSettled`),
`VoxelWorldDraws.nearLightSettled` (true unless the volume is the store), game-page's adapter lighting state carries it
(`withNearLight`), `frame-stats.ts` reports it at the frame it changes. `light-shots --ready-trace` records
`nearSettled` and saves stills at 1, 2, 4, 8, 16 s and at the moment ready turns true. Nothing stored or shipped.

**Tests** (each red with its part undone, run by hand). `tools/voxel-bench/world-host.test.ts` (real runtime, region files,
real workers, Rapier, the game host's real presentation; the page's answers given by hand): "waits for the page to
draw the near field …": a `waitReady` load of the start scene shows `settling`; with the near field sent and nothing
answered, not ready (red with the page's answers ignored); every chunk answered but one beside the focus chunk, after
a light report: not ready (red with the reach cut to the focus chunk); all answered, the last light report made before:
not ready, then a report "not settled": not ready for five steps (red with the light not waited for); "settled": ready
and the transition ends, no timeout (red with the loaded-scene hold taken out: no `settling`). "a waitReady transition
whose light round the camera never settles …": ends at the bound, not ready, `scene_ready_timeout` (red with the light
not waited for). `packages/three-adapter/src/voxel-light-volume-near.test.ts`: the measure over a brick map of the
volume's shape (stale near the eye, a block beside it queued, no eye: false; a stale brick one past the reach, coarse
bricks, open air: true), and a real `VoxelWorldDraws` (no volume as the store, or none drawn: settled; the volume as the
store and not made: not). `frame-stats.test.ts`: `nearSettled` reported at the frame it changes, absent read as true.
The D930 tests and the first ready tests (no page: nothing to wait for from the light) stay green.

**Measured** 2026-12-05 03:37–03:42 UTC, staging's town (far cache 1677 = world 1677), WebGPU, 1280 × 720, low's 30 Hz
cap, each run alone in a 10 G scope (load 2–4). `light-shots --quality low --only room-window --ready-trace --edits 0`
(Play's start, the camera sent to the room 0.1 s after the page answers). Raw: `~/.cache/thirdlight-phase49g/work/49g.4b/`
(`T1`, `T2`, `*.log`, `*.uptime`).

| Play's start in the room | ready true | near chunks drawn then | light round the eye settled | near count still | light settled |
|---|---|---|---|---|---|
| before (49g.0, `R-room`) | 2.8 s | 8 | (not read) | 42 s | 42–45 s |
| after, T1 | 8.2 s | 212 | 8.2 s | 41.6 s | 45.1 s |
| after, T2 | 8.9 s | 212 | 8.4 s | 39.6 s | 45.0 s |

The light round the eye was the last wait in both runs (ready followed the next stats report, within 0.5 s); the near
field round the focus was drawn earlier. Ready never turned false again. The volume's whole settle is 36 s later.

**Stills** (opened; motion unverified): `T1/room-window-ready.png` (ready, 8.2 s): the room whole and lit as settled:
dark walls and floor tiles, the five windows bright with the street, the stair at the right, ceiling black; the floor's
soft window patches a little stronger than in the settled `T1/room-window.png` and the left wall's blobs a little
brighter: not street-bright, not half drawn. `T2/room-window-ready.png` (8.9 s): the same. The load before it:
`T1/room-window-load-1s.png` a dim close view of a wall, floor tiles and a planked ceiling (not the room camera's
view: the page had not drawn the camera's move yet); `-2s` and `-4s` the room already drawn and dark much as at ready,
so at this camera ready comes 4–6 s after the room looks right (the light round the eye is held to its settle count).

**Pictures**: not retaken: nothing drawn changed (the change reads the page's state and reports it; the volume's update,
its order and the read are untouched; `progress()` adds a look-up round the eye).

**Check**: the slow-list files that test what changed (`world-host`, `relief-ring`, `voxel-light-volume-glow`,
`-reference`) once in a 10 G scope: GREEN, 44 tests, 43 s. The generators (the script and graph reference, the
typings; the reference paged anew, the voxel scripting page relinked), build (first red: check-size, `VoxelWorldHost` at
81 members: its chunk box moved to a module function; `startGamePage` one line shorter, recorded), lint, docs check by
hand; `tools/gate.sh check` GREEN, 370 s (`gate-check-20261205-034437`, load mean 9.9).

### 49g.5

**What was built** (commits `c5f40692`, docs `131b2eca`). Project-model: `VOXEL_LIGHT_MODES`, a quality level's optional
`voxelLight` (L1), low's `voxelLightVolume.enabled` false (a tier table entry), `levelLighting` laying a level's choice
over its tier's switch; `validateQualityLevels` takes it as an enum (refused otherwise, naming the field); the level
descriptor's select (the editor's Quality panel and the generated reference are built from it); the environment's
canonical form keeps it (`canonicalObject`), the export carries the environment whole. Three-adapter:
`voxel-indoor-light.ts` (the stand-in light, its node, `AmbientHold` moved out of the volume, `VoxelIndoorTerm`), held by
`VoxelWorldDraws` while the volume is not the store and a world is drawn. The volume's update, read and pool are
untouched; off, none of them exists (dropped with the walk feed, as before). `nearSettled` reads true with no volume
(`nearLightSettled`, unchanged; its test in `voxel-light-volume-near.test.ts`), so ready at low waits for the near field
alone. Nothing stored beyond L1.

**Tests** (each red with its part undone). `quality-levels.test.ts`: the tier table (low off, medium and high on, share
0.2 at each), the engine's low level unlit by the volume, `voxelLight` over each tier changing the switch alone (red with
low on, or with `levelLighting` ignoring the field). `voxel-indoor-light.test.ts`: the read's twin with no volume
(`volumeSurfaceAmbient` at weight 0 over `SunField.coveredAt`) on the bench room in a street: floor, walls, ceiling and
sill take 0.2 of the flat term, the street and the outer walls all of it (red at a share of 1); `VoxelIndoorTerm` puts
its light in the scene with the share and holds the ambient and hemisphere lights, and takes both out when off;
`VoxelWorldDraws` on a WebGPU renderer chooses the store from the level each frame (low off, low + `volume` on, medium on,
medium/high + `off` off) and holds the stand-in only with a world drawn and no volume (red with the tier entry or L1
undone). `packages/backend/src/quality-voxel-light.test.ts` (real backend over HTTP): `setEnvironment` stores `volume`
and `off` on two levels, five bad values refused naming `voxelLight`, the same levels again `no_change` (revision kept),
an export's content carries them, `content.json` on disk holds them, a new backend on the data root reads them back, a
level without it has none (red with the validator's rule taken out: `field_unexpected`). `descriptors.test.ts` base level
given `voxelLight`. No test rewritten or archived.

**Measured** 2026-12-05 04:05–04:20 UTC, staging's town (far cache 1677 = world 1677), WebGPU, 1280 × 720, low's 30 Hz
cap, each run alone in a 10 G scope, load 1.7–3 (`work/49g.5/H1-off`, `H2-on`, `H3-off` `.json`/`.log`/`.uptime`):
`headroom --quality low --copies none --scales none`, the volume on at low by `--query '&voxelLight=volume'` (the
before). Same hour, B A B:

| low, town orbit | lighting | near | far | shadows | frame GPU | ballast held (units of 0.125 ms) |
|---|---|---|---|---|---|---|
| volume (A, H2) | 5.8 ms (spread 1.71) | 5.1 | 4.07 | below resolution | 16.66 ms | 44 |
| direct only (B, H1 / H3) | absent / absent | 2.4 / 2.44 | 3.45 / 3.62 | 0.88 / 0.9 | 11.2 / 10.33 ms | 176 / 176 |

49g.0's before: lighting 5.05 ms. The GPU measure ran with the volume off (49f.6's H2 fault did not recur; no bench
change). The room left by the volume is about 22 ms of the 33.3 ms frame on this host's numbers (ballast).

**Pictures** (opened against 49g.4's third agent's retakes `work/49g.4-cover/pictures*` and 49f-c's pack;
`work/49g.5/pictures/` L1–L5 and `pictures-b/` L6–L8, E6, all settled; the picture set runs at low):
- L1 street at noon: Sees the same street, fences, gables and hill. Wrong: the window openings show their rooms grey
  (the stand-in) where they were near black; the far floating block's underside dark (under itself). Sure: the street
  near as before.
- L2 room with a window: Sees the room evenly lit, plaster walls and floor tiles mid grey, the ceiling's planks brown, no
  patches, no blotches. Wrong: far brighter than the volume's settled room (near black): the stand-in's 0.2 draws at
  about the street's shade (D1000's owner question, unchanged); the windows' floor light and the corners no different
  from the middle (expected: no bounce). Sure: yes.
- L3 cave: Sees the tube one flat dim grey-blue, the mouth's last metre bright. Wrong: a hard ring where the cover turns
  (D1001); the fall-off into the tube is gone. Sure: yes.
- L4 street at night: Sees the lamps' pools on the fronts and ground as before. Wrong: nothing; the lit specks top left
  are gone. Sure: yes.
- L5 far view: Sees the same town and massif. Wrong: windows read brown (rooms at the stand-in) instead of black; the
  specks at the frame's edges are gone. Sure: yes.
- L6 many lamps, street: Sees the same lit fronts and glowing strip; the gables' soft blobs gone (smooth). Wrong: the
  strip no longer lights the grass beside it (no glow bounce). Sure: yes.
- L7 many lamps, room: Sees the same warm room. Wrong: the stair's shadow on the wall hard black (the bounce filled it).
  Sure: yes.
- L8 many lamps from 45 m: Sees the lit streets and the teal glow. Wrong: roofs a little darker, the back right house's
  bounce-lit front gone. Sure: yes.
- E6 Play with the Profiler: the orbit drawn, low tier at the 30 Hz cap, timeline readable, Problems 3, settled (no
  volume to settle). Sure: yes.

**The room at Play's start** (`light-shots --quality low --only room-window --arrival-shots --arrival-at 1,2,4,8 --edits
0`, `work/49g.5/A1`, opened): 1 s (`room-window-arrive-1s.png`) the whole room already the even grey of the settled
picture; 2, 4, 8 s the same (picture means 65, 74, 79, 80: the room unchanged, the window views and exposure brightening;
exposure unverified). No settle sequence, no lit-and-dark halves. Motion unverified.

**Check**: slow-list files that test what changed (`voxel-light-volume-glow`, `-reference`, `world-host`,
`relief-ring`) once in a 10 G scope: GREEN, 44 tests, 45 s. The generators (the reference: the field, its type and
`VOXEL_LIGHT_MODES`), build (first red: check-boundaries, the backend test's value import of project-model, made a type
import), lint, docs check by hand. `tools/gate.sh check` RED, 373 s (`gate-check-20261205-042729`, load mean 9.8): `tools/three-hooks.test.mjs`, the
new node's builder members not in `docs/three-upgrade-checklist.md` §1 (added). `check --failed` RED, 29 s: the checklist
counted as prose by `gate-failed.mjs`, so the fix read as "unchanged, order-dependent"; the tool now counts the checklist
as code (a unit test reads it). `check --failed` GREEN, 29 s (`gate-check-20261205-043453`).

### Close fixes

From the independent review (§7, `89cbeecb`); decisions in §7 ("Close fixes"). Code commit `7349d5cf`, the pictures and
docs' commit after.

**1. The volume's pictures (MUST).** New ids L42–L46 (runs `dayVolume`, `lampsVolume` in `picture-list.ts`: the day and
lamps runs' bench data with `--query '&voxelLight=volume'`) and E27 (`play-profiler-volume`: E6's set-up, the editor
opened with `&voxelLight=volume`); `pictureListProblems` takes a camera once a run (`picture-list.test.ts`: the runs'
cameras, a camera twice in one run refused). Taken 2026-12-05 04:50–05:00 UTC on staging's town (far cache 1677 = world
1677), low, WebGPU, 1280 × 720, 30 Hz, each run alone in a 10 G scope, load 1.6–2.8, from `7349d5cf`'s build:
`run.mjs pictures --only L42,L43,L44,L45` (262 s), `--only L46` (87 s), `--only E27` (63 s); packs
`~/.cache/thirdlight-phase49g/work/close/pictures/`, `pictures-b/`, `pictures-c/` (JSON and logs in `*.raw/`). All six
taken and settled; the page's store `volume` at every camera. Light volume lit (`storeLitS`) street 0.8 s, room 16.2 s,
cave 0.8 s, night 0.8 s, lamps room 0.8 s after the camera; `cells` street 0.138, room 0.299, cave 0.121, night 0.135.
E27's Play settled round the moving eye at about 50 s (stale 1,358, all in the edge rows; 1,820 at 45 s): D835's race
did not show in this take (one take: not claimed fixed). Read against 49f-c's pack
(`~/.cache/thirdlight-pictures/gate-phase-20261203-050829/`), opened side by side:
- L42 street at noon (`pictures/L42-street-noon.png` against `L01`): Sees the same street, fences, gables, the
  floating block, the hill's pink patches, the window openings dark. Wrong: nothing new; the white speck at the street's
  far end in L01 is gone. Sure: yes.
- L43 room with a window (`L43-room-window.png` against `L02`): Sees the dark room, the five windows bright, the blue
  box, the stair dark at the right. Wrong: the floor's patches by the windows are still there, a little softer; the
  round blobs on the left wall between the first two windows and on the back wall are fainter than L02's (the filter);
  a faint green tint on the back wall over the middle windows. No light through a wall, the corners dark. Sure: the
  walls' change yes; the floor's change is small.
- L44 cave (`L44-cave.png` against `L03`): Sees the same tube, its fall-off into the dark from the mouth, the valley
  and the red roofs. Wrong: nothing new; no ring (D1001 is low's without the volume). Sure: yes.
- L45 street at night (`L45-night-lamps.png` against `L04`): Sees the lamps' pools on the fronts and the ground, the
  left gable lit warm, no noon light left on the houses. Wrong: the lit specks on the dark slope top left are white
  and about eight (L04: three or four, pinkish), as in 49g.1–49g.4's takes. Sure: the rest the same.
- L46 many lamps, room (`pictures-b/L46-lamps-room.png` against `L07`): Sees the same warm room, the stair, the plank
  ceiling, the stair's shadow on the wall filled (soft, not low's hard black). Wrong: the back wall and the left wall's
  upper part a little warmer and patchier near the stair. Sure: yes, a small change.
- E27 Play with the Profiler (`pictures-c/E27-play-profiler-volume.png` against `E06`): Sees the town from the
  orbiting Perf camera, low tier at the 30 Hz cap, the timeline with frames and page bars, the frame's rows with
  `voxel light volume` 0.30 ms. Wrong: nothing; Problems 1 (6 in E06). Sure: yes.
Motion unverified (stills).

**2. Ready once (D1002).** `RuntimeScenes.ready` keeps `readyOnce` on the scene's batch (a load or reload makes a new
one); `VoxelWorlds.readyFor(ids, light, once)` / `waitsFor` and `worldWaitAround(…, near)` (`voxel-ready.ts`) leave
out the near field and the light once it is set. Unit (`world-host.test.ts`, "stays ready once it came after the load
…", real runtime and streamer, the page's answers by hand): ready, then light reports "not settled" for ten steps:
ready stays true (with the latch undone: false at the first, red); a `ctx.scenes.reload`: false for six steps while the
light stays unsettled, then true once it settles.

**3. The pacing (D1003).** `volumeBricksFor` (§7). Unit (`voxel-light-volume-pacing.test.ts`): at the low and 60 Hz
shares and 0.02–0.1 ms a brick, floors from 0 to 2.5 × the share in 0.01 ms steps move the bricks by one at most,
never under half the share's bricks, the share's own past it (red without: 2 → 70 at the share); the 2.8 ms floor
case now asserts the floor's own time of work (about 56 bricks, a frame under share + floor) and never sinking after a
dear spell; "holds the share" moved to a 1.5 ms floor (the floors fitted after 49g.1: 0–2 ms). The fixed cases: 1.5 ms
→ 40, 2.5 ms at 0.0625 → 40, 3.2 ms over a 3 ms share → 60.

**4. A slotless near brick; the timeout's message.** `volumeNearSettled` skips a brick with no slot. Unit
(`voxel-light-volume-near.test.ts`): a stale brick 2 bricks from the eye with no slot: settled; given a slot and still
stale: not (red without). The `scene_ready_timeout` message names the waits (`waitsFor`): unit `world-host.test.ts`,
"never opened" names "waiting for the world opening", the light that never settles names "waiting for the light round
the camera" and not the near chunks.

**5. Docs.** The render spec's L1 row (low draws direct only by its tier; a level's `voxelLight` lays over that switch
alone); `ctx.scenes.ready`'s and `waitReady`'s doc comments, `nearSettled`'s (the generated reference and typings
follow), the manual's game flow and debugging pages; docs/pictures.md (L42–L46, E27, the count 73); the roadmap's
"From 49g" line (the sky jump's scale of lamps' bounce, stale sun records on slot reuse, settled-while-moving at the
edge rows, bench-sized constants, D1000 and D1001).

**Check**: the slow-list files that test what changed (`world-host`, `relief-ring`, `voxel-light-volume-glow`,
`-reference`) with `collision-ready` once in a 10 G scope: GREEN, 52 tests, 48 s. The generators (the reference, the
typings: `ready`'s and `nearSettled`'s text), build (first red: a type, the start batches' new field), lint, docs check
by hand (first red: the STATUS row 479 characters, shortened); `tools/gate.sh check` GREEN, 393 s
(`gate-check-20261205-050245`, load mean 11.3).

**6. D1004 (E5's status line still "streaming…").** Not shown to be a 49g regression: a bench timing the page's own
rule exposed. The page writes "streaming…" before its loop and rewrote the line only on the 15th frame; the loop starts
at ready, and E5 is shot after the 90 m look's settle and 1 s. Traced on today's code (staging's far cache current, r1737,
five retakes of E5): the stats show every time, but the page had drawn only 2 frames at ready and 33–35 when shot; the
second after the look held 183, 67 and 233 ms frames (the far look swapping in), about 32 frames in all. A phase run on a
loaded host that halves that leaves fewer than 15 frames and the old line. Ruled out: a throw in the loop or the stats
read (no page error, now listed in E5's facts with the frames drawn and the status's first row; the 90 m view is drawn,
which only the loop does), the page's code (unchanged in 49g), the volume (off at low, the line reads no light state).
Fix: the line is rewritten on the first frame drawn, then every 15. No unit test: the frame loop runs only in a
browser with WebGPU (the boot check, which has no timing bounds); a helper for `frames % 15 === 1` would only confirm
itself. E5 retaken (`~/.cache/thirdlight-phase49g/work/D1004/pictures/`), opened: the stats line shows (16.7 ms p50,
5904 chunks, 781644 tris, far 1034 nodes). The check GREEN, 362 s (`gate-check-20261205-063044`).

### 49g.6 (close)

- Phase run at 146476af (`gate-phase-20261205-050956`): GREEN, 3,325 s, memory peak 11.7 GB; units 1,049 files, boot 5;
  perf at low 30 fps, GPU frame 11.06 ms (49f-c 18.96), near 2.24, far 3.46, lighting none; pictures 73 of 73 settled.
- Read (fresh agent; pack `read.md`): 43 as before, 28 expected (lighting), 2 wrong: E5 (status line, D1004: fixed
  de31d9c2, retaken into the pack), L45 (night specks with the volume on, D1005 open). Not explained: L19's new
  foreground sun shadow, L32's grey under-water look (both at low, the volume off).
- §3–§6 diffed against the approval commit 8f7dce97 at the close: unchanged.
- Test time about 135 min: 11 checks (about 75 min), the slow list 355 s, the phase run 3,325 s.
