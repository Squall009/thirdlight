# Plan — phase 51b: fog lit by lamps, and a structure's own fog

**Status: APPROVED 2026-12-08** by the owner's delegate, the independent reviewer (the owner's rule of 2026-12-07:
internal engine and format questions are the reviewer's; its changes are in §3–§6 as it wrote them, §7). Branch `phase-51b`
from main 1f7f5617 (51 merged and deployed), the owner's answers recorded at 05455699. Merged into main and deployed at
the close. Roadmap "noted for after", its first fog line: "Fog lit by every light type, and a structure's fog its own".

## 1. Where this comes from

Acceptance 51 (`docs/briefs/acceptance-51.md`), answered by the owner on 2026-12-08 (owner register, last row; plan 51
§7, last entry):

- **q1 changed: fog is lit by default by every light type**: lamps, point, spot and area lights, not only the sun and
  the sky. That means the slab march, the far fog and fog volumes; the low tier included unless the measured cost says
  otherwise. Shadowed lights do not light fog through walls.
- **q2 changed: a structure grid's fog is its own**, the way props placed into a structure grid are: world fog does not
  draw inside a structure, and a structure shows fog only where fog is placed in its own grid, so one area can have
  separate indoor and outdoor looks. This replaces D1200 (structure grids' gas not drawn since 51.4: the density window
  reads only the world grid, and a grid turns by any yaw).
- q3–q5 defaults stand (the wake off at low; D1202 accepted for now; 51's close as recorded).

A read-only survey of main 1f7f5617 for this plan (the lead's, 2026-12-08; file:line below are at that commit: read
the code, lines move): `~/.cache/thirdlight-phase51b/work/plan/survey.md`.

## 2. What exists

### 2a. Lights (item 1)

- **The clustered light grid** (three-adapter `cluster-build.ts`, `cluster-pack.ts`, `cluster-gpu.ts`,
  `cluster-lights.ts`, `cluster-frame.ts`): 16 tiles across, rows by the aspect, 24 exponential depth slices from the
  nearest packed light's reach to the farthest's (`cluster-build.ts:51-55`); point, spot, rect and line lights and
  effects' lights (`CLUSTER_POINT/SPOT/RECT`, `:57-60`). Built on the CPU every frame per camera, at every tier
  (`cluster-frame.ts:270-324`); lights off, out of view or in rooms no portal shows are not packed. On the GPU: one
  read-only storage buffer (records in **view space**, shadow records, cell headers, index lists), uniforms, the
  **shadow atlas** depth texture and the light tables (LTC or the cookie atlas) (`cluster-gpu.ts:111-203`). No count
  cap: the index's memory (`CLUSTER_INDEX_MIB` 16). A lit material reads it through `ClusterLightsNode.setup`
  (`cluster-lights.ts:280-377`): cell, list, a loop; three's attenuation and the spot's cone, the cookie, `spotShadow`
  or `cubeShadow` (4-tap PCF in the atlas, `:146-211`), area lights by `shadeAreaLight`.
- **Reachable from fog**: `postSceneLights` hands the post stack the scene's lights (`environment-nodes.ts:798-801`),
  and the `ClusteredLights` light is among them (`probe-lighting.ts:433-434`); the far fog builds from a scene build's
  lights. Binding cost from a fog program: +1 storage buffer; +1 texture (the atlas) while a listed lamp casts; +1 (the
  tables) while area lights or cookies are present. The march is at 0 / 5 textures (medium, high) and 0 / 3 (low), 0 / 6
  and 0 / 4 with the presence field; the far fog 0 / 4 and 0 / 2; the limit 16 (`voxel-texture-units.test.ts:291-309`).
- **Fog's light today** (`fog-light.ts`): `FogLightSources` knows the key light, ambient and hemisphere lights, the sun
  field, the volume and its stand-in (`:83-112`); point, spot and area lights and `ClusteredLights` fall through (plan
  51 §7, 51.2 default 4: "Lamps … are not read"). `fogLightTerms` gives `sun`, `toSun`, `ambientAt`, `shadeAt` and
  `light(shade, ambient)` = (sun × shade + ambient) / π (`:50-52`, `:159-206`); `fogLightKey` keys the programs on the
  field, the volume and the stand-in (`:115-117`).
- **The march** (`fog-march.ts`): at medium and high the sun's shade at every step × exp(−τ) of the sun samples
  (`:659-666`), at low once a ray at the fog's weighed middle (`:683`); the ambient once a ray (`:684`); `fogResolve`
  lights one weighed colour by one scalar shade (`:130-134`). **The far fog** (`voxel-far-gas.ts:459-480`) lights once
  a pixel an optical metre into its box; **fog volumes** (`environment-nodes.ts:808-889`) once a pixel at the optical
  middle of their ray's fog.
- **No lamp visibility in open air exists but the atlas**: the light volume holds lamps' bounce only (its open-air read
  already lights fog with it at medium and high); the GPU occupancy walk is packed only while the volume reads it (not
  at low). An unshadowed lamp lights surfaces through walls today; a shadowed one does not.

### 2b. Structure grids (item 2)

- **Props in a grid** (47p.4; workspace `voxel-props.ts:122-131` `latticeAt`): an object whose stamp box's middle, moved
  into a grid's frame (`GridFrame.toGrid`, voxel `grid-place.ts`), lies in that grid's **box** (its generator's cells,
  `gen.box(canonical(def))`, `prop-commands.ts:125`; the lowest grid id where boxes overlap) is stamped into that grid's
  overlay relative to the structure object (`:155-157`), else into the world's. The page never receives a box:
  `GridPlaceWire` is world, grid, position, yaw (`grid-place.ts:167-172`).
- **Gas in a grid**: grid chunks derive gas parts as the world's do, and each grid's chunk view keeps them in its own
  `VoxelGasDraws` (`voxel-chunk-view.ts:422, 689`); only the world grid's view fills a density window and is watched by
  the march (`voxel-world-draws.ts:578-584, 1008-1016`: "A structure grid's gas is not in a window"). The march draws
  one window a page (`fog-march.ts:379-441`). Writing gas into a grid exists: every `editVoxels` kind takes `grid`
  (`edit-command.ts:124-125`, `voxel-worlds.ts:1041`), and the voxel brush tool carries it (editor `voxel-brush.ts`).
  **Fog bodies write the world grid alone** (`workspace/src/voxel-fog.ts:22-24`, voxel `fog/body.ts:9-10`): a body
  over a town fills its houses' interior air in the world grid today.
- **A grid's cells in world space** are resampled today for the far cache only (voxel `grid-resample.ts`:
  `gridWorldCellBox`, `resampleGridInto`; workspace `voxel-far-cache.ts:584`), on the backend. The window's fill
  (voxel `gas-window.ts` `fillGasWindowBox`) reads world chunks' gas parts a box of texels at a time.
- **The far fog's channel** reads the world grid's own cells (`workspace/src/voxel-far-gas-build.ts:14-15`).

## 3. Format entries (decided by the reviewer, §7)

