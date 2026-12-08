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

## 8. Progress

| Item | Status |
|---|---|
| 51b.0 | not started |
| 51b.1 | not started |
| 51b.2 | not started |
| 51b.3 | not started |
| 51b.4 | not started |
| 51b.5 | not started |
| 51b close | not started |

## 9. Results