| # | Entry | What changes |
|---|---|---|
| S1 | A grid's box with its place | The world's route (`grids[].place`), the export catalog's world row (`grids[]`) and the page's `GridPlaceWire` carry the structure's box (its generator's cells, inclusive, in the grid's own cells), as the backend's props rule reads it. Required wherever a place is carried; no path for a place without one (an export made before 51b is exported again). A regenerate that changes the box sends the place again. The page knows every grid's box from the route before any of its chunks arrive, so world fog never shows indoors while a grid streams in. |
| S2 | Which lattice a fog body writes | No stored field: by the props' rule, a fog body whose box's middle lies in a structure's box writes that grid's cells (its box taken relative to the structure object, axis-aligned in the grid's frame, clipped to the grid's box), else the world's. Written in the command's step after the structure; never captured as the structure's hand edits (overrides). |
| S3 | A fog row field | `FOG_BY_TIER` gains `lampStride`: lamps read every n-th march step (1: each step; 2 or 4: the read steps' weighed mean stands for the ray, the per-frame jitter moving which steps; 0: none), set from 51b.1's numbers. Code constant, add-only. |

No voxel record, region file, far cache format or edit command changes. The far fog's channel is not changed (§6 q3).

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.

| Item | Builds | Proven by |
|---|---|---|
| 51b.0 | **Opening.** three.js check (assess only); `df`; the march bench at low without lamps (the baseline); staging's town: how many structure grids stand within the density window's reach of an eye in the streets, their boxes' sizes, how many hold gas, and whether any generator's box holds open-air cells beyond eaves (a yard, an L's notch). | the numbers in §9 |
| 51b.1 | **Lamps in the march.** `ClusterGpu` keeps the view matrix its lists were packed with, beside its projection (`ClusterNodes` gains it): a reader not drawn by that camera places a world point through the pack's own matrices, never the drawing camera's. fog-light's one term gains `lampsAt(p)`: the cell, the list, a loop; point and spot by three's falloff and cone; rect and line as their centre (colour × area × the cosine to its facing, both sides where two-sided, over d², capped at the surface's value at a half-size's distance; no LTC); a shadowed lamp by one atlas tap (bias only, no normal offset); no cookies; no room word; a lamp without the default layer gives none. Summed as a colour weighed by the step weights and added inside `fogLight` beside the sun and ambient (the same 1/π; the gas's `lit` applies as it does to the sun). Fog programs key on the clusters' `shadows` and `areas` only and never bind the light tables. Then the bench at low with 4 and 16 point lamps (half shadowed) at strides 1, 2 and 4: S3's low value. | unit against a CPU reference (falloff, cone, the rect's centre rule, a shadowed lamp behind a wall gives none, `lit` 0 none; a second camera's pack does not move the first's fog); texture counts recorded; numbers in §9; pictures: a lamp in mist at night (two angles), an unshadowed lamp inside a house with mist outside, L23 and L24 at night |
| 51b.2 | **Lamps in the far fog and fog volumes.** The same term: the far fog's once-a-pixel read and the fog volumes' once-a-pixel read take the lamps at their point (a far point past the clusters' last slice takes none). Manual (`fog.md`, `limits.md`: "Lamps do not light fog yet" goes). | unit: the far fog's and a volume's program built with the clusters (counts recorded), their CPU twins lit by a lamp at the point and unlit past its reach; pictures: the bench fog volume at night with a lamp |
| 51b.3 | **A structure's own fog drawn** (S1; D1200). The box reaches the page with the grid's place; the density window's fill gives each texel whose middle lies in a grid's box (the lowest grid id where boxes overlap) **that grid's gas** at that point, resampled in the grid's frame (`grid-resample.ts`' frame and box arithmetic: each of the texel's k³ world-cell middles moved into the grid's frame takes the grid cell it falls in, air outside the box; the texel's density their mean, its slot the densest's), and the world's gas everywhere else; a grid's gas arriving, changing or leaving, or its place changing, refills its box's texels. One window, one march: no texture, no march change. | unit through real workers: a turned grid's box texels equal a CPU resample of its cells, world gas inside the box gives zero, outside it unchanged; a grid's gas edit refills only its box's texels (counts); pictures: a structure with indoor fog beside different outdoor fog (new id, two angles), the same at low (1 m texels: the bleed across a wall), L23, E8 |
| 51b.4 | **Fog bodies in a structure** (S2). By the props' rule; a body has no turn of its own, so in a grid its box is its middle and size on the grid's axes; it follows its house exactly as a prop does; written again after a regenerate in the same undo step, moved to the world when dragged out. | commands over HTTP: a body inside a house writes the grid's cells, none of the world's; turned with the house its cells follow; dragged out it moves to the world; one undo step each; a structure's reshape keeps the body's gas and captures none of it as an override |
| 51b.5 | **Editor.** The structure mode's brush paints, erases and smooths fog on its armed grid and its Fill floods it (whichever is missing); a body's gizmo draws its box on the grid's axes; the Inspector names the lattice; a world fog stroke whose cells lie in a structure's box says so (it will not show). | the stroke on the armed grid names it; the gizmo's box equals the written cells' box; opened in a picture |
| 51b close | Review by a fresh agent, fixes, one check, the phase run, the read against 51's pack, the acceptance page; merged and deployed. | as every close |

## 5. How this phase is run

As 51 (`docs/briefs/voxel-agent-brief.md`, a "51b" section). Foundations named first (design page §6 and the lighting
it reads): item 1 sits on **the clustered light grid and its shadow atlas** (the lighting's own; fog reads the records
and the atlas lit surfaces read, through fog-light.ts's one term over `ScalarOps`, never a second light list) and the
fog term of 51.2; item 2 on **the camera window** (row 4: fog's one density window and its fill), **regenerated
structures** (row 5: the generator's box, the props' lattice rule, the fog body writer) and the **grid frame and its
resample** (voxel `grid-place.ts`, `grid-resample.ts`). Nothing builds its own window, light list, resample or budget.
Pictures: new ids for a lamp in mist at night and for a structure with indoor fog beside different outdoor fog; every
look feature from two angles. Motion (lamps moving in fog, a body turning with its house) is the owner's to judge.

**Estimate** (agent time, unmeasured): 18–28 h. 51b.0 1–2, 51b.1 5–7, 51b.2 2–3, 51b.3 4–6, 51b.4 3–4, 51b.5 2–3, close 3–5.

## 6. Defaults (confirmed by the reviewer, §7; the owner's answers above are fixed)

1. **Unshadowed lamps light fog through walls**, as they light surfaces (the owner's words name shadowed lights only).
   A lamp's room word is not read for fog (a fog point has no room); a lamp whose layers leave out the default layer
   does not light fog.
2. **Low reads lamps every step** if 51b.1's bench puts 16 lamps at stride 1 under about 1 ms over the whole view;
   else the smallest of stride 2 or 4 that does; none only if stride 4 is over (reported, owner to confirm). Medium and
   high: stride 1, frame times "unverified on target hardware".
3. **The far fog's channel is not changed**: world fog inside a far house's box stays in the channel (its walls hide
   it), and a grid's fog is not in it (indoor fog is not seen past the window). Noted for after.
4. **A grid's fog is not interactive** (the presence field parts the window's gas, which now holds the grid's: the wake
   carves it as any gas whose material is interactive; nothing added for grids).
5. **The box is the props' box** (the generator's cells): world fog under a gable's eaves inside the box is kept out
   with the rest, as a prop there would join the grid.

## 7. Decision log

- 2026-12-08: plan proposed from the owner's acceptance-51 answers and the survey; for the reviewer.
- 2026-12-08 (the reviewer's call; a fresh Fable agent, the owner's delegate): **CHANGED**, followed as written. S1:
  the box is required wherever a place is carried (no path without one; an export before 51b is exported again), a
  regenerate that changes it sends the place again, and the page knows every box before a grid's chunks arrive. S3:
  `lampStride` (every n-th step, 0 none) in place of a read a step / at the middle. 51b.0: the bench baseline without
  lamps (the lamp bench moves into 51b.1, which builds the term) and whether boxes hold open air past eaves. 51b.1:
  `ClusterGpu` keeps the view matrix its lists were packed with (the post quad's camera is not the scene's); rect and
  line lights as their centre (no LTC), no cookies, no room word, one atlas tap; fog programs keyed on `shadows` and
  `areas` only, never binding the light tables. 51b.3: the resample rule written out (a texel's k³ cell middles in the
  grid's frame; density their mean, slot the densest's) and a picture at low. 51b.4 split: fog bodies (51b.4), the
  editor (51b.5). Default 2 by stride. Stands: both foundations, one window, S2 in scope, defaults 1, 3, 4, 5. No
  change the owner would notice beyond his two answers (no stop). For the acceptance page: unshadowed lamps light fog
  through walls, cookies do not pattern fog, area lights as a soft one-sided source, world fog cut to a structure's
  whole box, a ~1 m blend at a wall at low, indoor fog not seen past the window. Verdict kept in
  `~/.cache/thirdlight-phase51b/work/plan/review-verdict.md`. Approval commit on `phase-51b`; §1–§6 are the contract
  from it. D-block D1250–D1299.
- 2026-12-08 — 51b.0, defaults chosen, owner to confirm (item agent): (1) staging's scene holds no structure grid (its
  town's houses are world-grid cells, its manifest lists no grids), so 51b.3–51b.5's tests and the L68 picture place a
  generator structure by commands (the map-house pattern of `world-map-screen.ts`) and undo it, cells proven unchanged;
  the town's houses are not converted to structures (bench data). (2) The lamp bench's baseline is the stand-alone
  `run.mjs fog-march` at low's row (64 × 64 × 32 window, 32 steps, half a side, 7 repeats), the same flags in 51b.1 with
  lamps added. (3) Default 5 stands with what the numbers show: a rectangular house's box is its eaves' ring (every box
  column under its roof), an L or a wing leaves 29–38 % of its box's columns open air past the eaves, where world fog
  will not draw (a line for the acceptance page).

- 2026-12-08 — 51b.1, defaults chosen, owner to confirm (item agent): (1) fog is in light layer 1 (`FOG_LIGHT_LAYERS`):
  a lamp whose mask leaves out layer 1 lights no fog. (2) An area light's "half-size" is its half diagonal (d² not
  below |u|² + |v|²). (3) The steps a stride reads are the same for every pixel of a frame, moved by the frame
  counter (where the stack resolves frames over time; a still Scene view reads the first of each stride): a per-pixel
  phase made stride 4 cost what stride 1 did on the Iris Xe (thread groups diverge). (4) Low's `lampStride` is **4**
  by §6 default 2's rule: 16 lamps at stride 1 cost 3.6 ms over the whole view, stride 2 1.9, stride 4 1.1 (0.8 over
  the march without lamps): stride 4 is the smallest near 1 ms (the bench lists every lamp at every step, an upper
  bound). Medium and high 1 (unverified on target hardware).

- 2026-12-08 — 51b.2, defaults chosen, owner to confirm (item agent): (1) the far fog and the fog volumes read the lamps
  once a pixel at every tier, low included (no stride: one read a pixel, at the point they read the sun at). (2) A lamp
  inside a fog volume shows the box (its far face a brighter panel, its edges creases: the read at the ray's fog
  middle); left as the contract's rule, D1250, noted for after. (3) The bench: `volume-night` gains a lamp in the bench
  fog volume (`BENCH_VOLUME_LAMP`, a shadowed street lamp's light 3 m up in its west half) and a second angle
  `volume-night-b`; the street lamp beside the volume (4 m past its east end) lit its fog middle too little to see.
  (4) The optional far bank by night near a lamp was not taken.

- 2026-12-08 — 51b.2 fix, default chosen by the lead, owner to confirm: the fog volumes and the far fog gather the
  lamps at several points along the ray (D1250). Item agent's defaults within it: (1) points a ray: the tier's
  `fog.volumeLampPoints`, **4 at low, 8 at medium and high** for a fog volume (a tier field: no measurement was taken
  that would show 8 cheap at low; the march at low reads 8 lamp steps at half scale, a volume's 8 at full scale would be
  four times that); the far fog at its own 8 density steps at every tier (most far pixels lie past the clusters' last
  slice and find no cell). (2) Each point weighed by its share of what the eye sees (`fogStepShare`: the fog it holds,
  less what the fog before it hides), not by the fog it holds alone as the brief said: with the fog alone the far half
  of a 1.9-optical-depth box weighs as much as the near half the eye mostly sees (the far fog's gather needs the share
  anyway: a 60 m bank would dilute a lamp at its face). The faint square `volume-night-b` keeps at the far face is the
  box's own fog depth, not the lamp's weighing (51's daylight take shows it too). (3) The volumes' points moved per pixel and frame by the march's jitter (`fogPixelJitter`, now shared): at
  fixed points, where a ray's span turns a corner (leaving by another face) every point turns with it, and near the
  lamp that drew the far face's top and side as faint creases (run A). (4) The far fog showed the fault by the same
  arithmetic (its point an optical metre in slides from 20 m deep to the rim near a thin bank's top edge, neighbouring
  rays a third of a pixel apart 1.107 against 1.026 gathered), so it takes the same gather.

- 2026-12-08 — 51b.3, defaults chosen, owner to confirm (item agent): (1) A bench's `?voxelGrids=` override moves the
  place only; the box is the route's (or the catalog's) for that grid id, and a grid the route gives no box is left out
  with a warning (game-host `voxel-play.ts`). (2) "Before any chunk": a grid's batcher queues a batch of no chunks
  carrying its place and box when it is made (a microtask: sent at once it broke callers whose send names the
  batcher) and again from `setPlace` when the box or place changes; the page takes the box from every batch. (3) The
  box is required where a place is carried (the route's `grids[].place`, the catalog's `grids[]` row, the page's wire,
  the editor worker's grids message, the runtime's connections); the far cache, plants, water and queries keep
  `structurePlacements` (no box); a structure whose definition the generator refuses gets no place in the route. (4)
  The editor's `RangeWorld` throws on a route place without a box. (5) The window's grid frame is the grid root's place
  plus the world view's floating origin. (6) A world chunk's read runs the grid overlay again over the box texels inside
  it (same values); a grid's change reads its texel box alone (old and new). (7) `movedStructureBoxes` reads
  `structureGridBox` too (one rule). (8) Bench: L68 and its takes stand a generated one-storey house (window and door)
  on the empty lot west of the room camera's house, its room filled with an orange smoke (`bench-smoke`, voxel id 4014)
  by one gas stroke in its grid, the bench mist round it as a fog body, and a shadowed street lamp in the room (lit at
  night only, as the street lamps are); the cameras look from 17 m east-south-east (a town house stands 7 m south) and
  from 4 m off the door, with night takes beside them. (9) The 0.5 m comparison was not taken: no page flag gives the
  fog's 0.5 m texels without the medium way (the page has `?fogInteractive` alone).

- 2026-12-08 — 51b.4, defaults chosen, owner to confirm (item agent): (1) **A fog body stays a root object** (the
  scene rule `fog_body_parented`, project-model `scene-v3.ts`), so it is placed as a prop that is *not* the house's
  child: its world place is kept, and a structure moved or turned places it again where it now stands in the grid
  (its gas written again in the same undo step), or into the world's lattice once its middle leaves the box. A body
  that follows its house unwritten, as a child table does, needs a body allowed as a structure's child: a validated
  change beyond S2, so not built (STOP, reported; roadmap "noted for after"). (2) In a grid the body's box is clipped
  to the grid's box cell by cell; its fade is still measured to its own box (not to the clip's faces). (3) After a
  structure's stroke its grid's bodies are written again over the chunks that stroke wrote (the regenerate writes
  the generator's voxels over their gas), in the fog stroke of the same step. (4) A hand edit's capture reads a
  body's gas as air (a cell of a grid body's gas inside its box, the writer's own ownership rule: `fogOwnsCell`): a
  wall opened inside a body's box is kept as an air override and the gas fills it; fog of a body's gas painted by
  hand inside its box is the body's (as in the world). (5) The body's place in a grid's frame is rounded to a
  micrometre (a turn's rounding makes no new key). (6) The lattice rule reads the grids' boxes by
  `placedStructureGrids` (the one box rule) on every stroke only while the world holds a fog body.

- 2026-12-08 (the reviewer's call, the owner's delegate; asked by the lead after 51b.4 stopped on `fog_body_parented`):
  **51b.4 CHANGED, 51b.4b added** (before 51b.5, whose gizmo and Inspector need the rule). Root bodies stay as built
  (a root prop's behaviour). Added: (1) **Schema**: `fog_body_parented` is refused unless the parent holds a
  `voxelStructure` component of the same scene: a relaxation only, no stored field, every scene valid before stays
  valid; its message and `expected` become "parentId absent, or a structure"; `water_body_parented` unchanged.
  (2) **Meaning**: a child body's transform position is its box's bottom centre in the structure object's frame; its
  world place is the structure's position plus that position turned by the structure's yaw (one composition; the
  body's own rotation and scale unread). (3) **Writer**: `sceneFogBodies` alone composes and returns `at` in world
  metres; `placeFogBody`, `latticeAt` and the clip unchanged. A child's middle inside the box gives the same grid-frame
  key after the house moves, so nothing is written (no voxel stroke in the step); a child whose middle is outside the
  box writes the world's lattice and is written again when the house moves; reparenting in or out is an ordinary
  placement change, one step. (4) **Tests** (commands over HTTP): a child body accepted, refused under a
  non-structure parent; house moved and turned 47°: grid files byte-identical, no voxel stroke, world untouched; child
  dragged out of the box: grid cleared, world written, one undo; unparented in place: no cell changes; a reshape keeps
  its gas, no overrides; the structure duplicated with its child: the copy's body owns the copy's gas, a regenerate
  keeps it. (5) **D1253 fixed here**: in the copy's step the fog writer takes the source grid's bodies as `before` in
  the copy's lattice and the copy's own bodies as `after` (`rewriteFog`, no new path): a root body's gas cleared from
  the copy at paste, a child's kept; test: paste a house holding one root and one child body; if the paste and the
  children's duplicate are not one command, stop and report, no second path. (6) **Elsewhere**: design page §2 and §6
  row 5, the manual's fog page and the component reference in the same commit; 51b.5's gizmo draws from the composed
  place, its Inspector names the lattice and whether the body is the house's child ("stays behind when the house
  moves" when it is not); no auto-parenting. Check first: `validateStructureTransform`'s message says "a root object,
  or in a folder" but refuses any parent; if folders carry a transform, (2) composes the structure's whole place.
  Nothing the owner would notice in a game (gas lives in the grid's cells either way); for the acceptance page (editor
  only): a fog body carries with its house only when it is the house's child, as a table does; a copied house keeps
  fog only from child bodies.

- 2026-12-08 — 51b.4b, defaults chosen, owner to confirm (item agent): (1) "Check first": a structure is always a
  root (`validateStructureTransform` refuses any parent, folders included, whatever its message says), so a child
  body's place composes the structure's own transform alone (`GridFrame.toWorld` of `structurePlacementOf`, the props'
  frame); a body in a folder keeps its own place (a folder carries no transform). (2) `SceneFogBody` gains
  `structure` (the parent structure's id, null for a root body), for 51b.5's Inspector; `SceneObjectWith` gains
  `parentId`. (3) The paste's source bodies are the bodies placed in the source grid before the command, root and
  child alike (a child's clear and rewrite give the same cells: nothing written for it). (4) The structure validator's
  check is per scene: a body whose parent is a structure of another scene is refused (parentId cannot cross scenes).

- 2026-12-08 — 51b.5, defaults chosen, owner to confirm (item agent): (1) The structure editor's **Hand edits** column
  holds the fog tools beside Dig, Add and Paint: Fog (G), Erase fog (E), Smooth fog (S) and Fill (L), armed by
  `session/structure-hand.ts` on the one voxel brush tool and fill gesture with the structure's grid; the hand brush's
  sizes (0.5–8 m), a soft rim for the fog brush, density 8 to start; Fill floods fog only (no Drain, no fog body tool
  in the structure editor: a body is laid in the world editor), depth 1 m, reach 16 m (to 32), fade 0.5 m to start.
  (2) A fill's ring and its leak marks are drawn in the lattice's frame (they stood in world metres, wrong on a turned
  grid). (3) The box is drawn for the **selected** fog body only, pale blue, through walls, from the stored places (a
  gizmo drag shows it when the move lands); the world map's fog marker takes the same box. (4) The one placement:
  `latticeAt` moved to voxel `grid-place.ts`, `fogBodyPlacement` and `fogBodyGrids` to project-model `fog-body.ts`
  (the backend's `placeFogBody` wraps it); the editor reads it through a new value subpath `fog-body` (boundary rule,
  its own commit fd777fad). (5) The world note is said for a **Fog** paint stroke of the world's lattice whose dabs
  (a ball of half the brush round each) reach a structure's box in its grid's frame, by the boxes the page draws
  (S1's), on the status line until the next stroke; Erase, Smooth and the world Fill say nothing (roadmap). (6) The
  Inspector's lines: "Writes: The world's cells" or "<name>'s own cells (grid n)", then "<name>'s child: it moves and
  turns with it.", "Not <name>'s child: it stays behind when the house moves (make it the house's child in the
  Hierarchy to carry it).", or for a child whose middle left the box that it writes the world's cells. (7) Picture
  **E32** (new id, the yard on a fresh backend, last of the yard's screens): staging was started and stopped by the
  pictures command and nothing was placed in it.

- 2026-12-08 — 51b close fixes, defaults chosen, owner to confirm (item agent): (1) Thin fog no lamp read step met (a
  sheet crossed in fewer steps than the stride) reads the lamps once at its weighed middle, as low reads the sun's
  shade. (2) A read step reads the lamps at `t + dt·(stride − 1)·(jitter − ½)`: centred on the step, not the review's
  `+ dt·(stride − 1)·jitter`, which leaned every read deeper (a lamp's ramp drawn 15 % brighter over the jitters in the
  reference). (3) The parent's grid first: `latticeAt` takes an optional parent grid, read for a fog body from its
  structure parent (`SceneFogBody.grid`) and for a prop from its nearest structure ancestor (`StampedObject.grid`).
  (4) A body's parent is its nearest ancestor that is not a folder (`sceneObjectsWith`), as the scene's validation
  reads it; the editor's "child of" comes from the same `SceneFogBody.structure`. (5) `smoothstep` and
  `distanceAttenuation` live in `@thirdlight/shared` (`falloff.ts`), a new owned family in the redefinition check.

## 8. Progress

| Item | Status |
|---|---|
| 51b.0 | DONE 2026-12-08: three.js 0.187.0 = npm latest; disk 23 G free; march at low, no lamps: 0.31–0.32 ms whole view, 0.12–0.13 a quarter (two rounds, control ±0.02); staging holds no structure grid (houses are world cells): 0 in reach, 0 with gas; as generator houses 14–15 boxes a low/medium window, 22–44 high; rect boxes fill 79–87 %, L or wing 47–58 % (§9). |
| 51b.1 | DONE 2026-12-08 (0f7737a2+): fog-lamps.ts (pack's own view matrix, point/spot, rect/line by centre, one atlas compare, layer 1), every `lampStride`-th step, low 4 (16 lamps: 3.6 / 1.9 / 1.1 ms at stride 1 / 2 / 4), march 0/6 (0/4 low) + 2 buffers; pictures: L67 new, lamps glow in mist, unshadowed house lamp lights mist through the wall, L23/L24 unchanged (§9). |
| 51b.2 | DONE 2026-12-08 (48c8430a+; fix 89925e87, d003f602): far fog and fog volumes lit by lamps, gathered along the ray (volumes 4 points low, 8 medium/high, moved per pixel and frame; far fog its 8 steps), each by its share of what the eye sees; pictures volume-night(-b): a soft glow round the lamp, no panel (D1250 fixed) (§9). |
| 51b.3 | DONE 2026-12-08 (d2fe7545+): the box travels with the place (route, catalog, page wire; none, refused), the window gives a grid's box texels its own gas resampled in its frame, world gas cut there; check green; L68 new (a house's orange smoke in its grid, pale mist round it: no mist inside), L23 and E8 as before; D1251 (room fog near black by day) (§9). |
| 51b.4 | DONE 2026-12-08: a fog body whose middle lies in a structure's box writes that grid's cells alone (props' rule, its box on the grid's axes, clipped), written again after a reshape in the same step, never captured as overrides; dragged out it moves to the world; a body stays a root object, so a house moved places it again (following unwritten: STOP, §7) (§9). |
| 51b.4b | DONE 2026-12-08 (9956ac63): a fog body may be a structure's child (refused under any other parent); its place composes through the house, so a moved or turned house writes nothing; a pasted house keeps only its child bodies' fog (D1253 fixed); check green; D1254 (a duplicate overlapping its source: children go to the source grid) (§9). |
| 51b.5 | DONE 2026-12-08 (e143cd37+): the structure editor fogs its rooms (Fog, Erase fog, Smooth fog, Fill on its grid, the ring in its frame); a selected fog body's box drawn where its gas goes (on a turned house's axes), the Inspector names the lattice and whether it is the house's child; a world fog stroke in a box says so; check green; E32 new (§9). |
| 51b close | done 2026-12-08: review (3 MUST, SHOULD 4–5 fixed; 6 noted, 7 not measured), D1250, D1252–D1255 fixed; phase run GREEN at 3b990b06 (5,321 s, 99/99 pictures; GPU categories as 51's, intercept host noise); read 86 as before, 9 expected, 3 new hold, L54 a pre-existing flake (D1256); acceptance-51b on the review page with 51; merged and deployed |

## 9. Results

### 51b.0

Work folder `~/.cache/thirdlight-phase51b/work/51b.0/` (`runs/`: each march round's JSON, log and host load;
`march.sh`; `probe/`: the throwaway town probe `probe-51b0.ts`, not committed, and its output `probe.txt`;
`progress.txt`). 2026-12-08, 12:24–12:35 UTC, uptime 17.4 d. Host: production's backend at about 200 % CPU and
another session's game server; 1-minute load 3.1–3.8 through both march rounds, 22 G of 32 G memory free.

**three.js.** npm's newest is 0.187.0 (`latest`, published 2026-10-30), the version pinned in the lockfile: nothing to
assess, no update.

**Disk.** `df -h /`: 95 G, 69 G used, **23 G free (76 %)** (the volume grew from 63 G since 51.0).

#### a. The march at low without lamps (51b.1's baseline)

`run.mjs fog-march --window 64x64x32 --steps 32 --scales 0.5 --covers 0.25,1 --repeats 7`: low's row of `FOG_BY_TIER`
(1 m texels over 64 × 32 × 64 m, one byte a texel; 32 steps; half the render size a side, 427 × 240 of 853 × 480,
composited at 1280 × 720), WebGPU on the Iris Xe (`intel`, `gen-12lp`), a 6 G scope, alone, the ballast loading the
frame to 50.5 ms past the cap (136 draws). ms a frame added, median (interquartile spread) of 7 repeats:

| Case | round 1 (12:24, load 3.3) | round 2 (12:27, load 3.8) |
|---|---|---|
| control (nothing drawn) | 0.01 (0.02) | 0.00 (0.01) |
| 32 steps, half, bank over a quarter of the view | **0.13** (0.03) | **0.12** (0.04) |
| 32 steps, half, whole view | **0.31** (0.02) | **0.32** (0.01) |

The two rounds agree within 0.01 ms and the control's noise is a tenth of 51.0's (a quieter hour): **the march at low
costs about 0.3 ms over the whole view and 0.12 ms over a quarter** (51.0's 0.31 at a 128 × 128 × 64 window: the
window's size does not show). 51b.1 runs the same flags with lamps added; its stride rule (§6 default 2) reads against
these.

#### b. Structure grids in staging's town

Read only (the project's files, `~/thirdlight-staging-p45/projects/voxel-slice`; nothing placed). **Staging's scene
holds no `voxelStructure` object** (5 entities: the far world, two cameras, two lights) and the far world's manifest
lists **no grids** (`grids: []`; its `grid-1`…`grid-3` folders are empty, left by benches' placements undone): the
8 km town's houses are world-grid cells written by the bench generator (`town.ts`), and its turned lots are empty. So
**today no structure grid stands within the density window's reach of any eye, none holds gas, and no generator box
exists** in staging.

What the town would hold as generator structures (the probe: each of the town's houses as a building definition, its
rectangular footprint, its storeys, 6-row storeys, 2-row foundation, a gable with 1 cell of overhang, its box by
`BUILDING_GENERATOR.box(canonical(def))` as the props' rule reads it, placed where the town has the house): 144 lots,
131 houses, **120 in the world grid** (11 on turned lots, absent from staging). Box sizes: x and z 18–30 cells (median
24: 9–15 m, median 12 m), y 17–35 cells (8.5–17.5 m), 6,120–31,500 cells (median 13,728). Window reach (the window's
origin snapped as `CameraWindow.originFor` does, 4 texels a step; low and medium both 64 m a side, high 128 m), an eye in
the gaps between lots (town cells; world m):

| Eye (world x, z m) | low 64 m | medium 64 m | high 128 m |
|---|---|---|---|
| town middle, lot (6, 6)'s corner (−7, −7) | 14 (15) | 14 (15) | 39 (44) |
| lot (3, 9)'s corner (−67, 53) | 15 (15) | 15 (15) | 35 (39) |
| lot (9, 3)'s corner (53, −67) | 14 (14) | 14 (14) | 35 (39) |
| lot (1, 1)'s corner, by the town's edge (−107, −107) | 8 (8) | 8 (8) | 22 (22) |
| between lots (6, 6) and (7, 6) (10.5, 2) | 14 (16) | 10 (12) | 36 (39) |

(boxes meeting the window's square; in brackets with the turned lots' houses.) **A street eye has 8–15 grids' boxes in
the low and medium window and 22–44 at high**, so 51b.3's fill meets about 15 boxes a window at low.

**Open air in a box.** A rectangular house's box is its footprint widened by the eaves: **the footprint fills 79–87 %
of the box's columns** (median 84 %; 3 of 120 under 80 %, the 16 × 16 cell houses), and **every column of every box is
under its roof** (open air past the eaves: none). The generator takes several polygons and L outlines, where it is
not so: an L of 24 × 24 cells with 8-cell arms fills 47 % of its box and leaves **256 of 676 columns (38 %) open air
past the eaves** (the notch); a 24 × 16 house with an 8 × 16 wing fills 58 % and leaves 256 of 884 (29 %). The bench's
map house (24 × 16, 2 storeys) has a box of 26 × 23 × 18 cells (13 × 11.5 × 9 m), 82 % filled, every column roofed.
Under §6 default 5, world fog in such a notch is cut with the box (§7, 51b.0 default 3).

### 51b.1

Work folder `~/.cache/thirdlight-phase51b/work/51b.1/` (`runs/`: each march round's JSON, log and host load;
`march.sh`; `progress.txt`). Code at 0f7737a2 and the commit after it (the stride's phase per frame, low's stride 4).

**What was built.** `ClusterGpu.view` (the view matrix the lists were packed with, beside their projection;
`ClusterNodes.view`); fog-lamps.ts: `fogLampsNode` (the fog point into the pack's view space, `clusterCellAt` through
the pack's projection, the list, a loop: point and spot by `lampAttenuated` and `spotCone`, moved out of
cluster-lights.ts and imported by both; rect and line by their centre with `areaReachWindow`, moved out of
cluster-area.ts; a shadowed light by `spotShadow` / `cubeShadow` read as `'point'`: no normal offset, one compare;
the layer word's layer-1 bit; no cookie, no room) and `fogLampsOf`, its CPU twin over a pack's words; fog-light.ts:
`FogLightSources.clusters`, `fogLightKey` + `/c` and the `shadows` and `areas` flags, `FogLightTerms.lampsAt`,
`fogLight(…, lamps)` (beside the sun and ambient, one 1/π); fog-march.ts: `fogResolve(…, slamp)`, the lamps read at
every `lampStride`-th step (`fogLampStep`, `fogLampPhase`: the frame's phase), the read steps' weighed sum scaled by
W over their weights, the stage key + the stride; project-model `FOG_BY_TIER.lampStride` (low 4, medium and high 1).
The clusters' own programs are unchanged (the moved helpers build the same nodes; the stored WGSL digests pass).

**Freshness.** The clusters are built and uploaded per drawing camera in `AdapterClusters.frame` before that
camera's scene draw; the post stack (the march) runs after it in the same render, so the GPU lists then hold that
camera's pack, and the fog's nodes sync the lists, the atlas and both matrices from `light.gpu` at each render
(`fogClusterNodes`, the view uniform's render update). The march's quad camera is never used to place a point.

**Texture units** (`voxel-texture-units.test.ts`, worst scene): the march 0 / 6 at high (window, depth, shade lines,
volume pool and index, the shadow atlas) with 2 fragment storage buffers (the sun field's cover, the light lists);
0 / 4 at low with 2; + presence 0 / 7 and 0 / 5; the composite 0 / 3. Every program ≤ 16. The light tables (LTC or
cookie atlas) are never bound by fog.

**Bench** (`run.mjs fog-march --window 64x64x32 --steps 32 --scales 0.5 --covers 0.25,1 --repeats 7 --lamps 4,16
--strides 1,2,4`; new flags in `fog-march-cli.ts`: a cell header, an index list and two texels a lamp in one storage
buffer, the march reading them every n-th step; half the lamps shadowed, one compare a lamp in a 2048² depth16
texture standing in for the atlas; **every lamp listed in every cell**, an upper bound on what the clusters list).
WebGPU on the Iris Xe (`intel`, `gen-12lp`), 6 G scope, alone, at the 30 Hz cap with the ballast at 50.5 ms (136
draws). ms a frame added, median (interquartile spread) of 7:

| Case (32 steps, 427 × 240, whole view unless said) | round 1 (13:03, load 4.3) | round 2 (13:10, load 2.9) |
|---|---|---|
| control | 0.01 (0.03) | 0.00 (0.04) |
| no lamps, a quarter of the view | 0.14 (0.01) | 0.14 (0.02) |
| no lamps | 0.28 (0.06) | 0.30 (0.04) |
| 4 lamps, every step | 1.07 (0.04) | 1.05 (0.01) |
| 4 lamps, every 2nd | 0.71 (0.03) | 0.70 (0.06) |
| 4 lamps, every 4th | 0.52 (0.05) | 0.53 (0.02) |
| 16 lamps, every step | **3.56** (0.02) | **3.55** (0.05) |
| 16 lamps, every 2nd | **1.90** (0.02) | **1.92** (0.02) |
| 16 lamps, every 4th | **1.10** (0.05) | **1.09** (0.03) |

A first round with each pixel's phase from its own jitter (`runs/r0-perpixel-phase.*`, load 12) cost the same at
every stride (16 lamps 3.59 / 3.55 / 3.51): the thread group runs the read whenever any of its pixels does. With one
phase a frame the cost scales with the stride. **§6 default 2: 16 lamps at stride 1 are 3.6 ms, stride 2 1.9, stride
4 1.1 (0.8 over the march without lamps): low's `lampStride` is 4** (§7). Medium and high read every step: their
cost is these shares scaled by their steps (48, 64) and size (high full size), unverified on target hardware. The
real clusters list a lamp only in the cells it reaches, so Play's cost is at or below these; the phase run's
headroom bench measures the engine's march with the many-lamps scene.

**Tests** (fog-lamps.test.ts, against `fogLampsOf` over real packs and `fogMarchReference`): three's falloff
(inverse square windowed to the reach, none past it, unbounded), the cone, the rect's centre rule (cosine, one side,
two-sided, the half-diagonal floor), a shadowed spot lights fog before a wall and none behind it (one compare in a
made atlas) while unshadowed it lights both, a mask without layer 1 none and the room not read, the same lamp read at
a point from either camera's pack and a wrong one through the other camera's matrices, `ClusterGpu.view` kept and
synced, `lit` 0 unchanged by lamps, the stride's weighed mean (even light exact at every stride, a ramp within 15 %,
the frames' phases covering every step), the keys (`shadows`, `areas` only; the stride in the march's key).

**Pictures** (a second agent, work folder `pics/`: runs A, B, C; staging's 8 km town, low, WebGPU, 1280 × 720,
`light-shots --quality low --edits 0`, A with `--props 2 --rooms off` as the pack's day run; host load 4–5). Bench
added (no engine change): **L67** "a lamp in mist at night" (a run of its own, `fogLamps`; docs/pictures.md, 97
pictures), take `fog-lamp-b`, takes `fog-house-night` and `fog-house-night-b`; `BENCH_FOG_LAMPS`: two of the street
lamps' lights (60 cd at night, reach 14 m) in the bank's mist 3 m over the hollow's floor, the west one shadowed, the
east one not; `BENCH_HOUSE_LAMP`: the same light unshadowed inside the room camera's house, 1 m in from its west wall.
The five street lamps (`BENCH_LAMPS`) are shadowed; none reaches the bank (the nearest is 30 m off). Each picture
opened; against 51's pack (`gate-phase-20261208-085447`) and 51's night takes (`51.2/pics2`, `51.2/pics`).

- **L67** (`pics/B/fog-lamp.png`, the mist alone in `fog-lamp-voxels-hidden.png`) — Sees: from 16 m north-east the
  whole bank glows warm cream in a black night, brightest round two soft spots: the unshadowed lamp's (nearer, lower,
  wider) and the shadowed one's (farther, upper, smaller); the hollow's sides lit through the mist, the rim's grass a
  little green at the bank's edge, the near rim cutting the glow off cleanly. Wrong: nothing against the item; the
  glow fills nearly the whole bank (two 60 cd lamps inside 13 m of dense mist), so the falloff reads only near the
  spots; a fine dark dither along the bank's lower edge in the mist-alone take. No banding by march steps and no
  speckle seen at stride 4. Sure: high (a still: motion unverified). Against the previous pack: new id.
- **`fog-lamp-b`** (`pics/B/fog-lamp-b.png`) — Sees: the same bank from 17 m south-west, the shadowed lamp now the
  nearer glow, both soft; the west fronts of two houses behind lit by the lamps, their windows dark. Wrong: nothing.
  The shadowed and unshadowed glows look alike: in open mist nothing stands between a lamp and the fog, so the
  shadow tap has nothing to cut here. Sure: high. Against: new take.
- **Unshadowed lamp in the house** (`pics/C/fog-house-night.png`, `fog-house-night-b.png`) — Sees: the house's
  windows lit from inside, its outer walls dark, the grass round its foot lit outside the walls, and the bank's east
  end beyond the west wall lit warm, fading over about 8 m into the dark blue of the bank's west part. So yes: an
  unshadowed lamp's light shows in the outside mist through the wall (the accepted look), as it does on the ground
  outside. Wrong: nothing against the accepted look. Sure: high. Against: new takes.
- **L23 at night** (`pics/A/fog-bank-night.png`) — Sees: the bank a faint dark blue in a dark lot, the room
  house's lit windows and lit grass at the top right (the street lamps). Wrong: nothing. Sure: high. Against 51's
  `pics2` take: unchanged (mean level 0.93 against 0.89, |Δ| 0.06 a pixel, none over 8).
- **L24 at night** (`pics/A/fog-inside-night.png`) — Sees: nearly black, the house's outline barely there. Wrong:
  nothing. Sure: high. Against 51's `pics` take: unchanged (|Δ| 0.12).
- **L23 and L24 at noon** (`pics/A/fog-bank.png`, `fog-inside.png`) — Sees: as the pack: the grey pool in the
  hollow; houses and sky through the mist from inside. Wrong: nothing. Sure: high. Against the previous pack:
  unchanged (|Δ| 0.15 and 0.20 a pixel; no frame brighter or darker, so no fixed-exposure retake). The lamps are off
  by day: the noon look sets every point light to 0.

Staging: each run's bench fog undone by its own steps (two undos each), the lamps deleted, the mist material
deleted; after the three runs the world's cells over x −180 … −14, y −14 … 14, z −24 … 30 (cells) equal the
generated world (0 differ, 51.4fix's `diff.mjs`) and the scene holds its 5 objects. Motion unverified.


### 51b.2

Work folder `~/.cache/thirdlight-phase51b/work/51b.2/` (`pics/`: each run's takes, log and host load, `shots.sh`;
`fix/`: the cell diffs and the in-page probe notes; `progress.txt`). Code at 48c8430a and 7a04300d.

**What was built.** The far fog (`voxel-far-gas.ts`) reads the lamps through fog-light's one term at its once-a-pixel
point, an optical metre into its box (`farGasLightPoint`, over `FogOps`, also what `farGasPixel` reports as `at`);
the fog volumes (`environment-nodes.ts` `fogVolumes`) at the middle of their rays' fog weighed by each volume's share,
their span and optical depth written once over `FogOps` in `fog-volume-ray.ts` (`fogVolumeSpan`, `fogVolumeOptical`,
the CPU twin `fogVolumesAlong`); `fogLightNode` adds `lampsAt` beside the sun and the ambient. Both read the scene
pass's clusters through their pack's own matrices (51b.1's `fogLampsNode`), at every tier, no stride; a far point
past the clusters' last slice finds no cell. No light list, no light tables; the far fog's program follows the
clusters' flags through the scene's lights node (`localLightsCacheKey`), the fog volumes' stack through `fogLightKey`
in `PostWanted.fogVolumes` (built again on `shadows` or `areas`, not each frame and not on `layered`, `cookies` or
`uncached`: `environment-nodes.test.ts`). `fogSmoothstep` (fog-march.ts) is the far fog's former private `ramp`, now
shared with the volumes' edge.

**A fault found by the pictures and fixed (7a04300d).** The first `volume-night` take with a lamp in the volume drew
the volume no brighter than without lamps. Probed in the page (temporary colour outputs, reverted): the pack's view
matrix, grid and cell were right and the lists held the lamp (the CPU twin over the same lamps lit every probed
point), but the fragment program summed the lamps after the light had read the sum: `lampsAt`'s loop was built into
whatever stack stood when the volumes' term was set up, not where its point is gathered. `lampsAt` is now a call of
its own (`Fn`), as the sun's and the ambient's reads are. `fog-light.test.ts` checks the order in the volumes'
program's WGSL (red before the fix). The march and the far fog built their whole term inside the call and were not
affected.

**Texture units** (`voxel-texture-units.test.ts`, worst scene): the far fog **0 / 5** at medium and high (see-through's
mask, shade lines, volume pool and index, the lamps' shadow atlas) and **0 / 3** at low, 2 fragment storage buffers
(the field's cover, the light lists); the far shade unchanged at 0 / 16. Fog volumes' post program
(`fog-light.test.ts`): low 3 textures 1 buffer, medium 5 and 1, with lamps 5 and 2, with shadowed and area lamps 6 and
2. Every program ≤ 16; the light tables never bound.

**Tests.** `fog-lamps.test.ts`: the far fog lit an optical metre in (the middle of a thinner span), by a lamp there by
three's falloff, none from a lamp whose reach ends short of it; a far point 300 m out past the clusters' last slice
finds no cell and no light (a bounded and an unbounded lamp); a fog volume lit at the middle of its ray's fog
(weighed by two volumes' shares, cut where the ray meets the scene, none past the volumes), its height falloff's
closed form against small steps, a lamp 1 m off lighting it and one reaching half a metre not.
`voxel-texture-units.test.ts`, `fog-light.test.ts` (counts and the WGSL order), `environment-nodes.test.ts` (the
stack's rebuilds), `lighting-cameras.test.ts` (the bench lamp in the street's air inside the volume).

**Pictures** (staging's 8 km town, low, WebGPU, 1280 × 720, `light-shots --quality low --edits 0 --props 2 --rooms
off`, with `--fog-volume` where said; host load 2–9). Bench added (no engine change): `BENCH_VOLUME_LAMP`, a shadowed
street lamp's light 3 m up in the bench fog volume's west half, placed for the `volume-night` takes with or without
`--fog-volume`; take `volume-night-b` from 6 m past the volume's east end looking west. Run V (before the bench lamp:
only street lamp 5, 4 m past the volume's east end) drew `volume-night` as 51's (|Δ| 0.10 a pixel): that lamp is 12 m
from the volume's fog middle. Runs W4 (volume and lamp) and X (lamp, no volume) are the pair read here; each picture
opened.

- **`volume-night`** (`pics/W4/volume-night.png`; the lamp alone `pics/X/volume-night.png`; the volume alone
  `pics/W4/volume-night-voxels-hidden.png`) — Sees: the volume over the street a warm cream glow in the night, densest
  and brightest round the lamp's place in its middle, the houses and fence beyond it veiled, the ground under it lit
  by the lamp through the mist; outside the box the night as before. Wrong: the box shows — its far face reads as a
  brighter panel with a hard rim, and with the voxels hidden its edges run as creases in from the corners: the light
  is read once a pixel at the middle of the ray's fog, and rays leaving by the far face read it from beside the lamp,
  those leaving by a side from nearer the eye (D1250, noted for after). Sure: high. Against the previous pack (51's
  `51.2/pics/volume/low/volume-night.png`, no lamp in the volume): the frame much brighter (mean 81 against 3) from the
  new lamp and the auto-exposure; against the same frame without the volume (X, mean 38) the volume adds the glow
  (|Δ| 43 a pixel, half the picture), so it is the fog, not the exposure, that brightened.
- **`volume-night-b`** (`pics/W4/volume-night-b.png`) — Sees: from past the east end, the street under a warm glowing
  haze, brightest toward the lamp, the near houses' fronts clear and the far ones veiled. Wrong: the same panel at the
  volume's far (west) face, softer from here. Sure: high. Against: new take (X's frame without the volume: mean 67
  against 94).
- **A far bank by night near a lamp**: not taken (optional; the far fog's lamp read is proven by its unit tests).

Staging: every run's placements taken out by their own steps (lamps, the fog volume, bench props; run Y's bench fog by
its two undos and its material deleted, a control take of L67 equal to 51b.1's, |Δ| 0.04); after the runs the world's
cells over x −96 … −16, y −8 … 16, z −72 … −40 (the street and the volume) and 51.4's box round the hollow equal the
generated world (0 differ) and the scene holds its 5 objects. Motion unverified.

**Fix (D1250, 89925e87 and d003f602).** Work folder `~/.cache/thirdlight-phase51b/work/51b.2fix/` (`pics/A`, `B`, `C`:
the runs; `fix/`: the cell diff; `progress.txt`). The lamps are no longer read once a pixel. A fog volume gathers them
at the tier's `fog.volumeLampPoints` (4 at low, 8 at medium and high) along each box's span (`fogVolumeLampStep` over
`FogOps`, its CPU twin `fogVolumesAlong`), each point at the pixel's offset in its part of the span (`fogPixelJitter`,
the march's interleaved gradient noise moved each frame under the temporal upscale) and weighed by its share of what
the eye sees (`fogStepShare`: the fog it holds less what the fog before it hides); the sun and the ambient stay at the
fog's middle. The far fog showed the same fault by the same arithmetic and takes the same gather at its 8 density
steps (`farGasStep`, `farGasStepShare` folded into `fogStepShare`), its sun still an optical metre in. Program counts
unchanged (fog-light and texture-unit tests). Tests (`fog-lamps.test.ts`, CPU twin over real packs): a lamp in the
bench's volume seen from both bench places, rays 0.003 rad apart leaving by the far face, a side, the top and the
bottom: neighbouring rays' worst ratio read at the fog's middle 1.145 and 1.175, gathered at 4 points 1.083 and 1.089
(16 frames' offsets 1.028, 1.080), at 8 1.028 and 1.081 (bound 1.1; the one-point read fails it); a lamp beside a thin
far bank (extinction 0.05), rays a third of a pixel apart over its top edge: an optical metre in 1.107, gathered 1.026
(bound 1.05). Three runs on staging (same commands as 51b.2's W4, `--fog-volume --props 2 --rooms off`, low, WebGPU,
1280 × 720, host load 4–5), each picture opened:

- **Run A** (fixed points, weighed by fog alone; `pics/A/`): the panel gone from `volume-night`, a bright spot round
  the lamp, but its glow cut by faint straight edges where the far face's top and right edge run (the points turn
  with the span's end). Not kept.
- **Run B** (jittered points; `pics/B/`): `volume-night` a round soft glow; `volume-night-b` with the voxels hidden
  still a brighter square at the far (west) face round the glow. Not kept.
- **`volume-night`** (run C, kept: `pics/C/volume-night.png`, `pics/C/volume-night-voxels-hidden.png`) — Sees: the
  volume a warm cream haze over the street, a round soft glow above the street where the lamp hangs, fading evenly
  outward; the houses beyond veiled. With the voxels hidden: one round glow inside the box, no panel and no rim. Wrong:
  the box's corner creases (diagonals in from its corners) and its outline remain: the box's own fog depth, as in
  51's daylight `street-noon` take (`51.2/pics/volume/low/street-noon-voxels-hidden.png`), not the lamp; the glow's
  core is blown to white (the bench's white-speck count 6 249 in one cluster, W4 5 056). Sure: high. Against 51b.2's
  take (`51b.2/pics/W4/volume-night*.png`): the flat bright panel with its hard rim at the far face is gone; the light
  sits round the lamp's place (mean 79.7 against 80.1).
- **`volume-night-b`** (`pics/C/volume-night-b.png`, `-voxels-hidden.png`) — Sees: from past the east end, the haze
  brightest in a soft round glow toward the lamp, the near house fronts clear. Wrong: with the voxels hidden the far
  (west) face still reads as a faint square round the glow, by the box's own depth (rays through it cross all 16 m;
  51's daylight take shows the same square, dark); in the full frame it reads as haze. Sure: medium (that the square is
  the box's depth and not the lamp: the same square shows in daylight with no lamp). Against 51b.2's take: the bright
  panel with hard edges at the far face is gone (mean 93.8 against 93.0).

Staging: every run's placements taken out by their own steps (lamps, the fog volume, bench props); after the runs the
cells over x −96 … −16, y −8 … 16, z −72 … −40 equal the generated world (0 differ) and the scene holds its 5 objects
(none bench-named). Motion (the jitter's frames resolving) unverified.

### 51b.3

Work folder `~/.cache/thirdlight-phase51b/work/51b.3/` (`pics/`: each run's takes and log, `shots.sh`; `fix/`: the cell
diff, the file checksums before and after, run A's repair; `progress.txt`). Code at 1365979d and d2fe7545 (what was
built and its tests: that commit's message; defaults in §7); bench at 54611695 to c6430eb6.

**Check.** Generators (no change), `npm run build`, `npm run lint`, `node tools/check-docs.mjs`, then one
`tools/gate.sh check` at d2fe7545: GREEN (409 s; 1073 unit files, boot 5 of 5). Texture counts unchanged (the ratchet
test in the set). Slow-list `structure-grid.test.ts` run once before (green). The bench's files (typechecked by the build) changed after it: build, lint and their tests again, then one more check at faa775ce: GREEN (414 s).

**Pictures** (staging's 8 km town, low, WebGPU, 1280 × 720, `light-shots --quality low --edits 0`; bench added:
`bench-indoor-fog.ts`, `BENCH_INDOOR_FOG`, `BENCH_INDOOR_FOG_LAMP`, takes `fog-indoor`, `fog-indoor-b`,
`fog-indoor-night`, `fog-indoor-b-night`, run `fogIndoor`). The house's box in the route: cells 0 … 21, −2 … 13,
0 … 15; the smoke stroke 1 080 cells; the window read the grid once (1 320 box texels). Runs A–D: A's L68 camera stood
behind a town house and its undo broke (below); B's L68 eye stood inside the town house south of the bench house; D
lit the room's lamp twelve times as strong and showed the street lamps are off by day (no change by day), so run C
(lamp as a street lamp's) is kept. Each picture opened.

- **L68 `fog-indoor`** (`pics/C/fog-indoor.png`) — Sees: the bench house (brick, gable roof) standing in a pale low
  mist that lies over the lot and round its walls, the town behind; its door and window on the south wall seen edge-on,
  dark. Wrong: from this angle the smoke shows only as the dark of the two openings; no orange reads. Sure: high (that
  the openings are dark; that the dark is the smoke: from `-b` below). Against the previous pack: new.
- **`fog-indoor-b`** (`pics/C/fog-indoor-b.png`) — Sees: the south wall 4 m off through the pale mist, the doorway a
  flat near-black from 0.3 m up to its top, the floor's first row lit below it; through the window (right) a sunlit
  inner wall with the smoke's rounded dark edge across it. No pale mist inside the doorway: the world's mist stops at
  the wall. Wrong: the smoke reads near-black, not orange, by day (D1251); its edge in the window is soft and rounded
  over about a metre (the 1 m texels). Sure: high.
- **`fog-indoor-b-night`** (`pics/C/fog-indoor-b-night.png`) — Sees: the room through the door lit warm by its lamp, a
  bright peach haze over the floor's tiles, the inner wall through the window lit; the lamp's light out of the door
  lights the mist and grass east of it in a warm band. Wrong: the smoke reads peach, not orange (near the lamp the
  frame is bright and the tone map pales it); the mist in the door's beam is drawn in horizontal steps and a dotted
  grain (the lamp's shadow read at the march's every fourth step, jittered). Sure: medium (peach is the smoke and not
  world mist: the window's tests prove world gas zero in the box; the picture cannot tell the two whites apart).
- **`fog-indoor-night`** (`pics/C/fog-indoor-night.png`) — Sees: the town dark, the house's openings and the band of
  lamp-lit mist outside its door warm, dotted at its edge. Wrong: nothing else reads at this distance by night. Sure:
  medium.
- **L23** (`pics/E/fog-bank.png`) — Sees: the hollow's mist by day as in 51b.1. Against the previous pack
  (`gate-phase-20261208-085447/L23-fog-bank.png`): unchanged (mean |Δ| 0.15 a channel, max 45).
- **E8** (`pics/E8/E08-world-fill.png`) — Sees: the yard's farther hollow filled with fog, the nearer one's fill refused
  with its leak marked in red, the Fill panel and status line. Against the previous pack: the same fog and leak; taken
  with `--only E8`, so E7's hill is not in the yard (the dark mound behind the house is gone, revision 13 against 15)
  and the panel's tool rows sit 26 px lower. Sure: high.
- **0.5 m texels**: not taken (§7 default 9).

**Run A's undo.** The smoke's material was set by command and deleted after its three undos, so the delete stood as a
step above the bench fog's strokes and the fog's undo stopped on it, leaving the hollow and its fog. Repaired by
commands (51.4's pattern: the fog drained by an air flood, the hollow's three ground layers added back; 4 372 and
5 150 cells) and the leftover smoke material deleted; the bench now undoes its material as its first step (runs B–E
undid cleanly, 4 + 2 steps). Staging after every run and the repair (staging stopped): the far world's 3 056 region
files byte-identical to before the first run, `world.json` differing in its revision alone (`grids` empty), the cells
round the hollow and the house's lot equal the generated world (0 differ), the scene's 5 objects, no bench material;
one empty folder `grid-4` the runs left was removed (`grid-1` … `grid-3` were there before, empty).

**Found.** D1251 (open): a structure's fog in a room reads near-black by day at low, darker than the room's sunlit
walls seen beside it; the fog's light in a room is the flat ambient at the indoor share, and the street lamps are off
by day. Not changed here: the fog's light is 51b.1's and 51's design, not the window's fill.

### 51b.4

Work folder `~/.cache/thirdlight-phase51b/work/51b.4/` (`progress.txt`). What was built and its tests: the commit's
message; defaults in §7.

**Built.** S2 with no stored field: workspace `voxel-fog.ts` places each body by the props' `latticeAt`
(`voxel-props.ts`, imported) at its box's middle among the world's `placedStructureGrids` boxes; in a grid its spec
is its bottom centre moved into the grid's frame (`GridFrame.toGrid`) on the grid's axes, clipped to the grid's box
(voxel `fog/body.ts`: `FogBodySpec.clip`); a `writeFog` stroke writes each lattice in turn (world, then grids by id)
into one record, a grid's cells read inside its box only (`StepWrites.write` into a grid). `fog-commands.ts`
compares bodies by their placement (before against the grids as they stood, after against the grids now), so a
house moved under a body places it again; `structure-commands.ts` hands the grids' chunks the structure stroke wrote
to the fog, which writes those grids' bodies again in the same step. A hand edit on a grid follows its bodies over
its chunks, and its `captureOverrides` reads a body's gas as air (`fogOwnsCell`).

**Check.** Generators (descriptor rule and size text: the fog body's reference regenerated), `npm run build`,
`npm run lint`, `node tools/check-docs.mjs`; the touched tests (`voxel-fog-structures.test.ts` new, 5;
`voxel-fog.test.ts`, `fog/body.test.ts` +2, `regenerate.test.ts`): green; no slow-list file touches this code; then
one `tools/gate.sh check` (uncommitted, on 5859a162): GREEN (401 s; 1074 unit files, boot 5 of 5).

**Proven** (commands over HTTP, real backend, files on disk; expected cells worked out in the test from the box and
the generator): a body inside a house turned 30° writes the grid's open cells at the fade's densities on the grid's
axes, none of the world's (grid-0's files byte-identical), no overrides file, undo and redo byte-exact; the house
moved and turned 47° round the root body: its gas written again where it now stands in the house, the house's own
cells unchanged, the world untouched, one undo step; a reshape (storey height) gives the grid exactly the
generator's cells plus the body's gas over the new room, no overrides; a hand edit (a 1 m block among the gas) keeps
8 wall overrides and none of the gas; a second reshape over it keeps the block, writes the gas round it, overrides
walls only; three undos byte-exact; dragged out of the door: the grid's gas cleared, its own cells unchanged, the
world's open cells written, one stroke, undo byte-exact; a body in two houses' boxes fills the lower grid id's only.
No picture (51b.5 takes the gizmo's).

**Not built.** A body following its house unwritten (needs a fog body allowed as a structure's child: §7 default
1). **Found.** D1253 (open, from reading the code, not run): a pasted structure copies its bodies' gas.

### 51b.4b

Work folder `~/.cache/thirdlight-phase51b/work/51b.4b/` (`progress.txt`). Defaults in §7.

**Check first.** `validateStructureTransform` refuses any parent (its message's "or in a folder" is not what it
does): a structure is a root object, so its transform is its whole place and (2) composes it alone.

**Built** (9956ac63). Schema: `fog_body_parented` refuses a parent unless it holds a `voxelStructure` in the same scene
(project-model `scene-v3.ts`: the scene pass collects the structures' ids as it collects folders; message and
`expected` "parentId absent, or a structure"; `water_body_parented` unchanged). Meaning and writer: `sceneFogBodies`
alone composes a child's position through the structure's `GridFrame` and returns `at` in world metres, with the
structure's id; `placeFogBody`, `latticeAt` and the clip unchanged. Paste (D1253): `writeFogChanges` takes the
command's copies (`structure-commands.ts` `fogCopies`, from the paste's prepared copies) and, for each, the bodies
placed in the source grid as bodies that left the copy's lattice; the copy's own pasted children are new bodies there,
all in the command's one `writeFog` stroke. The paste and the children's duplicate are one `pasteEntities` (the
editor's Duplicate and Paste send the selection's subtrees in one command): no second path.

**Check.** Generators (the fog body's reference regenerated; behaviour API files up to date), `npm run build`,
`npm run lint`, `node tools/check-docs.mjs`; the touched tests (`voxel-fog-structures.test.ts` +6, `fog-body.test.ts`
+1, `voxel-fog.test.ts`, `voxel-far-follow.test.ts`, `fog/body.test.ts`, project-model whole, `voxel-structures.test.ts`)
green; the slow-list `voxel-fluid-formats.test.ts` (fog bodies through the commands) once: green (63 s); then one
`tools/gate.sh check` at 9956ac63: GREEN (464 s; 1074 unit files, boot 5 of 5).

**Proven** (commands over HTTP, real backend, files on disk; expected cells worked out in the test): a child body
accepted under a house turned 30°, writing the grid's open cells from its place in the house, none of the world's; a
body under a plain object refused (`fog_body_parented`); the house moved and turned 47°: no voxel stroke, its grid's
files and the world's byte-identical, one undo step; the child dragged out of the door (its place still in the house's
frame): the grid's gas cleared, the world's written where it stands, one undo byte-exact; unparented in place and
parented again (`moveEntities`): no stroke, no file changed; a reshape keeps its gas over the new room, no overrides;
the house pasted with its child while a root body of another gas stands in it: one `pasteEntities` answering
`writeStructures`, `writeFog`, the copy's grid holding the house's cells and the child's gas alone (none of the root's),
the source grid and the world byte-identical, a regenerate of the copy writing the child's gas over the new room with
no overrides, two undos byte-exact. The paste test fails with the copies not handed to the fog (run once, reverted).
No picture (51b.5 takes the gizmo's).

**Found.** D1254 (open, from reading the code, not run): Duplicate (Ctrl+D) places the copy 0.5 m from its source, so
the boxes overlap and the copy's child bodies (and child props) whose middles lie in both boxes go to the source's
grid (the lower id, the props' rule): the copy shows no fog there and the source grid holds a second body's gas until
the copy is moved apart, which places them again.

### 51b.5

Work folder `~/.cache/thirdlight-phase51b/work/51b.5/` (`pics/A`, `pics/B`: the E32 runs and logs; the build, lint and
check logs; `progress.txt`). Code at fd777fad (the boundary rule), e143cd37 (the editor), 85861869 and 1f017452 (the
picture, docs, the picture list's bound). Defaults in §7.

**Found first.** The voxel brush tool and the fill gesture already carried `command.grid` and the fog kinds; the
structure editor's Hand edits offered Dig, Add and Paint only, so the fog brush and Fill were missing there. The fill's
ring and leak marks were drawn in world metres, wrong on a turned grid. No fog body's box was drawn in the Scene view
(the move gizmo alone; the world map's marker drew it level with the world at the object's place).

**Built.** The Hand edits column's Fog, Erase fog, Smooth fog and Fill (`session/structure-hand.ts`), the same brush
tool and fill gesture armed with the structure's grid; the fill's lines in a group placed at the lattice's frame. The
placement the backend writes by moved where the editor can read it (voxel `latticeAt`, project-model
`fogBodyPlacement`, `fogBodyGrids`); the editor's `session/fog-body-box.ts` places a body by it over the objects as the
editor holds them (`sceneFogBodies` composes a child through its house) and gives the box of the cells it writes
(`fogCellBox`) and its world corners through the grid's frame; `viewport/fog-body-outline.ts` (in the helper overlay)
draws the selected body's box, the world map's marker the same box. The Inspector's fog body section starts with
**Writes** and the child line (`fogBodyLatticeText`). A world Fog stroke reaching a structure's box (`strokeStructures`
over the page's structure boxes) is sent and said on the status line (`fogInStructuresNote`).

**Check.** Generators (no change), `npm run build`, `npm run lint`, `node tools/check-docs.mjs`; the touched tests
(`voxel-brush-grid-fog.test.ts` new, 6; `fog-body-box.test.ts` new, 4; `world-map-pose.test.ts`, `voxel-fill-tool`,
`voxel-brush-tool`, `helper-overlay`, `world-map`; integration `voxel-fog-structures` +1, `voxel-fog`, `voxel-props`,
`voxel-structures`; project-model `fog-body`; `picture-list`) green; no slow-list file tests this code. One
`tools/gate.sh check` at 1f017452: GREEN (444 s; 1076 unit files, boot 5 of 5). The picture list's bound went to 99
after a red at 85861869 (committed before its test was run; fixed in the next commit).

**Proven.** Pointer-driven in Node over a grid turned 30°: Fog, Erase fog and Smooth fog are each one brush command
naming the armed grid (`gas`, `degas`, `smooth`), its dabs on the grid's own cells in the open row over the floor;
Fill is one `flood` naming it (seed, level, gas, reach, fade), its ring's group at the grid's place and yaw; no gas, no
fog stroke. A world Fog stroke into the house's box is sent and names the house; one clear of it says nothing. Over
HTTP (real backend, files on disk): a root body in a house turned 47° gives the editor's box equal to the box of the gas
cells the writer put in the grid, its corners those cells' faces turned with the house; the Inspector names the house
and says it stays behind. Unit: a child gives the same cells and "moves and turns with it"; a child outside the box the
world's lattice; a body in the open, cells and corners level with the world.

**Picture E32** (`pics/B/E32-fog-body-house.png`, new; `light: game`, WebGPU, 1600 × 900, the yard on a fresh
backend, run alone) — Sees: a brick house with a red gable roof on the grass, turned against the view; the selected
"Room fog" body's pale blue box outline inside it, seen through the roof and front wall, its edges running with the
house's walls and eaves (turned with the house), the move gizmo at its middle with the world's red, green and blue
arrows, which the box's edges do not follow; the Inspector's Fog body section headed "Writes: Turned house's own cells
(grid 2)" and "Not Turned house's child: it stays behind when the house moves (make it the house's child in the
Hierarchy to carry it)", then the body's size, Mist, density 12, fade 0.5. Wrong: the fog itself does not show (the
house is closed but for its door, on the far side); in run A the pointer left over the gizmo drew its long hover lines
across the view (run B moves the pointer off first). Sure: high (the outline turned with the house: medium-high, from
the eaves' and the box's edges compared by eye at 1:1). Against the previous pack: new id. Motion (a house moved with
its child body) is the owner's to judge.

**Found.** No new defect. Not built (roadmap "noted for after"): a world Fill reaching a box says nothing; the drawn
box follows a gizmo drag only when the move lands; no Drain or fog body tool in the structure editor.

### 51b close

**Review** (a fresh agent that built none of 51b, read only, 1f7f5617..13e2f6c6; its page
`~/.cache/thirdlight-phase51b/work/51b-close/review.md`). What was done to each finding (fixes in 1cf0f964):

- MUST 1 (thin fog loses lamp light at stride > 1): **fixed.** A ray holding fog that no read step met reads the lamps
  once at the fog's weighed middle (shader and CPU twin). Test: a 1 m sheet met in 2 of 32 steps, every frame of
  stride 4 as lit as stride 1 (frames 1 and 2 were unlit before).
- MUST 2, D1254 (a duplicate's child writes the source grid): **fixed.** `latticeAt` takes the parent's grid first when
  its box holds the middle, then the lowest id; fog bodies (`SceneFogBody.grid`) and props (`StampedObject.grid`, the
  nearest structure ancestor) alike. Tests: Duplicate over HTTP (the copy 0.5 m off) puts the copy's child's gas in the
  copy's grid, the source's files unchanged (it failed before); the rule's unit test; a prop under a structure carries
  its grid.
- MUST 3 (the 51b.4b call not in the register): the lead added the row (53992a2d).
- SHOULD 4 (folders): a folder sits at the root or in a folder, never under an object (`folder_parent`), so a body in a
  folder under a structure is refused; test. `sceneObjectsWith` now gives the nearest ancestor that is not a folder,
  matching the validation, and the editor's "child of" reads `SceneFogBody.structure` (its own walk is gone).
- SHOULD 5 (copied helpers): **fixed.** `smoothstep` and `distanceAttenuation` in `@thirdlight/shared` `falloff.ts`,
  imported by fog-lamps.ts, surface-light-cpu.ts, shadow-atlas.ts (its call put in edge order), decal-clip.ts,
  voxel-light-volume-reference.ts, fade-range.ts, the terms test and the bench's world kit; the redefinition check owns
  the names (a new family; no ratchet entry).
- SHOULD 6 (the GPU lamp read proven by pictures only): **not done** (the cone, the cube face pick, the area rule and
  the shadow would move onto `ScalarOps` in both fog-lamps.ts and cluster-lights.ts: more than an hour, and the lit
  surfaces' shader with it). Roadmap "noted for after".
- SHOULD 7 (lamp cost of the far fog and the volumes at low): left to the phase run's performance report.
- NOTE 8, D1252: **fixed.** Each pixel's lamp read sits at its own jitter across the stride, centred on the read step
  (§7). Retaken at low on staging's town (run `fogIndoor`'s `fog-indoor-b-night`, `fog-indoor-night`; L67 `fog-lamp`,
  `fog-lamp-b`), with a control take at the same build with the shift off. *Sees:* the door's glow in the mist a smooth
  falloff; the control shows nested stepped rings round it; in `fog-indoor-night` the lit mist at the windows has a
  fine grain where the control has blocky stair steps; L67 the lamp's glow in the hollow's mist as in 51b.1's take.
  *Wrong:* a fine grain at the window edges in a held frame; the outdoor mist beside the house is gone (D1255, below:
  the bench, not the shift: the control is the same), so a shadowed beam into outdoor mist is in no take. *Sure:* the
  rings are the stride (the only change between the two takes). *Against 51b.3's take:* the steps are gone; the
  frame's left is dark where 51b.3 showed lit outdoor mist. Staging: every placement undone by the bench's own steps;
  the 3056 region files byte-identical, grids none, 5 objects. Takes in `~/.cache/thirdlight-phase51b/work/51b-close/pics/`
  (A: the fix, B: the control).
- NOTE 9 (a far volume's lamp not dimmed by a nearer one): roadmap line. NOTEs 10, 11: left. NOTE 12: the typo fixed.

**Found.** D1255: the indoor fog bench's outdoor mist has its middle in the house's box, so since 51b.4 it is written
in the house's grid, clipped to the box: L68 and `fog-indoor*` show no outdoor mist beside the house. Bench only.
**Check** green at 1cf0f964 (519 s, 1077 files).

**D1255 retake** (bench fcaa0e38: the mist as four world bodies round the house's box, each middle outside it).
Staging's town, low, WebGPU 1280 × 720, run `fogIndoor`; takes in `~/.cache/thirdlight-phase51b/work/51b-close2/pics/A/`,
each opened, crops beside them. *Sees:* L68 `fog-indoor` the house in pale mist over the lot and round its walls, the
openings dark (as 51b.3's take, nearly pixel for pixel); `fog-indoor-b` the pale mist round the eye, the doorway
near-black, no pale mist inside it, the smoke's dark edge in the window; at night the lamp's light leaving the door
lights the outdoor mist in a broad warm band (`fog-indoor-night`) and lights the mist left of the door with the
door's shadow edge straight (`fog-indoor-b-night`). *Wrong:* a fine regular grain over the lit mist and a blocky
mottle at the beam's edge by the openings in a held frame; the mist's end beyond the house (`fog-indoor-b`, left) a
frayed, dotted edge; the smoke dark, not orange, by day (D1251). *Sure:* high that the outdoor mist is back and stops
at the box. *Against 51b.3's take:* the horizontal stepped bands in the beam's mist (both night takes) are gone in
outdoor mist; D1252 stays fixed. Staging: all 7 steps undone, the 3056 region files byte-identical, grids none, 5
objects (bench names only in the retry records).

**The phase run** (`tools/gate.sh start phase` at 3b990b06, 19:42–21:11 UTC): **GREEN** in 5,321 s (memory peak
12.1 GB, load mean 8.3, peak 26.3): build 29 s, lint clean 109 s, every unit file 1,106 passed (4 skipped) 710 s, boot
5/5, perf 551 s, pictures 99 of 99 taken and settled 3,892 s; pack `~/.cache/thirdlight-pictures/gate-phase-20261208-194207/`.
**Perf** (town, low, 1280 × 720, 30 Hz cap; the town holds no fog, so fog's code is absent from the frame): GPU frame
(the ballast line's intercept) 17.43 ms (13.08–21.78, 2 rounds: one of three gave no reading) against 51's 10.8 ms
(8.08–11.05, 3 rounds); the host's load was 11.9–14.4 at the start and the control's noise 0.6 ms against 0.24, and
the categories that read agree with 51's: near 4.25 (4.18), far 3.11 (3.19), shadows 1.83 (1.73), post 1.13 (1.01),
sum 10.32 (10.11) ms; page heap 600 MiB (573), GPU 1,049 MiB (1,074), world fill 8.2 s (9.3). The intercept's rise is
the shared host's noise, not a cost: no change measured. The far fog's and fog volumes' lamp cost (the review's SHOULD
7) is not in this report (no fog in the town); the stand-alone march bench (51b.0, 51b.1) is the only fog number.
Medium and high: unverified on target hardware.
**The read** (a fresh agent, the pack's `read.md`): 86 as before, 9 changed as expected (E10 the body's box and the
Inspector's lattice line, E6/E12/E16/E20/E27/E31 two more Problems lines from the two new bench runs' camera
behaviours, L33's eye above the waves, E11's gizmo hovered, E20 D1204), 3 new ids that hold (L67, L68, E32), 1
changed for the worse, L54 (the fires' lights missing, the ground black). **L54 after the read** (an agent, read only):
not caused by 51b. A retake alone at 3b990b06 from a clean build lit the ground warm with 8 lights (5 packed), opened;
phase 50's run logged the same 5 / 2 counts on a lit picture: the bench fire's one-particle light blinks off on some
frames (the age grows in float32, a birth is refused while the one slot is full): D1256 (open, the engine's effects;
not this phase's). Every call site 1cf0f964 changed was read again and keeps its result. The read's L54 verdict was
set to "as before" with the lead's note.
