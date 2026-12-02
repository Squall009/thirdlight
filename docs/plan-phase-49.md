# Plan — phase 49: fluids (water first, lava and the rest by material)

**Status: APPROVED 2026-11-30 by the owner with one change: question 2 split into a sea and a separate water table
(W3, W3b); the other four defaults and W1, W2, W4–W7 as written. Nothing is built.** Branch: `main` (work in the worktree `~/projects/thirdlight-p45` on a short branch per sub-phase, merged and
deployed at each sub-phase's close, so production's `dist/` is never built under the running service). Start commit:
the commit that records the approval. Next free D-number: D879.

The roadmap's line (owner, 2026-11-12): "**49 Water**: the liquid derive, surface shader, flow, falls, queries and
buoyancy; far-node side channels." The owner widened it on 2026-11-30, after the merge:

> The goal is beautiful drop-in fluids into any game, and water is the most prevalent, but we need to have material
> tie-in for fluid so we can build lava flows and things like that. It means we need a way for custom shaders to know
> the direction of flow somehow.

and asked for: underwater camera effects; the force interaction field making ripples and splashes; wind zones driving
wave movement and direction; a realistic shader with optional caustics; **water generated at run time as a tick
cycle**; the current plain liquid derive replaced rather than kept beside the new one; and **every default
overridable per fluid** ("many would need overrides for artistic freedom"). He took all of the lead's additions: sea
level per world, flow as a derived field with overrides that reach the material graph, shorelines (foam, lapping, wet
banks, colour by depth), one wave function shared by drawing and physics, swimming and buoyancy, splash, wake and
mist, the underwater set (waterline split, Snell's window, shafts, tinted fog, muffled audio, caustics), ambient water
sound, fluid presets with a moving Scene-view preview, and tier settings for the Iris Xe.

What the records hand to 49, and this plan does not reopen:
- Water is liquid-role voxels; fog is the gas role; both are media and read as air by every derived output but their
  own part (F7, 47a.9; G-entries, 47b). Voxels are the single source of truth: nothing keeps a second authored copy
  of a fluid's cells (2026-11-12).
- Bodies of water regenerate in the editor when the ground in their reach is edited ("the foundation a later water
  simulation draws from", 2026-11-12). The plain liquid look was "drawn near only until 49" (2026-11-20).
- Lighting is revisited as a whole after the merge; the pictures are a baseline for deviation (2026-11-27). A fluid
  that glows feeds the light volume through the existing emissive rule (2026-11-17); nothing else of the light volume
  changes here.
- The demo project runs beside 49 (owner, 2026-11-30); 49 does not wait for it, and its pictures use the bench worlds.
- Plan 45 §8's smooth-mesher surface and cellular settle are superseded (2026-11-12); this plan's settle is a new,
  bounded design on the level fill, not that one.

## 1. Where things stand (read 2026-11-30 at 78dc91a0; the survey in `~/.cache/thirdlight-phase49/survey.md`)

**The data.** Liquid is role 2 (`role-rows.ts:107`): open, a medium, its shape bits the fill level (15 a full cell),
wetness allowed. A liquid-only change feeds the liquid part alone (`changeFeeds`, `record.ts:383`); a wetness change
feeds `shader` only, so a wet liquid cell reaches nothing the liquid draw reads. The **liquid part**
(`derived-liquid.ts`, 244 lines) is merged quads of liquid faces against open space, exact to the fill level, each
quad only a face, a material and a box: no depth, flow, shore distance or per-vertex data; sides against air are
drawn (a removed bank shows a wall of water). The one derived depth today is the surface fields' `waterTop`,
`waterDepth`, `waterMaterial` (`surface-fields.ts:39`).

**The look.** `voxel-liquid-draw.ts` (172 lines) draws every liquid in one opaque standard material from the
material's far colour, roughness 0.35, no glow. It never reads the material's `shader`, params or graph, and no voxel
draw holds the material library, so wind, the interaction field and the material clock are out of its reach. The
`water` shader kind (`material-schema.ts:87`: colours, opacity, a scrolled normal map, Fresnel) and the pre-voxel
spline water mesh (`spline.ts` `mesh.kind 'water'` with `flow` and `foam`) draw mesh water only. **There is no
scene-colour copy** (refraction has nothing to read; `viewportDepthTexture` exists and the gas draw uses it). SSR runs
at medium and high for roughness ≤ 0.5 (`post-reflections.ts`); nothing has looked at it on voxel water.

**Bodies, rivers and exports.** Water bodies are records (`water-body.ts`: world, level, material, reach; the seed is
the object's position) whose liquid the backend writes with the pure, deterministic level fill (`level-fill.ts`;
its header already names "a later settle" as a caller). River splines write liquid down a bed
(`spline-writer.ts:302`) with no speed or flow field. **An export strips the `waterBody` record and spline `voxels`
sections** (`closure-voxel-worlds.ts:87`): a game knows liquid cells only, with no level, seed, river kind or flow.

**Run time.** A script's `ctx.voxels` edit goes through the same v4 edit commands on the simulation thread
(`voxel-world-host.ts:1068`), derives only the parts it feeds in the `voxelEditDerive` slice, and is saved as cells
(save v2, shape in the default mask). No liquid moves at run time; there is no frame slice for it. The material
profiles already carry `density` and `flowRate` for water (1000, 1) and lava (3100, 0.05), read by nothing
(`material-profiles.ts:86–89`).

**Fields, physics, effects, audio.** The interaction field (`interaction-field.ts`: 256² × 0.25 m round the camera,
velocity, pressure, height, recovery; WebGPU) is read only by foliage; it records no splash or impulse. Wind zones are
data with a deterministic CPU `windAt` (`wind.ts:316`) that nothing on the simulation thread calls; gusts are a GPU
noise texture made from CPU bytes. No buoyancy, drag or swim state exists; the 3D controller's only special state is
climbing (`character-moves.ts:13`). `PhysicsHit` has no medium. There is no `ctx.water`. The effects graph spawns from
script requests; no splash, wake or mist asset ships. Audio has buses with gain and panner only: **no filter node**.

**Far.** The mips keep a medium only where no body shares the parent cell (the town's ponds are gone at 2 m); far
bricks skip media; the far-node side channel (`voxel-engine.md` §6 row 3) does not exist. D782 (stale mips after a
liquid-only edit) and D783 (the backend far cache rebuilds liquid-only edits) stay open.

**Material and graph.** A voxel material's `voxel` part is a closed field list (`VOXEL_FIELDS`); a liquid has no
look fields of its own (gas has `voxel.gas`). The material graph has `wind`, `sceneDepth`, `time`, `layerWeights`
inputs and no flow, depth, shore, foam or ripple input; graph materials are mesh materials, and voxel looks never
compile a graph. Glow: a lava material's `emissive` reaches neither its own draw nor the light volume today (the
liquid draw takes no glow; liquid reads as air to the light derive).

**Pictures and worlds.** L26 (a town pond) and E3 (a water body) are the only water pictures; nothing shows water
from below, far, at night, a river, a fall or lava. Staging's town water is voxel id 5 with no material record (D855),
so a look driven by the material would draw it as a stand-in until the bench gives it one.

## 2. What exists at the end

A project makes a fluid by making a material whose voxel use is `liquid` and picking a preset (ocean, lake, river,
swamp, lava, acid); every field of the preset can be changed on the material's **Fluid card**, and a material may
name a graph that reads the fluid inputs (flow, depth, shore distance, foam, ripples, waves) to draw something the
presets do not. Water is placed as today (the Fill rail's water body, river splines, the brush) plus a world's **sea** (open water connected to
its edge) and **water table** (ground dug open below it fills), both optional. In the Scene view a fluid moves as it will in a game. In Play and exports:

- **The surface** is drawn by one fluid shader for voxel liquids and mesh water alike: colour by depth (absorption
  and scattering), refraction of what lies under it, reflections (SSR where the tier has it, the sky and environment
  elsewhere), normals and waves moving with the flow and the wind (wind zones set direction and strength), foam at
  shores, where flow is fast and where things move, waves lapping the banks, optional caustics on what lies under it,
  and glow for a glowing fluid (lava lights its surroundings through the light volume).
- **Flow** is a derived field: rivers and flow guides give direction, falls and the slope of a moving surface give
  speed, still bodies rest. Shaders read it; the simulation moves floating things along it.
- **Fluids move at run time**: a game that digs a channel watches the water run into it, a breached lake drains, lava
  creeps by its own viscosity, a spring or the sea refills; the settle runs in bounded ticks, deterministically, and
  what it changes is saved as cells.
- **Things float and swim**: bodies float or sink by density against the fluid's and are dragged along the flow; a
  character controller swims when it is deep enough; `ctx.water` answers depth, surface height (with the same waves
  that are drawn), flow and the fluid at a point; scripts hear things entering and leaving a fluid.
- **Motion in the water**: the interaction field drives a ripple field round the camera (ripples from walkers and
  moving bodies, rings from splashes), splashes and wakes are effects, falls throw mist.
- **Under the surface**: the camera in a fluid sees through its underwater fog and tint, light shafts and caustics;
  the waterline splits the view cleanly where the camera crosses the surface; looking up shows Snell's window; sound
  is muffled by the fluid's filter. Water sounds itself: ambience at falls, rivers and shores, placed from the fluid.
- **Far**: lakes, rivers and the sea are drawn past the detail ring from a far liquid channel, and the sea reaches the
  horizon.
- **Tiers**: caustics, refraction, reflection, the ripple field and the underwater shafts are tier settings; the low
  tier on the Iris Xe keeps a cheap look.

The plain liquid look, its derive and the `water` shader's separate mesh path are gone; nothing is kept beside the
new path.

## 3. Scope

**In:** the items of §5, in two sub-phases (§10 q1): **49a** the fluid's data, flow, settle, physics and queries;
**49b** its look, ripples, underwater, far and editor.

**Out, with where it goes:**
- Fog's look, the slab march and lit fog: phase 51 (it reuses 49's far channel and underwater pass where they fit).
- Fluid mixing and reactions (lava meeting water making stone), temperature, damage, burning: a game's behaviour on
  `ctx.water` and `ctx.voxels`, or a later engine phase if a generic rule is wanted; noted for after 49.
- Smoothed (marching) fluid surfaces: the surface is the cells' level, smoothed in the shader by waves and normals.
- Pressure-correct simulation (water rising through a U-bend), foam that persists and drifts as particles: not in 49.
- Boats and vehicles: buoyancy is a capability; a boat is a game's.
- The lighting revisit, D692, D808 and the rest of the lighting list (after the merge, as before).
- The draw rings phase owns fades between near and far water levels.

## 4. Format entries (for the owner's approval with this plan)

Each is add-only; a project without the new fields reads and draws as defaults say. Anything a builder finds it needs
beyond these is a stop.

| # | Entry | What changes |
|---|---|---|
| W1 | **The fluid block of a liquid material** | `voxel.fluid` on a material whose voxel use is `liquid` (beside `voxel.gas`), every field optional with an engine default, grouped: `look` (deep and shallow colour, absorption and scattering per metre, roughness, refraction strength, normal maps and their scale, glow use), `waves` (amplitude, wavelength, steepness, count, how much the wind turns and drives them), `flow` (speed scale, how far normals stretch with it, `flowRate` for the settle: today's material profile value by default), `foam` (shore width, speed threshold, interaction strength, a texture), `caustics` (on, strength, scale), `underwater` (fog colour, density, tint, how much sound is muffled), `sound` (an ambient set for still, flowing and falling), and `preset` (the name it started from, for the editor). A material may name a **graph** in place of the built-in look, which then reads the inputs of W2. The `water` shader kind stays a name: a mesh material with it draws with the fluid shader, its old params read as the fluid block's defaults (`color` → deep colour, `shallowColor`, `opacity`, `normalScale`, `flow`, `waveScale`, `fresnel`). |
| W2 | **A `fluid` input node in the material graph** | Outputs: flow direction (world xz) and speed, depth under the surface, distance to the shore, foam, ripple height and normal, wave height and normal, whether the pixel is seen from below. Add-only to the graph kinds; a graph that uses it on a non-fluid draw reads zeros. |
| W3 | **A sea per world (optional)** | `voxelWorld.sea { level, material }` (shipped in `scene.json`): the sea is the open water connected to the world's edge below its level: open cells below the level reached from the world's boundary through open cells below the level. The backend finds them by a flood over columns from the edge when the ground changes and keeps the result as a **sea mask** per world (a bit a 2 m column, with the cells of a mixed column read by the column rule; stored beside the far cache under `voxels/<world>/`, rebuilt from voxels, shipped in exports), and the sea's cells are composed where chunks are read (as the prop overlay is), never written as region files. A basin below sea level that the sea surrounds stays dry (a polder, a dry valley behind a ridge); a breach that connects it lets the settle fill it from the sea, a source. |
| W3b | **A water table per world (optional)** | `voxelWorld.waterTable { level, material }` (shipped in `scene.json`): a cell that the world as shipped holds as ground and a dig opens below the level fills with that liquid (seeps in, through the settle, from the table as a source). Open cells of the world as authored (a dry lake bed, a cave, a dug pit in the editor) stay dry: the table acts on run-time digs, and in the editor only on strokes made while its preview switch is on (default off), so an author can dig dry basins below it. Independent of the sea: a world may have either, both at different levels, or neither. |
| W4 | **Flow guides** | A spline section `flow { speed, width, falloff }`: the fluid along the curve flows its way at that speed, blending out over `falloff`. River splines take one by default. Shipped in exports. The world mode's Flow rail draws one by a drag. |
| W5 | **Fluid records ship** | Exports keep the `waterBody` record (level, seed, reach, material) and a spline's `voxels.kind` and `flow`, so a game's settle and sounds know them. A water body gains `source` (bool, default false: a body is finite and drains when breached; a source refills to its level, as a spring or a lake fed from outside). |
| W6 | **Run-time settle state** | Nothing new in saves: the settle's state is its cells, saved as today; its active set is rebuilt from the saved changes and the shipped records at load. |
| W7 | **A far liquid channel** | `far.json` format 3 → 4: each far node gains a side channel of the liquid surface over its columns (height and material, 2 bytes a 2 m column where liquid is the top), built with the node and shipped as the cache is; a liquid-only change rebuilds only the channel of its nodes (closes D782 and D783's waste). |

Derived, not format (defaults, owner to confirm): the new liquid part's layout and a derived version step; a new
`DERIVED_PART` bit if the flow needs its own (the mask grows to 8 bits); the bank wetness that bodies, rivers and the
settle write (wetness is stored already; a body's write changes what it writes, in the same undo step).

## 5. Items (the contract; status goes in §6)

Order inside an item: schema and commands, then runtime, adapter and host, then editor, exporter, tests, docs.

### 49a — the fluid's data, flow, settle, physics and queries

| Item | Builds | Proven by |
|---|---|---|
| 49a.0 | **Opening.** The three.js release check and its assessment. D855 fixed (`freeVoxelId` never hands out an id world cells hold), and the bench worlds' water given a material record (the town, the hilly lake, the caves' pools), so later pictures draw a real fluid. The pictures' baseline taken for the new water cameras (§7) before anything changes. | unit on `freeVoxelId` over a world holding unrecorded ids; the new cameras' baseline pack opened and read |
| 49a.1 | **Formats W1–W7 in the schema**: validation, canonical form, the descriptors, commands (`setMaterial` with a fluid block, a spline `flow` section, `voxelWorld.sea`, `voxelWorld.waterTable`, a body's `source`), the export contract (W5), the far cache format step (W7: the reader and writer, nothing built into it yet), the spec text in `voxel-format-spec.md`, `voxel-render-spec.md`, `format-versions.md`; the `water` shader's params read as the fluid block's defaults. | unit, over HTTP in Node: each field set, read back, refused out of range; a project without them unchanged byte for byte; an export holds the records W5 names and none of the authoring-only ones |
| 49a.2 | **The fluid derive** (replaces the liquid part): surfaces where a liquid meets open space above it, per vertex the depth to the bed, the distance to the shore (capped) and the flow; sides only where a fluid stands against air it can be seen from (a fall's face, a cut bank), bottoms only where seen from below; the sea composed from W3's mask; the backend's sea mask built and rebuilt with the ground (W3); the eye-in-liquid test's data (as the gas part's runs). Its bytes and merge shared with the gas part where they are now (`derived-medium.ts`). The old quad layout removed. | unit on real worlds (the town's ponds, the hilly lake, the caves' pools, a fall cut into a slope, the sea at a shore): faces, depths and shore distances against a reference read of the cells; a removed bank shows no wall; same bytes in any chunk order and in a worker |
| 49a.3 | **Flow**: one function (`@thirdlight/voxel`) from the cells and the records: flow guides and river splines give direction and speed along them, falls (a fluid cell over an open one at an edge) give a fall point and a downward speed, a surface that is not level (a settling body) flows downhill by its slope, a still body rests; written per vertex by 49a.2 and answerable at a point. Bank wetness: bodies, rivers and the settle write the cells over a shore wet, fading with height (one undo step with the body's write). | unit: a river's flow follows its curve; a still lake reads zero; a fall gives its point; a guide over a lake turns it; the same answer on the page, a worker and the simulation thread |
| 49a.4 | **The settle tick**: a deterministic cellular settle on the simulation thread in a new frame slice (`fluidSettle`, a row of every tier's table): an active set of cells (any edit touching a fluid or the cells beside one, a breached body, a source below its level, the sea at an opened cave), each tick moving fill down first, then sideways toward lower neighbours by the fluid's `flowRate` (lava slow, water fast), bounded by cells a tick, sleeping when nothing moves; sources refill to their level, the sea is a source at its level, and a cell dug open below the water table (W3b) seeps full from the table; written through the same edit path as `ctx.voxels` (the overlay, the liquid part's narrow feed), so a settled lake is saved as cells. In the editor's Play it runs the same; the editor's bodies still regenerate exactly when their ground is edited. D782 (mips refreshed by a liquid-only edit) and D783 (no whole-chunk far rebuild for one) closed here or in 49b.4 with W7. | unit with real worlds and the real streamer: a dug channel off a lake fills to the lake's level and the lake drops by the volume moved; a source refills; lava at its rate moves less than water in the same ticks; two runs give the same cells (determinism); a save mid-settle restored settles to the same cells; the tick's cell bound holds on a breached lake of the town (counts, never times) |
| 49a.5 | **Waves**: one wave function (a small sum of directional waves from the fluid's `waves` block, turned and driven by the wind at the point: `windAt` with the gust term made from the same noise bytes as the GPU's) in `@thirdlight/voxel` or project-model, used by the simulation and ported to TSL in 49b.1 with a parity test there. | unit: deterministic, a still fluid with no wind is flat, the wind's direction turns the waves; the CPU answer at sample points recorded for 49b.1's parity test |
| 49a.6 | **Queries, physics and swimming**: `ctx.water.at(point)` (in a fluid, its material, depth, surface height with waves, flow), `ctx.water.raycast` (or a medium on `PhysicsHit`), events when a body or character enters or leaves a fluid; buoyancy and drag for dynamic bodies (sample points from the collider, density from the material profile against the fluid's, drag along the flow); a swim state of the 3D character controller (deep enough by a share of its height: swim moves, float at the surface, climb out at a bank), its numbers data on the controller with engine defaults; the 2D plane the same. | unit with the real physics port: a box of wood floats and settles at its density's depth, a stone box sinks; a floating body drifts along a river's flow; a character walking into a lake swims and climbs out; the events fire once each way; the 2D plane alike |
| 49a.7 | **Close of 49a**: review, fixes, the phase run, the read, the acceptance page (at most five questions), merged into `main` and deployed on the owner's word. | as every close |

### 49b — the look, motion, underwater, far and editor

| Item | Builds | Proven by |
|---|---|---|
| 49b.0 | **The fluid shader** (TSL, one for voxel fluids and mesh water): the liquid draws get the material library (its clock, wind, interaction field) and draw transparent, sorted with the other transparent draws, depth-tested; colour by depth (absorption and scattering from the scene depth under the surface), refraction (a scene-colour copy made before transparent draws, at the tier's resolution), reflections (SSR where the tier has it, else sky and environment), normal maps moved by the flow (two phases), waves in the vertex stage from 49a.5's function (the parity test against its CPU answers), foam (shore distance, flow speed), lapping at shores, glow (emissive into its own colour, and liquid cells with glow handed to the light volume's emitters by the existing rule); a graph in place of the built-in look reads W2's inputs. The old plain look removed. | unit: the parity test of the waves; the program compiled for the built-in look and for a graph using every W2 output; a pixel-free test that a lava material's glow reaches the volume's emitter list; pictures (§7) opened and read |
| 49b.1 | **Ripples, splashes, wakes, mist**: a ripple field (a damped wave equation in compute on a `CameraWindow`, the interaction field's movers and pressure as its input) read by the fluid shader's height and normals; a splash stamp (a ring) when anything enters a fluid fast, from 49a.6's events; splash and wake effect assets and fall mist as effects graph assets shipped in the Basic Kit, spawned by the engine from the events, the flow and the fall points (each one a setting a fluid's block can turn off or replace). | unit: the ripple compute against its CPU reference on a step; a splash event spawns its effect once; pictures with a moving walker (Play) opened and read (motion unverified: a still picture) |
| 49b.2 | **Underwater**: the eye in a fluid (49a.2's data, as the gas eye), an underwater pass in the post chain where the fog volumes sit (the fluid's fog, tint, absorption with distance, light shafts from the sun in screen space, caustics on what is seen), the waterline split where the near plane crosses the surface (the wave function's height across the screen), Snell's window and total internal reflection on the surface seen from below; caustics above the floor of shallow water too, as a term in the voxel surface and model shaders under a fluid column (tier setting); audio's first filter: a low-pass on the sfx and voice buses by the fluid's muffle while the listener is in it; ambient water sound placed from the fluid (falls, flowing surfaces, shores near the listener, pooled, from the fluid's sound set). | unit: the eye test on real chunks; the filter node's settings by state; the ambient placement from a world's flow and falls (counts); pictures under water, at the waterline and looking up opened and read; sound unverified (the owner listens) |
| 49b.3 | **Far fluids**: W7's channel built with each far node, drawn by the far shade as a fluid surface (its colour, a cheap normal, reflections of the sky) over the far ground; the sea drawn to the horizon at its level where the far ground is under it; a liquid-only change rebuilds only its nodes' channel. | unit: the channel's bytes on the hilly lake and the town's sea test; a liquid-only edit rebuilds the channel and not the bricks; pictures of the lake and the sea from far opened and read |
| 49b.4 | **The editor**: the Fluid card in the material Inspector (preset picker, every W1 field, the graph pick), "Make a water material" opening on the preset list; the Scene view animating fluids with wind held (as the `water` shader does today) and running the settle only in Play; the world mode's Flow rail (draw a flow guide, flow arrows over the surface), the sea level field with a plane handle; a body's `source`. Presets as data in project-model (ocean, lake, river, swamp, lava, acid), each a full W1 block. | unit on the session state and commands of each control (the real backend over HTTP); pictures of the card and the Flow rail opened and read; real-pointer gestures named as unverified where proven by a fake pick |
| 49b.5 | **Tiers, budgets, docs and MCP**: per-tier fluid settings in the lighting tier table (refraction resolution, reflections, caustics, ripple field size, wave count, shafts) with the low tier's cheap set; budget rows (the ripple field, the scene-colour copy, the settle's cells a tick); the manual's fluids pages in the voxel chapter (making a fluid, presets, flow, sea, settle, swimming and buoyancy, `ctx.water`, underwater, custom fluid graphs with a lava example), the generated reference, `tool-docs.ts`, `skills/thirdlight`; `voxel-engine.md` (§2, §3, §6 rows 1, 3, 4, 5). | the docs check; the manual chapter test; the perf report beside 49a's |
| 49b.6 | **Close of 49b**: review, fixes, the phase run, the read, the acceptance page, merged and deployed on the owner's word. | as every close |

## 6. Progress

| Item | Status |
|---|---|
| 49a.0 | done 2026-11-30: three.js 0.187.0 is the newest. D855 fixed (free ids skip ids world cells hold; 98f1d304). Water id 5 recorded (`voxel-water`) on the bench and staging. Water cameras L29–L36 and E16 (bench-water.ts) and their baseline taken and read; D900 opened (black sky at the west edge). Check green. Results §9 |
| 49a.1 | done 2026-11-30: W1 fluid block, W2 fluid node (zeros), W3/W3b sea and water table, W4 flow guides, W5 records shipped (water body, river kind and flow), W7 far format 4 (liquid channel) and the sea mask's bytes, stroke command v5 (water-table preview); specs and reference. Over HTTP: set, read back, refused, old records byte for byte, export. Results §9 |
| 49a.2 | done 2026-11-30: liquid part (derived v38: tops, sides where it pours, bottoms, vertex depth and shore, runs); the sea (W3): mask flooded and rebuilt with the ground, composed by the far build, the page and exports (a worker job); a sea set again builds only its columns' chunks, named on the feed with a breach's; `BENCH_SEA`. Over HTTP and an export. Pictures: the sea in L35. §9 |
| 49a.3 | done 2026-11-30: flow (voxel `water/flow.ts`): guides along their curve, a moving surface downhill, falls out and down, still 0; per vertex (derived v39), at a point and over a box (host `flowAt`, `fallsIn`), equal in workers, page and host; guides from scenes and materials, cut per chunk. Wet banks by bodies and rivers (7 to 1 over 1 m), undo exact. Results §9 |
| 49a.4 | done 2026-11-30: the settle (voxel `water/settle.ts`): an active set ticked in key order at 20 Hz of game time, ≤2,048 cells moving a tick; sources (sea, `source` bodies, rivers, the table's seep), down, sideways by flow rate, a level search; written a chunk a write through the overlay; the editor's table preview fills its stroke. D782/D783 to 49b. Results §9 |
| 49a.5 | done 2026-12-01: waves (project-model `fluid-waves.ts`: a Gerstner sum of W1 `waves`, turned and driven by the wind, flat with none); the gust pattern moved to project-model `wind-gust.ts` (bytes, the GPU's read, scroll; the renderer imports it); runtime `WaveWind`, `RuntimeVoxels.wavesAt`; parity fixture `tests/fixtures/fluid-waves/`. Results §9 |
| 49a.6 | done 2026-12-01: `ctx.water` (`at`: in-fluid, surface with waves, level, depth, bed, flow, density; `raycast`; `events()` and owners' `ctx.events`), swimming (optional `swimDepth`, `swimFloat`, `swimSpeed`, `swimClimbOut`; both profiles, free and on a plane; climbs out), the scene's wind to the waves. Buoyancy: owner stop (no dynamic bodies, §8). Results §9 |
| 49a.7 | closed 2026-12-01: review (D901–D911), fixes, phase run at f1be8605 RED (relief: main's D829, D912 fixed; E12: D865, retaken; L34 lit, retaken; L3 lighting), check on 801d8791 green, picture read (none worse), acceptance-49a (5 q) on the review page. Buoyancy an owner stop. Merge and deploy wait for the owner. §9 |
| 49b.0 | done 2026-12-01: fluid-shader.ts, one TSL program for voxel liquid and mesh water (installWaterNodes and the plain look gone): waves from the one generic sum (TSL equals waveAt bit for bit on the CPU), depth colour, refraction (none at low), flow-dragged normals, foam, glow; graphs read W2; lava's cells reach the volume's emitters. D911 narrowed, D913 fixed. §9 |
| 49b.1 | done 2026-12-01: ripple field (`fluid-ripples.ts`: a damped wave step a frame on a `CameraWindow`, the interaction field's movers and splash rings), read by the fluid shader's normals and the graph's ripple outputs; splash, wake and mist as Basic Kit effects (`FLUID_EFFECTS`) the runtime plays (`fluid-effects.ts`). Per-fluid off/replace: owner stop. D914 fixed. §9 |
| 49b.2 | done 2026-12-01: eye in a fluid (`liquidEyeIn` over the chunks' runs), underwater pass after the fog volumes (`fluid-underwater.ts`: waterline from the waves' height, tint, fog, caustics, shafts at medium/high), Snell's window and mirror from below, sfx/voice low-pass by muffle, ambient loops from falls, flow, shores (8, pooled). Shallow caustics cut. §9 |
| 49b.3 | done 2026-12-01: the far liquid channel (W7) built with the far nodes from the chunks they read, alone after a liquid-only change (no node, no brick: D783 fixed, D782 narrowed to gas); far water drawn from it (`voxel-far-liquid.ts`: flat lit quads in the fluid's colour, sky reflected, fogged), hidden where level 0 draws. Sea horizon cut. D916 opened. §9 |
| 49b.4 | done 2026-12-01: Fluid card (presets ocean…acid as full blocks in project-model, every W1 field, the look's graph), Make a water material on the presets; Flow rail (a guide by a drag, arrows from `flowArrowsIn`); sea and table fields with rings, Source, the Sculpt table preview (D910 fixed); fluids move in the Scene view, its settle signal ignores them. E17, E18. §9 |
| 49b.5 | done 2026-12-01: the tier table's `fluid` row (refraction, caustics, shafts, ripple 128/256/512², wave rows 4/8/8; low: no copy, no shafts), the constants moved in; memory rows `fluidRipples`, `sceneColour`; the settle's one bound named per tier; manual Fluids and Fluids in a game, tool docs, skill, voxel-engine. Perf at low: GPU frame 24.3 ms (48: 12.3), fluid share not separable. §9 |
| 49b.6 | closed 2026-12-02: review, fixes A–C, phase run at 2423ac76 RED (far-world stale test, fixed f1428ccb; read found D924/D925/D926, fixed and retaken), check on 3d547f77 green, acceptance-49b (5 q) on the review page with 49a. Accepted and merged 2026-12-02. §9 |

## 7. How this phase is run

- **Tests** (`AGENTS.md` "Tests and the gate"): unit tests at each item's boundary, on real worlds, real workers and the
  real physics port; no new browser test; no pixel or timing bound. Determinism is proven by equal cells, never by
  time.
- **Test time: about 75 min a sub-phase**: a check per item (seven in 49a, six in 49b) and one phase run at each
  close; generators, build and lint by hand before each check.
- **Pictures** (with the existing set, a baseline for deviation): 49a.0 adds the water cameras and takes their
  baseline: a lake close at noon (surface, shore, depth), a river with its flow, a fall cut into a slope, the camera
  under a lake looking up, the camera at the waterline, lava at night beside a house, the sea from a shore and from
  far, and a walker wading (Play). Each item that changes them retakes them; 49b's close reads them against 49a's.
  Motion is never judged from a still picture: say "unverified" and the owner looks in the editor.
- **Performance is recorded, never a gate**: the phase run's report beside the previous; the settle's cells a tick and
  the shader's pass shares named per tier; medium and high unverified on target hardware.
- **Agents**: one at a time, in the foreground, with a written brief (`voxel-agent-brief.md`'s "49" section), a
  `progress.txt` in `~/.cache/thirdlight-phase49/work/<item>/`, each green part committed and pushed at once. 48's
  lesson: a large item commits at a green build and hands off early.
- **Where**: the worktree `~/projects/thirdlight-p45` on branch `phase-49a` (then `phase-49b`) from `main`; merged into
  `main` and deployed at each close on the owner's word (`main`'s checkout is production's build).
- **No scope is added in the phase.** What comes up is a line under the roadmap's "noted for after".
- **Estimate**: 49a 30–45 hours of agent time (49a.2 and 49a.4 the largest), 49b 35–50 hours (49b.0 and 49b.2).
  **The uncertain parts**: the settle's cost on a breached town lake within its slice; refraction and transparency
  with TAAU (D362 smears blended draws for a frame); the wave function's CPU and GPU parity; caustics on the Iris Xe.
- **If a sub-phase runs long, cut in this order** (each a logged decision): caustics above the floor of shallow
  water (kept under water); Snell's window; ambient sound placement; the sea's horizon past the far nodes. The settle,
  flow, the shader, physics, underwater fog and the Fluid card are not cut.

## 8. Decision log

- **2026-11-30 — defaults chosen in this plan, owner to confirm** (lead, drafting):
  1. **One fluid look for voxel and mesh water**: the `water` shader kind and the spline water mesh draw with the same
     shader, so nothing old stays beside it.
  2. **The surface is the cells' level**, shaped by waves and normals in the shader; no smooth mesher (superseded
     2026-11-12).
  3. **The settle is cellular and bounded**, on the level fill's rules, deterministic, its state only cells (W6), in
     its own frame slice; the editor keeps exact body regeneration and runs the settle in Play only.
  4. **Bodies are finite unless marked `source`**; the sea is a source.
  5. **Flow overrides are flow guides** (a spline section drawn with a rail), not per-cell painted flow: editable,
     small, shipped, and a river already is one.
  6. **The sea's cells are composed, never stored** (W3): only its 2 m column mask is kept, so an ocean costs no region
     files. **Owner, 2026-11-30**: the sea and the water table are separate and both optional; the sea is what is
     connected to the world's edge (dry ground below sea level surrounded by ocean stays dry), the table fills only
     ground dug open below its level (dry lake beds stay dry).
  7. **Wet banks are written** by bodies, rivers and the settle (stored wetness, no format change), so the ground's
     look and the dressing rules see them.
  8. **Effects and sounds are engine defaults a fluid can turn off or replace**: splash, wake and mist assets and the
     ambient sets ship in the Basic Kit.
  9. **Lava's glow uses the existing emissive rule**; no new lighting path.
  10. **Two sub-phases with a stop between** (§10 q1), each merged and deployed at its close.
- **2026-11-30 — 49a lead, defaults chosen, owner to confirm**:
  1. 49a's D-rows use D900–D949, reserved on the branch (main continues from D879, so the two cannot meet before the
     merge); the brief's section for 49a's agents is "49a" in `voxel-agent-brief.md`.
- **2026-11-30 — 49a.0, defaults chosen, owner to confirm**:
  1. **D855's free id**: a new voxel material skips every id the cells of the project's worlds hold (the world grid's
     and every structure grid's region palettes, read with the plant tiles' palette reader, held by file); the backend
     uses it for a model's first stamp materials and answers it at `GET …/projects/<id>/voxel-ids` (a read, nothing
     stored), which the editor's Make a water/mist/ground material and the voxel use picker read. Prop overlays and
     the undo store's old cells are not read.
  2. **The bench worlds' water record**: voxel id 5 (the town's ponds, the hilly world's lakes, the caves' pools: one
     id) is a plain liquid `voxel-water` in `#2a5fc0`, the colour the editor's "Make a water material" gives; set by
     `run.mjs textures` (`--water` alone) and on staging's project by that command.
  3. **The water cameras' places**, all on the 8 km world `far` (the picture set's world): the lake is a bowl dug on
     the flat ground east of the town (x 150–200 m) with a water body 0.5 m under its rim; the river a river spline on
     the flat ground south of it; the fall a river spline laid down the slope's steep face at x 780–900 m (about
     0.8 m a metre: a cascade of steps, the steepest face near the town); the lava a flood of a bench liquid with an
     emissive colour in a trench beside the reference house; the sea's place the valley whose floor (15–22 m) runs out
     of the world at its west edge (z 2,660–2,780 m), framed from its side and from 660 m off, a sea level of 24 m
     noted for 49a.1 (`BENCH_SEA`; nothing dug); the walker a box with the 3D character controller in the lake's west
     shallows (about 0.6 m deep) under a follow camera, ids L29–L36 and E16.

- **2026-11-30 — 49a.1, defaults chosen, owner to confirm**:
  1. **W1's fields**: §4's groups with these fields beyond its words, each to hold a `water` shader param it names as
     read: `look.fresnel` (its `fresnel`), `look.normalTiling` (its `waveScale`, repeats a metre) and `flow.drift`
     (its constant `flow` scroll); its `opacity` reads as `look.absorption` = −ln(1 − opacity). `look.glow` is a
     boolean (default on: a material's emissive is its glow). Ranges generous and physical (render spec §1).
  2. **W1's graph** is the material's own `graph` field (a material may already hold one beside its voxel part); the
     fluid block names none.
  3. **The defaults** shared with the `water` shader kind are its params' defaults (deep `#1d5f8a`, shallow
     `#4fb3c9`, roughness 0.1, normal 0.6 and 2 repeats, Fresnel 3); the rest in `FLUID_DEFAULTS` with their reasons
     (absorption 0.15/m, waves 5 cm × 4 m × 4, caustics on, foam width the spline water's 1.5 m, underwater 0.1/m).
  4. **The sea and water table's material** must be a liquid material of the project: a scene reference rule
     (`reference_missing` / `field_value` at `…/voxelWorld/sea/material`), checked as a decal's material is; level within
     ±16,384 m (the cell bounds).
  5. **The sea mask's place**: `sea.bin` in the world's far cache folder (`cache/voxel-far/<world>/`, where every
     derived per-world file lives; the plan's "under `voxels/<world>/`" read as the world's far route), listed with
     the cache's files and shipped in the catalog row's `far.files` (no new catalog key). Its header carries the world
     revision it was built at.
  6. **W3b's preview** is the stroke command's version 5, an optional `waterTable: true` on brush, fill, stamp, dig and
     copy (refused on set and flood); the build writes version 5.
  7. **W5's spline**: the shipped `voxels` section keeps `kind` and `material` (the section's schema requires the
     material, and the runtime validates the scene; a river's material is its liquid), the rest stripped.
  8. **W7's channel**: a per-node palette of liquids and two bytes a column (height in eighths of the node's cell, the
     palette index), in `Q<level>/` region files beside `L` and `B`; a format-3 cache stays current (no rebuild forced).
  9. **The river start's flow guide** is `flow: {}` (every field the engine's default), so the editor imports no
     project-model value it may not.

- **2026-11-30 — 49a.2, defaults chosen, owner to confirm**:
  1. **The liquid part reads within the derive's own pad** (3 cells, the world rules' job radius): a vertex's depth
     and shore distance are capped at 1.5 m (45 fill steps; 48 sixteenths of a cell). The surface fields' 8 m cap
     (`SURFACE_DISTANCE_CAP_M`) would need a 16-cell apron on every derive (about 4× the cells read); 49b.0's colour
     by depth reads the scene's depth under the surface, so the per-vertex depth serves foam, lapping and shallows.
  2. **The side rule**: a side toward an open neighbour only where the liquid pours (the first ground under the
     neighbour lies lower than the first under the liquid, within 3 cells); toward a lower liquid the step; never
     toward ground under the surface. A bank dug away to the bed shows no wall; dug deeper, the edge is a fall's lip.
     Bottoms only over open space (never over a lake bed's partial ground).
  3. **The vertex layout**: 6 bytes (depth u16 in fill steps, shore u8 in sixteenths of a cell, flow x, y, z i8 in
     eighths of a metre a second, all 0 until 49a.3); tops and bottoms merge only where a cell's four corners agree,
     sides a quad a cell face. Derived v38; no 8th `DERIVED_PART` bit (flow lives in the liquid part's vertices).
  4. **The eye-in-liquid data**: the liquid's runs in the media's run format (moved to `derived-medium.ts`, the gas
     part reads the same), the value the top cell's fill; `liquidEyeAt`.
  5. **The sea's column rule**: a 2 m column is open where any of its cell columns holds air in the sea's surface row;
     the sea is the open columns reached from the mask box's edge four ways; in a sea column an air cell below the
     level is the sea's only where its 0.5 m cell column is air from it up to the level (W3 as approved: a cave sealed
     under the sea bed stays dry until a dig opens it; corrected by the lead, 2026-11-30, from "every air cell"), the
     surface cell filled to the level; a reader composes a chunk with the openness of the chunks over it. The world's
     edge shows the sea's side where nothing lies past it.
  6. **The export composes in its voxel workers** (the third agent): the sea job beside the stream jobs, the column's
     reads and its part of the mask sent, raw codec bytes back; the sea passed to the ports' `open` from the world's
     component (no field stored: the ports' call gains an argument).
  7. **A sea set again moves the world's revision** with no cell written (`seaChanged`), so an open view applies its
     chunks in place as the next revision; the scene's undo sets it back the same way.

- **2026-11-30 — 49a.3, defaults chosen, owner to confirm**:
  1. **The flow's numbers** (`water/flow.ts`, each defined once there): a guide moves the fluid within 4 m above or
     below its curve (`FLOW_GUIDE_DEPTH_M`), its weight 1 inside its half width and fading linearly over its falloff;
     overlapping guides add; a surface's slope flows 4 m/s for a slope of one (`FLOW_SLOPE_MS`), only for the share no
     guide covers; a fall leaves its lip at 0.5 m/s out and down (`FALL_LIP_MS`) and gathers speed as a free fall;
     a fall point's height is looked for 64 cells (32 m) down. The liquid's `flow.speedScale` scales all of it.
  2. **A river spline is a guide by default** (no `flow` section: speed 1 m/s, the spline's width, falloff 4 m), so
     rivers written before 49a.1's `flow: {}` flow too.
  3. **Where flow is said**: a top's or bottom's corner carries the surface's flow (y 0); a side the fall's; a point
     reads its surface cell's four corners blended (`liquidFlowAt`), so it equals the drawn vertices. Fall points are
     answered over a box from the cells (`fallPointsIn`, the host's `fallsIn`), not stored in the liquid part: a run
     of surface cells along one side, in one row and material, whose neighbour's column has no ground as high.
  4. **The records' way to a derive** is the piece table's: the streamer holds the world's field (`StreamFlow`) and
     hands each job the guides' segments that reach its chunk (within half width and falloff); a guide's change
     derives again the liquid part of the resident chunks holding liquid within its band, a liquid's scale those
     holding it. The runtime gives every loaded world the loaded scenes' guides; the Scene view's page sends the open
     scenes' guides to its worker. Derived v39 (the layout is v38's).
  5. **The bank's band**: a cell whose floor stands h metres over the waterline takes wetness 7 − round(6h) under
     1 m (`bankWetness`: 7, 7, 4 up a wall whose waterline lies on a cell face); a body's bank is the ground beside
     its surface row's cells four ways, written in the body's step and dried where it no longer reaches; it takes
     the bank's wetness over any painted there. A river's (spline writer v2) is every column within a cell past its
     half width, from the course's height up. The shared course arithmetic of the writer and the guides moved to
     `structures/course.ts`.

- **2026-11-30 — 49a.4, defaults chosen, owner to confirm**:
  1. **The tick**: 20 ticks a second of game time on the fixed step (`SETTLE_TICK_HZ`, at most 4 a step), at most
     2,048 cells moving a tick and 8,192 looked at (`SETTLE_CELLS_PER_TICK`, `SETTLE_LOOKS_PER_TICK`), the rest carried
     in key order (row, z, x) from where the tick stopped. The `fluidSettle` slice (2 ms, every tier) is a reading: a
     tick over it is counted (`overSlice`), never cut, since a time cut would make the cells depend on the machine.
  2. **The moves**: down first (as much as the cell under takes); sideways only when nothing more goes down, toward
     neighbours two steps or more lower, a share of the difference each (at least one), the lowest first; a step off a
     neighbour searches its row's surface (1,024 cells, `SETTLE_LEVEL_SEARCH_CELLS`) for a place two steps lower (or
     one that falls) to give a step to, or two higher to take one from, so a surface rests within a step. A flow rate
     r moves sideways on the ticks where ⌊t·r⌋ grows (water every tick, lava every 20th; above 1 as 1). A cave under
     water fills to within a step of full in its top row (the air a ceiling traps; no pressure rule).
  3. **Sources** (a cell refills to a value): the sea's cells as composed (the base the streamer reads) below its
     level; a `source` body's shipped liquid within its reach and under its level; **a river's shipped liquid within
     a cell of its half width and 4 m of its course** (`SETTLE_RIVER_DEPTH_M`: the owner's q3 "a river's inflow");
     the water table: ground the world ships, open now, under the table's level, full (its row to the level).
  4. **What wakes**: a `ctx.voxels` edit's boxes (the liquid within a cell of them and the cells a source fills), a
     restore's changed cells with their neighbours, every cell beside one the settle changed, a sleeping cell's
     neighbour a step higher; a cell needing a cell of a chunk not resident is parked on that chunk and wakes when it
     arrives. Nothing at load (a world at rest stays as it is).
  5. **Wet banks**: the ground beside a surface a tick wrote takes `bankWetness` by its height over that surface,
     only ever wetter (never dried by the settle); wetness is not in the default saved fields, so a restore drops it.
  6. **The writes**: a tick is one change (`ctx.voxels.changes` reports it); its cells a write a chunk
     (`VoxelStreamer.editCells`, `writeCells` into the overlay, derived round that chunk's own cells by what changed).
  7. **The editor's table preview**: a stroke with `waterTable` on reads its boxes' ground under the table before the
     edit and fills what the edit left as air after the bodies follow it, before the fog, in the stroke's own step.
  8. **D782 and D783** stay open for 49b.3 and 49b.4 with W7's channel: the stream mips keep no liquid of their own to
     refresh cheaply (they drop media where a body shares the parent cell), and D783 is the backend far cache's.

- **2026-12-01 — 49a.5, defaults chosen, owner to confirm**:
  1. **The wave sum** (project-model `fluid-waves.ts`, render spec §1 *Waves*): Gerstner waves, up to 8 rows of a fixed
     table (`WAVE_SET`: turns ±1.25 rad round the main direction, lengths 1 … 0.23 of the wavelength, the height in
     the same share, so every wave is as steep; phases fixed), deep water's speed (ω = √(g k)); the horizontal reach
     s · min(a, 1/(N k)) so the sum never folds.
  2. **How the wind drives them**: height = amplitude × (strength with gusts)^`windDrive` (0: the wind does not change
     it; 1: in proportion; 2: its square); the main direction +x turned toward the wind's by `windTurn` (a vector
     blend, made unit). With the defaults (drive 1, the default breeze's 0.5 strength) a pond's 5 cm waves read about
     2.5 cm plus gusts; with no wind they are flat.
  3. **The gust pattern moved, not copied**: `makeWindNoise`, its layer shares and shifts, the flow period and the
     scroll (`WindScroll`) moved from three-adapter `wind-field.ts` to project-model `wind-gust.ts`; `windGust` is
     the GPU's `sample` as arithmetic. The waves read the **engine's** noise: a scene's own `wind.noise` texture
     stays the foliage's (the simulation cannot read a texture asset's pixels), so 49b's port samples the engine's.
  4. **The simulation's wind** (runtime `WaveWind`): the active scene's wind with the scripts' `setWind` shares
     (`EnvironmentDirector.windView`, the step's committed shares) blended over it, the loaded `windZone`s at their
     objects' world transforms, the step clock (step / hz). The scroll is ticked each step (the renderer's each
     frame): equal under a steady wind, each its own while a script's wind blends. The zones are read at the exact
     point (the renderer's map holds them at 4 m texel centres).
  5. **A world point's height** (`waveHeightAt`): three fixed steps back from the moved surface to the still point
     (within millimetres of a 4.6 m swell); the wind read at the world point.
- **2026-12-01 — 49a.6, defaults chosen, owner to confirm**:
  1. **Buoyancy for bodies is an owner stop, not built**: the engine has no dynamic bodies (the 3D port holds statics,
     kinematic movers and the characters' capsules; `gravity` bodies are the runtime's, falling along Y with a save
     of [y, vy]). Floating bodies need a dynamic body (Rapier's dynamic rigid bodies in the port, forces a step), a
     stored field naming which body is dynamic and its density or physics material, and a save section for its pose
     and velocity: beyond W1–W7. Until then a gravity body sinks to the bed (its fluid events fire); a swimmer drifts
     along the flow (the drag along the flow, for the one moving body the engine has).
  2. **`ctx.water.raycast`, not a medium on `PhysicsHit`**: fluids have no collider; a ray onto water is its own query
     (marched by half voxels, the crossing halved twelve times), and `PhysicsHit` keeps its shape.
  3. **`at` reads a point in the liquid or up to 4 m over it** (`LIQUID_PROBE_CELLS` 8, through open cells only: a point
     on dry ground or under a roof over water reads null); the world grid's cells only (a structure grid's liquid is
     not read; none is written today).
  4. **The fluid events** go to the owners' `ctx.events` in the primitives' channel (`FluidEventRecord`, types
     `fluidEnter` / `fluidLeave`) and to `ctx.water.events()`; followed: player characters (their capsule's feet) and
     gravity bodies (their underside), read 1 cm over that point (a body on the bed stands on the ground cell's
     boundary); in 0.1 m under the cells' level, out 0.1 m over it, without waves (a swell does not make them
     chatter). Not saved: after a load an object in a fluid is reported going in at the first step.
  5. **Swimming's numbers** (optional controller fields, both profiles, free and on a plane): `swimDepth` 0.6 (of its
     height, the fluid over its feet; it walks again under 0.5, and under its float share less 0.1), `swimFloat` 0.75,
     `swimSpeed` 2 m/s, `swimClimbOut` 1 m; its velocity turns to what it wants at e^−6 a second, it rises or sinks to
     its float height at 4 m/s a metre off it; jump held rises, the climb action (when named) pushed down dives. The
     character profile climbs out by its ledge climb onto a top up to `swimClimbOut` over the surface; the arcade
     profile (no ledge climb) leaves the fluid with a jump.
  6. **The scene's wind on the simulation thread**: `VoxelWorldPorts.sceneWind(sceneId)` (the page's word: its look's
     wind, else the project's), read for the active scene each step; the game page sends the start scenes' winds with
     the worker's init and a loaded scene's with its entities. No graph node for `ctx.water` (its answers are objects).

- **2026-12-01 — 49a independent review** (a fresh agent that built none of it; read `f9367f3d..95d6e39e`, the code and
  its tests; no gate run). `check-redefinitions`, `check-size`, `check-role-traits` and `check-boundaries` pass, and no
  ratchet grew. No history comment in source. Lighting is untouched (no light-volume or lit-look file in the diff). The
  runtime imports no editor, server or MCP code. An export composes the sea in its own workers from the shipped
  `sea.bin`. Swimming's stored fields fit in the controller's canonical form, and the new limits are per-object
  physical ranges, not per-project caps. §5's rows 49a.1 and 49a.5 had been overwritten with status text; the review
  put the approved contract text back (§6 keeps the status).
  - **Verdicts.** 49a.0 **built** (D855's HTTP test runs broken and fixed). 49a.1 **built** (every field over HTTP,
    byte for byte, the export), with fields beyond §4's wording logged as defaults (D908). 49a.2 **built**: the derive
    on real worlds in any chunk order and in workers; the sea mask is flooded, rebuilt, composed on the page, in the
    far build and in exports. The sea's flood has two defects (D902, D903) and one edge (D906). 49a.3 **built**: one
    `cornerFlow` serves the worker derive, the point form and the host, and the page uses the same `flowFieldOf`.
    The page-to-worker `flow` message has no test. Wet banks pass over HTTP with exact undo. 49a.4 **partly**: the
    settle conserves fill (only sources add), is deterministic for two load orders, and is proven on the town pond,
    a source, lava's rate, a sea cave and the table. The contract's "bound on a breached town lake" is not met (the
    ponds never reach 2,048; the carry is shown on a made-up pool). "A save restored settles to the same cells" holds
    for the one tested case only (D905). A sea woken at the world's edge pours off without end (D901). A large slow
    liquid can stall (D904). The search cost is unbounded by the stated bound (D907). Rivers refill every loaded
    world (D909). 49a.5 **built**: one formula, the gust bytes moved and imported, determinism shown in a worker, the
    fixture committed. The drawn wind and the simulated wind differ (D911). 49a.6 **partly**: `ctx.water.at`,
    `raycast`, the events (filtered to the owning scripts), swimming free and on a plane, climbing out and drifting
    are all proven on the real Rapier port. Buoyancy and drag for bodies are **claimed as an owner stop and not
    built**; the stop is real (no dynamic body exists in the port or the runtime, and it needs a stored field and a
    save section), so the row's first two proofs are absent.
  - **Must fix before 49a's close:** D901 (an endless outflow at the world's edge grows the overlay and the save, and
    the settle never sleeps).
  - **Should fix (at the close or as 49b's first slice):** D902 (dikes thinner than a mask column leak), D903 (fog
    keeps the sea out), D904 (slow liquids stall in a large active set), D907 (state or cap the search cost), D909.
    Nit: in `voxel-world-host.ts` the `lightChannel` getter's doc comment now sits above `setWater` (`:888`).
  - **Owner stops and questions:** buoyancy for bodies (dynamic bodies are a new capability: a stored field plus a
    save section, §8 49a.6 #1); D908 (W1's three extra fields, the river's shipped `material`, and the four swim
    fields); D905 (an exact restore would need the tick count in the save); D910 (W3b's preview switch has no editor
    control and no 49b row names one); D902 (whether a 4 m minimum dike is acceptable).
  - **Needs the owner's eyes** (no picture shows motion): water running into a dug channel and resting level; a
    breached lake draining; lava creeping at its rate; the sea filling a cave through a shaft; a pit dug under the
    water table filling. Swimming: wading into a lake, the float height (head and shoulders out), climbing out onto a
    bank, being carried along a river, leaving the water with a jump in the arcade profile. The wet rims (L29, E16).
    The sea in L35 on the town and the editor's view of it after a dig. The dry basin under a table. Exports were
    proven over HTTP and in workers, never played.
- **2026-12-01 — 49a.7 close fixes, defaults chosen, owner to confirm** (the close-fix agent):
  1. **The world's edge is the box its listed region files cover** (x and z, the sea mask's box; `regionFilesColumns`),
     handed to the settle by the ports as the connection's `columns`: liquid stops there as at a wall (D901). Its
     floor is a stacked world's lowest listed stack (none in a column world, whose regions are full height): liquid
     rests on it, and the sea is composed down to it and no further (D906 in part, at the check's red below).
  2. **The sea's flood is exact at 0.5 m; the composition reads a mixed column's cells inside its chunk column**
     (D902): the stored mask is unchanged (a 2 m column sea where any of its surface cells is); a sea column with
     ground in the surface row keeps the cells joined, inside its chunk's surface row, to the chunk's sea columns open
     throughout. A mixed sea column not reached that way (its sea comes from the next chunk column only) keeps all its
     open cells, as before: a dike exactly along a chunk column's edge with no open sea column beside it in the same
     chunk can still leave its far strip of that 2 m column wet.
  3. **A gas is open space to the sea** (D903): asked of the role traits (`isGasRole`), as the level fill and the
     settle already took it.
  4. **A slow liquid's rate is a share kept per waiting cell** (D904), not a phase of the tick count; a rate of 0
     sleeps (only falls). The shares are not saved (D905 stays the owner's question).
  5. **A tick's looks' level searches read at most `SETTLE_SEARCH_CELLS_PER_TICK` = 65,536 cells** (64 searches'
     worth; D907: the cap chosen over only stating the bound). The rest wait in order; a moving cell's step may run
     its two searches again (counted in `searched`, bounded by the moving cells).
  6. **A river refills only the world its scene names** (D909): the one world the objects that came in with it name;
     a river that came with none or more refills every world, as before. D906 left open (not small, see its row).
- **2026-12-01 — 49b.0, defaults chosen, owner to confirm**:
  1. **One wave sum for the CPU and the shader**: project-model's sum is written once over an arithmetic (`WaveMath`:
     numbers for `waveAt`, bit for bit as before; TSL in `fluid-shader.ts`); each wave's period fraction is worked out
     on the page in double precision before each render and handed in (render spec §1 *Waves*), never the clock.
  2. **D911, the waves' wind**: the shader reads `WindField.waveSample` (the engine's gust pattern always, as the
     simulation; a scene's noise texture stays the foliage's); the zones from the 4 m map and the scroll ticked per
     frame stay as they were (small for 5 cm waves); the clocks differ (the page's material clock, the simulation's
     step clock) and D911 stays open for that (its row).
  3. **Order**: transparent, depth tested and written, both faces; a voxel liquid sorts before every other blended
     draw (`FLUID_RENDER_ORDER` −1). What holds with the gas draw: fog over water and water seen through fog draw
     right (fog after the water, tested against its surface); fog's thickness over water is read from the depth copy
     made before the blended draws, so fog over a lake counts the water's depth too (thicker than it is); glass or
     particles under the surface are hidden by it.
  4. **Refraction** reads three's public viewport texture (one copy a render, at the render's size:
     `FLUID_REFRACTION_SCALE` 1); `FLUID_TERMS_BY_TIER` switches it per tier (low none: the liquid blends over the
     scene untinted, no copy made) until 49b.5 moves the row into `LIGHTING_TIER_SETTINGS`. No private three hook.
  5. **Reflections** are the lit material's own (sky, environment, the SSR light where the tier draws it: the surface
     writes depth and its default roughness 0.1 is under the SSR's 0.5).
  6. **Colour**: deep share max(1 − T, haze) plus the Fresnel share of T, lit; what is seen through tinted toward the
     shallow colour as it fades, added unlit; foam white over 90 % at most; glow × deep, unlit (render spec §1).
  7. **Detail normals**: the fluid's normal map, else three's MaterialX noise (no texture shipped), two flow-map
     phases of 2 s; on tops only. Tops are cut into 0.5 m cells on the page so the waves have vertices; the waves
     fade to nothing over the first metre from the shore (the waterline keeps to its bank); a side's foot moves only
     where it stands on a lower liquid.
  8. **A liquid record's block** is its `voxel.fluid` over its params read as a `water` material's (so a liquid's
     `color` is its deep colour); an id with no record draws the defaults in its stand-in colour.
  9. **The glow to the light volume**: the volume keeps each chunk's liquid runs and makes glow grids (the shader grid
     with a glowing liquid's cells written in) that its glows and emitters read; its colours, walk and light stops
     read the shader grids as before.
  10. **A graph in place of the look** compiles with the shader's terms as its `fluid` node; the waves move its
      vertices (a graph's own vertex offset is not applied on a fluid's draw); the ripple outputs read flat until the
      ripple field (49b.1). **Mesh water** has no shore of its own (its foam reads its vertical depth) and no flow but
      its `flow` param's drift; a made spline's flow (UV1) and foam (COLOR_0) reach only a graph.
  11. **The bench's lava** carries a fluid block (thick, rough, no bend, barely a ripple, slow), bench data only.
- **2026-12-01 — 49b.1, defaults chosen, owner to confirm**:
  1. **Owner stop: a fluid's own splash, wake and mist switches.** W1's block (§4, as 49a.1 built it) has no field to
     turn an effect off or name another; adding one (e.g. `effects { splash, wake, mist }`, each an effect id or
     `false`) is a stored field beyond W1. Not built: every fluid plays the engine's three (on). What it needs: that
     group in the fluid block (validation, canonical form, the Fluid card's three pickers in 49b.4) and the runtime
     reading it per material.
  2. **The ripple field** (three-adapter `fluid-ripples.ts`; render spec §1 *Ripples*): its own `CameraWindow` of
     256² × 0.125 m (32 m round the camera; finer than the interaction field's 0.25 m, so a walker's ripples a few
     tenths of a metre long are drawn), one pair of `WindowTargets` (h now, h a step ago); one leapfrog step a frame of
     the frame's dt (at most 1/30 s; C ≤ 0.16), wave speed 1.5 m/s, damping 1.5/s, an 8-texel sponge at the window's
     edge; it reads the interaction field's state texture at each texel's centre (press × the mover's share of
     1.5 m/s × 0.15 m/s), so a mover standing still makes none. Each constant one value until 49b.5's tier table.
     It has no water mask: a walker within a metre or two of the water starts ripples that reach it.
  3. **Its read**: pixels only (tops' normals: the slope × `foam.interaction`, W1's "interaction strength", 0: none;
     foam where the slope is steep), not the vertices (0.5 m apart, coarser than a ripple). A graph's `fluid` node's
     ripple height and normal read it in both stages.
  4. **Splash**: once for each `fluidEnter` whose downward speed is 3 m/s or more (a step off a half-metre bank, a
     body dropped in; a body let down onto the surface or a wader walking in throws none), at the event's surface
     point, its strength min(1, speed / 12 m/s); the renderer rings the ripple field from the request (`fluid.kind`
     `splash`) whether or not the project has the effect.
  5. **Wake**: a puff every 0.25 s of a followed object (player characters, gravity bodies) moving through a fluid at
     0.5 m/s or more against the fluid's flow (one carried by a river leaves none), 0.3 m behind it on the surface,
     counted in steps.
  6. **Mist**: the nearest six fall points (by distance to where the camera looks, else the first character) within
     24 m across and 12 m up or down that drop 1 m or more onto ground found under them (a fall off the world's edge
     throws none), a looping play at each foot 0.5 m out from the lip, stopped when it leaves the set; the box swept one
     row of cells a step (a lip lies in one row), so no step reads the whole box.
  7. **The effects as data**: project-model `FLUID_EFFECTS` (canonical), written into the Basic Kit's `setEffect`
     commands by its build script; billboards with the effect player's default sprite (no texture shipped); the
     runtime plays them by id (a project without the kit lists the ids as unknown effects in the player's
     diagnostics, nothing drawn). Effect requests gain `source: 'fluid'` and `fluid { kind, strength }` (a runtime
     message, not stored).
  8. **D914** (49a.6's event speed): read after the step's physics, an object's velocity was its last two steps'
     displacement over one step; the water and the effects now read the step's own (`VoxelWorlds.afterPhysics`).
  9. **E16** walks its wader forward into the lake (W held 1.5 s) and is taken while it walks; the bench sets the
     three effects on the project where it lacks them (taken out by the undo after).

- **2026-12-01 — 49b.2, defaults chosen, owner to confirm**:
  1. **The eye** (voxel `liquid-eye.ts`, render spec §1 *Under a fluid*): a chunk's draw keeps its liquid runs even
     when the liquid shows no face (a pool closed over); the eye's run is joined upward across section and chunk tops
     to the surface (at most 512 runs, 256 m); an eye up to 4 cells (2 m) over a surface reads it too, so waves can
     cross the near plane. A view holding the eye wins, else the highest surface. Mesh water (no runs) holds no eye.
  2. **Where the pass is**: a node after the fog volumes in the post stack, built while any view draws liquid (the
     environment renderer is made for it), switched per frame by a uniform. A scene with liquid and no other post
     effect now draws through the stack without MSAA, as fog volumes already do.
  3. **The look's numbers**: the split where the near-plane point lies under the still surface plus the waves' height
     over that point (the CPU's `waveHeightAt`, three steps back), a 1.5 px line 70 % dark; the water a ray runs
     through ends at the still plane, at most 256 m; colour × mix(tint, 1, e^−absorption·m), then the fog colour by
     1 − e^−density·m, unlit, × daylight (0.08 at night, 1 with no key light). Caustics: two drifting Worley webs at the
     ground point along the sun's slant, × strength × 3 (`CAUSTIC_GAIN`, chosen after the first pictures showed none)
     × e^−absorption·depth; shafts: 12 depth reads toward the sun's screen point, radial streaks, tint × 0.6.
     `UNDERWATER_TERMS_BY_TIER`: shafts at medium and high, caustics at every tier, until 49b.5's tier table.
  4. **From below**: Snell's window at water's index 1.33 (cos ≈ 0.66, edge ±0.04); outside it the surface mirrors the
     water as the fluid's underwater fog colour, unlit and opaque (`FluidUniforms.underFog`).
  5. **The muffle**: a Butterworth low-pass on the sfx and voice buses only (music and menu sounds are not heard from
     where the camera is), cutoff 20 kHz out of a fluid (passes everything) and 20 kHz · (250/20 000)^muffle in one,
     gliding 0.05 s; the listener is the camera, so the page tells it the eye the last frame drew (adapter
     `underwaterEye`), only on a change. The owner's bus graph moved to `audio-buses.ts` (its function shrank).
  6. **Ambient sound**: placed on the simulation thread round the listener (32 m across, 12 m up and down, a row of
     cells a step): falls of 1 m or more, flowing surfaces (0.3 m/s or more) and shores, a column a metre; pooled by
     kind, liquid and 8 m cell; the nearest 8 with a sound play as looping positional sfx (3 → 32 m linear, 1 s fades)
     through the audio log with handles of their own (negative), outside the scripts' handles and audio state (so the
     run's digest and the scripts' handle numbers stay). The engine ships no water sound (the Basic Kit holds none): a
     fluid naming no `sound` set is silent. `VoxelWorldHost.fallsIn` became `liquidCells` (the class is at its 80
     members); the worlds read falls and surfaces from it.
  7. **Cut (plan §7's first)**: caustics on the ground under shallow water seen from above, a term in the voxel
     surface and model shaders under a fluid column: they need each column's liquid surface on the GPU where those
     shaders read (the shader grid holds no liquid; models read no voxel data), a new per-chunk channel. Noted for
     after the merge.

- **2026-12-01 — 49b.3, defaults chosen, owner to confirm**:
  1. **What a channel column holds**: a cell column's top is its highest far body or liquid cell (air, gas, openings,
     cover seen through); a 2 m column is liquid where **any** of its 16 cell columns is topped by liquid, at the
     highest such surface (a shore column half ground is water at the water's height, the far ground hiding it where
     it stands higher, so a river a cell or two wide stays drawn); the node holding the top cell holds it (a full top
     cell on a node's top face reads 255, 0.25 m low at 2 m); a coarser column the highest of its 2 × 2 over both
     child rows. A cave's pool under ground and water under a roof are not in it.
  2. **Built with the nodes** (no second read of the world): a full build's region column takes its tops from the
     chunks the nodes read (`farColumnNodes`); a rebuild reads each changed node column's chunks from the top down until
     every cell column found its top. **A cache without the channel is built again whole** (49a.1's "format-3 stays
     current" reversed: such a cache would draw no water); staging's two worlds rebuilt once.
  3. **Liquid-only** (D783): a change whose parts are only the liquid part's, with no structure grid and no sea flip
     (a stroke of water, a body regenerated with no bank to wet, their undo), rebuilds only the channel; **a sea set
     again rebuilds its chunks' nodes as before** (the far levels keep the sea's cells, the index lists node rows of
     open sea, which a channel-only rebuild would leave behind).
  4. **The draw**: flat opaque quads a channel rectangle, the far view's own `FarLiquidView` (grouped as the far
     nodes), the fluid's deep colour, roughness and glow × deep (`VoxelFluidLooks.farLook`), lit by the scene's lights
     and environment (the sky reflected), fogged, the up normal (no waves: the "cheap normal" is the flat one), the far
     draws' depth; hidden only where level 0 draws (a `levelZero` byte a chunk added to the near cover, a runtime
     message), so it draws over the mesh rings' ground. Not drawn in fine nodes (levels 0–1) or the mesh fallback.
  5. **Cut (plan §7's last)**: the sea's horizon past the far nodes. The sea draws where the far nodes are (to the
     world's edge, the mask's box); past it, nothing. Needs the page's sea and the box handed to the far view.

- **2026-12-01 — 49b.4, defaults chosen, owner to confirm**:
  1. **The presets** (project-model `fluid-presets.ts`): ocean, lake, river, swamp, lava, acid, each every field of every
     W1 group but the asset fields (a ripple map, a foam texture, sounds name the project's own assets: none ships), its
     `preset` name, and the record's colour params (`color`; a glowing one's `emissive` and `emissiveIntensity`).
     Applying one replaces the whole block and those three params (a still preset after a glowing one takes the glow
     away); every other param stays. Water's three spread at the water profile's rate, lava at the lava profile's, swamp
     at a quarter of water's, acid at 0.8. **Lava's glow**: `#ffd080` × 0.8 over a deep colour of `#ff8a20` (the shader
     draws glow × deep, so both lean yellow; 4 over `#ff5a14` read salmon-white, 1.5 and 1.2 peach and pink in the
     probes); the bench's lava is the preset (`BENCH_LAVA_MATERIAL`).
  2. **Make a water material** opens the six presets; one click makes the material from it. The plain water (no
     preset) stays only for the bench worlds' water record (`starterMedium` without a preset), so their pictures keep
     their baseline.
  3. **The look's graph pick**: W1's graph is the material's own `graph` (49a.1 #2), so picking a graph material copies
     its graph and exposed parameters into the liquid; "the built-in fluid look" takes them out. An instance has no
     picker (an instance holds no graph).
  4. **The sea and the water table** in the Inspector under the world object's settings (`WorldWaterFields`): each on or
     off, a level and a liquid picker; on, it starts at the world object's height on the half metre in the project's
     first liquid. Each change is one `setComponent` of the field it changes (the command merges and takes out a null).
     **The plane handle** is the water body's level ring (a 2 m ring over the world object, snapped to 0.25 m), one each
     for the sea and the table, shown only while each is set; not a plane across the world.
  5. **The table preview** (D910) is on the Sculpt rail (Water table: Preview), off by default, disabled while the world
     sets no table; with it on a dig, smooth or flatten of the world's lattice sends `waterTable` (an Add never does, a
     structure grid's stroke never does); remembered for the page as the mode's other settings.
  6. **The Flow rail** is a rail of its own between Splines and Rules. A guide is a spline with only `flow { speed,
     falloff }` and the spline's width (the rail starts at 1 m/s, 4 m, 4 m: `FLOW_GUIDE_START`); the mode stays after one
     (Splines hands its spline over). **The arrows**: a column every 2 m (4 cells, aligned) within 16 m across of the
     pointer and 32 rows over and under it, the highest liquid surface there, kept when it moves 0.02 m/s or more
     (`FLOW_ARROW_STILL_MS`), drawn 1 m long a m/s between 0.4 and 1.8 m with two barbs, read again after 2 m of pointer
     move and 0.6 s after a guide is laid (the scene's change reaches the view's worker first).
  7. **The Scene view's fluids** hold the clock (`fluidAnimated` on; the wind stays held as the view holds it). Its settle
     signal (`data-frame-wanted`) does not count a frame asked only for a moving fluid (mesh water included while the
     wind is held): `MaterialLibrary.animated(true)` asks for anything else, `ViewMarks.ask`. While a fluid is in view the
     view keeps drawing, so the temporal upscale no longer holds its last frame there.
  8. **The settle never runs in the Scene view**: no editor source names the run-time settle or the world host that
     steps it; the editor's bodies regenerate exactly instead (as 49a.4 #3 of the plan's defaults).

- **2026-12-01 — 49b.5, defaults chosen, owner to confirm**:
  1. **The fluids' tier row** (project-model `LIGHTING_TIER_SETTINGS[tier].fluid`, `FluidTierSettings`; 49b.0–49b.2's
     `FLUID_TERMS_BY_TIER`, `UNDERWATER_TERMS_BY_TIER`, `FLUID_REFRACTION_SCALE` and `RIPPLE_TEXELS` moved into it, not
     copied): `refraction` (the scene-colour copy) low off, medium and high on; `caustics` on at every tier (they run
     only while the camera is under a surface, and L32's baseline shows them at low); `shafts` low off; `rippleTexels`
     128 / 256 / 512 at 0.125 m (16, 32, 64 m round the camera; the step's numbers and the texel the same at every tier,
     so C stays 0.16); `waveRows` 4 / 8 / 8 (the default fluid's count is 4, so a default fluid draws the same at every
     tier; the ocean preset's six draw four at low). Medium and high unverified on target hardware.
  2. **The refraction's resolution is the frame's** (three's viewport copy, made at the size drawn: the level's render
     scale, medium's two thirds of the screen); a smaller copy would need a copy pass of the engine's own, not built. A
     boolean, not a scale nobody reads. **Reflections** are the tier's existing `reflections` row (the fluid is a lit
     surface the SSR reads), no field of their own. **Shafts** a switch; their 12 depth reads stay one constant.
  3. **The drawn waves only**: `waveRows` bounds the rows the surface's vertex stage sums; the simulation
     (`ctx.water`, swimming, splashes) and the underwater waterline sum the fluid's whole count at every tier, so a
     game's answers never depend on the player's level (at low a fluid of more than four waves draws a surface its
     smallest waves leave out, and the waterline split off it by those waves' height).
  4. **No per-level fluid fields**: a quality level picks its fluids by its tier (`levelLighting(level).fluid`); a field
     on `QualityLevelConfig` is stored in the project's environment, beyond W1–W7 (an owner stop, not built). The
     level's own `reflections` lays over the tier's and reaches fluids as every lit surface.
  5. **The ripple field is made again at a tier's change** (`RippleField.resize`, before the fluid programs are made
     again; its ripples dropped).
  6. **Memory rows** (`MEMORY_BUDGET_IDS` gains `fluidRipples` and `sceneColour`, GPU side): the ripple field
     `rippleTexels² × 16` bytes (two rgba16float targets) + 64 KiB for its rings (low 320 KiB, medium 1.06 MiB, high
     4.06 MiB), its reader the field's own count; the scene-colour copy a 1080p screen at the engine's level's render
     scale × 8 bytes (rgba16float): low 0, medium 7.04 MiB (1,281 × 720), high 15.8 MiB, no reader (the copy is three's;
     the Memory table reads it null).
  7. **The settle's cells a tick stay one constant** (`SETTLE_CELLS_PER_TICK` 2,048 in voxel `settle.ts`), named in
     every tier's frame budget as `settleCellsPerTick`, not a tier value: the cells a game settles to must not depend
     on the player's level or machine (49a.4 #1). The `fluidSettle` slice stays 2 ms at every tier, a reading.
  8. **The manual's fluids pages** are two in the voxel chapter after Water bodies: *Fluids* (making one, presets,
     the Fluid card, placing, flow and the Flow rail, the sea and the table with its preview, the settle, far water,
     tiers) and *Fluids in a game* (swimming, buoyancy not built, `ctx.water`, under the surface, water sound, splash,
     wake and mist, a graph's look with a lava example).

- **2026-12-01 — 49b independent review** (a fresh agent that built none of it; read `26f7ec8e..cf4d9eea`, the code and
  its tests; no gate run). `check-size`, `check-redefinitions`, `check-role-traits` and `check-boundaries` pass; the size
  ratchet only shrank. No history comment in the added source. The runtime imports no editor, server or MCP code. The
  49b.5 tier move is a move: `FLUID_TERMS_BY_TIER`, `UNDERWATER_TERMS_BY_TIER`, `FLUID_REFRACTION_SCALE` and
  `RIPPLE_TEXELS` are gone and every reader takes `LIGHTING_TIER_SETTINGS[tier].fluid`. One wave formula: project-model's
  `waveSum` over a `WaveMath`, numbers for `waveAt`, TSL for the shader; only the three-steps-back inversion is written
  twice (`waveHeightAt`, `fluidWaveHeightAt`: a few lines, held by the waterline parity test). One TSL-on-CPU evaluator
  (`tests/support/tsl-cpu.ts`). Stored beyond W1–W7, W3b and the owner's fields: none found (presets and `FLUID_EFFECTS`
  are data and kit content made by existing commands; `fluid` on an effect request, `levelZero`, the far stats are
  runtime messages; the `Q` route and manifest `liquid` are W7's). Lighting: only the glow grids (a copy of the shader
  grid with glowing liquid written in, read by the glows and emitters alone; the walk, colours and lit look untouched)
  and D913, which stops liquid- and gas-only batches resetting a chunk's grid to air (a bug fix that keeps lighting as
  it was meant). No new private three hook; `backend.isWebGLBackend` is read in one more file (`fluid-ripples.ts`) than
  the checklist's "backend flags" row names (nit).
  - **Verdicts.** Opening **built**: D865 proven over HTTP with the fix stashed (red) and E12 retaken current. 49b.0
    **built**: the wave parity is against 49a's committed CPU answers (independent), though the TSL side is evaluated by
    a test evaluator, never on a GPU (Iris Xe `sin` at 4 km unverified); programs compile at each tier and for a graph
    reading all ten outputs; lava reaches the emitter list. 49b.1 **built** but for each fluid's off/replace switch (a
    real owner stop: W1 has no field); the ripple parity is against an independent plain-arithmetic reference. 49b.2
    **built**, shallow-water caustics cut (§7's first cut, logged); sound unverified. 49b.3 **built**, the sea's horizon
    past the far nodes cut (§7's last); the level-0 hiding passes broken (pictures only) and an export's far water has no
    test (D919). 49b.4 **built**; the "plane handle" is a level ring (logged default); real-pointer gestures named
    unverified. 49b.5 **built**; refraction resolution is a switch, not a size (logged); the perf report exists but does
    not separate the fluids (D917).
  - **Isolated files.** `voxel-material-looks.test.ts` went red at 867ad5dc, before any fluid code (that commit touched
    only the workspace), so 49b did not cause it; its two compiles differ in where three declares `ambientOcclusion`, a
    process-wide node state (three's shared property nodes or program cache), not visible from the test or the diff.
    `voxel-sea.test.ts`'s ECONNRESET: the likely shared state is Node's global fetch dispatcher keeping sockets to an
    earlier file's closed backend; not proven. Both stay with their reasons.
  - **Must fix before 49b's close:** D917 (measure the fluids' share at low by an A/B; no bound).
  - **Should fix:** D918 (the Scene view never idles with water in sight), D919 (a test that an export's far water is
    read), D920 (glow-grid bytes uncounted; the chunk edge copied), D921 (top cells cut on the main thread, unmeasured
    over a sea). Open from 49b: D911, D915, D916.
  - **Perf suspects at low** (D917): the liquid's transparent lit pass with two noise reads a pixel and the depth copy
    splitting the scene pass; the underwater stage sizing the post output program whenever liquid is drawn; the far
    liquid quads; the cut tops' vertices. To measure: liquid hidden, stage left out, flat look, three runs each, 48's
    commit in the same session; medium and high (the colour copy, shafts, 256²/512² ripples) unverified on target hardware.
  - **Needs the owner's eyes or ears:** everything moving (waves, flow-dragged normals, ripples behind a walker, foam
    lapping, splash, wake, mist; the Scene view's moving water); the water sounds and the muffle (none ships: a fluid
    without a sound set is silent); under water (L32's blobby white Snell's window, L33's flat grey-teal band past the
    split); the far sea's light seam at the detail ring (L35); lava's colour (L34); the wake's square flecks (D915); at
    low a fluid of more than four waves draws a surface whose waterline split uses all its waves.
  - **Owner stops:** each fluid's own splash, wake and mist switch (a field beyond W1); per-level fluid fields on
    `QualityLevelConfig` (not built). D918 is his call (idle editor or moving water).

## 9. Results

### 49a.0

- **three.js release check (2026-11-30):** installed 0.187.0; `npm view three` dist-tag `latest` is 0.187.0
  (published 2026-10-30) and `gh api repos/mrdoob/three.js/releases` ends at r187. No newer release, so no notes to
  read against `docs/three-upgrade-checklist.md`: no hook, pixel or fix to assess. Not updated.
- **D855 fixed** (98f1d304): `heldMaterialIds` (workspace `plant-materials.ts`, the plant tiles' palette reader, held by
  file) lists the ids every world's and structure grid's region palettes hold; a model's first stamp materials skip
  them, and `GET …/projects/<id>/voxel-ids` answers them for the editor's three free-id callers. Staging's town:
  `[1–7, 10–15]` in 14 s. Test `tests/integration/voxel-world/free-voxel-id.test.ts` (real backend over HTTP, a world
  on disk holding ids 1, 2, 3 and 5 with no record): the route lists them, and the rock's stamp materials take 4 and
  6. With the fix taken out the stamp takes 1 and 2 and the first free id is the ground's own (1).
- **The water record**: `run.mjs textures --water` (and every `--import`) sets `voxel-water` (id 5, liquid,
  `#2a5fc0`); set on staging's `voxel-slice`. The town's pond drew a pale stand-in blue before (L26 of
  `gate-phase-20261130-113934`); with the record it draws the record's deeper blue (L29, E16).
- **The water cameras** (`bench-water.ts`, light-shots' run `water`, E16 `wadingScreen`): L29–L36 and E16, 52
  pictures in the list. The first pack showed the lake as three dry-rimmed bowls (the dig's balls 15 m apart did not
  meet under the level; the walker stood in a dry one): the balls moved to 11 m apart, the unit test now asserts
  water over every bowl and at the walker's feet, and L29, L32, L33, E16 were taken again; L32 looked only at sky
  (pitch −1.1) and was tilted to −0.45 and taken again. Baseline: `~/.cache/thirdlight-phase49/work/49a.0/baseline/`
  (its README names each picture's pack). Staging's far cache was 8 revisions behind (D865's kind): the far route
  rebuilt it whole (the first try OOM-killed staging at the picture command's 6 GB cap after 22 min; at 10 GB it
  took 25 min), and after the picture runs it was behind again and rebuilt whole before staging stopped.
- **The read** (Sees / Wrong / Sure; all a baseline of the plain liquid look):
  - L29 lake: one blue lake in a dug bowl on flat grass, a thin brown dug rim, its shore stepped. Wrong: one flat
    colour, no depth or shore change (the plain look). Sure: high.
  - L30 river: a blue river curving away over flat ground toward the town, a dark edge of cut bank. Wrong: nothing
    beyond the plain look; flow unverified (a still). Sure: high.
  - L31 fall: a narrow blue strip stepping down the steep grass slope, its cell steps seen along its side. Wrong:
    reads as stairs, not falling water (the plain look; no fall sheet). Sure: high.
  - L32 under the lake: the bowl's dug terraces and the sky through the surface as if in air. Wrong: no surface
    seen from below, no tint or fog (no underwater look before 49b.2). Sure: high.
  - L33 waterline: the lake's grey rock bed and dug terraces seen through the water as if empty, sky above. Wrong:
    the surface is not seen at all from its own height (no waterline split before 49b.2). Sure: high.
  - L34 lava at night: almost black; faint outlines only. Wrong: the lava does not glow or show (a liquid takes no
    glow; 49b.0). Sure: high.
  - L35 sea's shore, L36 sea from far: grass and the valley's grey channel toward the world's edge, no sea (none
    placed). Wrong: the sky is black from the horizon up in both (D900). Sure: high.
  - E16 wading: Play on the town, the red walker box standing in the lake's shallows, the water up to its lower
    third, the shore and grass round. Wrong: nothing beyond the plain look. Sure: high.
- **Check**: `tools/gate.sh check` green at c8da4f44 with this item's docs, 275 s (`gate-check-20261130-173826`:
  948 unit files, boot 5 of 5).

### 49a.1

- **Built** (7acab8d6, 1adfd5a8, ada9fafa): project-model `voxel-fluid.ts` (the block's field table, `FLUID_DEFAULTS`,
  validate, canonical, merge along an instance chain, `resolveVoxelFluid`, `waterParamsAsFluid`, its asset refs; the
  textures and sounds ship with the material), wired into the voxel part (`voxel-materials.ts`: only a liquid has
  one); the graph's `fluid` node (`material-graph-kinds.ts`, the compiler's ports and a zeros case); `voxelWorld.sea`
  and `.waterTable` with their descriptors and the liquid rule (`project-v4.ts`); `waterBody.source`; `spline.flow`
  with its descriptor, the world mode's river start laying `flow: {}`; the stroke command's v5 `waterTable`; the
  exporter keeping the body, the river's kind, material and flow, the sea and table; `far.json` format 4 with its
  `liquid` record, `writeFarLiquidChannels`, `FarCacheReader.liquidChannel`, the sea mask's codec and
  `writeSeaMask`/`readSeaMask` (`@thirdlight/voxel` `far-liquid.ts`), shipped in `far.files` and read past by the
  run-time node source. Specs: format spec §3.10 and *Stroke command v5*, render spec §1 and §4, the versions
  register, `voxel-engine.md` (§2, §6 row 3).
- **Tests and what each does with the feature broken** (the three breaks named below made once, then put back; the
  rest by their assertions, not run broken):
  `tests/integration/voxel-world/voxel-fluid-formats.test.ts` (real backend over HTTP, a world on disk): every new
  field set, read back from the files in canonical order and refused out of range (12 fluid fields, sea and table, a
  body's source, a guide's four, a v4 or set stroke with the preview), the project's old records byte for byte through
  other edits, and an export: the body, the river's kind and flow, the sea in the shipped scene, no structure, fog body
  or river bed, the liquid channel and the sea mask in the catalog. With the exporter stripping `waterBody` again the
  export test fails; with `fluid` dropped by the canonical form the material test fails (`no_change`); with `source`
  written as false by default the byte-for-byte test fails. `packages/workspace/src/voxel-far-liquid.test.ts` (a real
  built cache): channels read back column for column, nothing stored for a dry node, every level listed, Q files
  shipped, a format-3 cache current, the sea mask bit for bit and removed, the codecs' refusals.
  `packages/project-model/src/voxel-fluid.test.ts` (defaults, the flow rate from the profile, chain folding, the water
  params' mapping), `edit-strokes.test.ts` (v5 on each kind, refused on v4, set and flood), `material-graph.test.ts`
  (the node compiles with no problem; with the default case's guard taken out it reports an unknown node).
- **Tests changed** (no test archived): `voxel-water.test.ts`'s export test now proves the record ships in
  `scene.json` (it read the manifest and `content/` only, where scenes never ship: the roadmap's note);
  version 4 → 5 in the strokes the editor's tools and the bench tests expect; format 3 → 4 in two far cache tests;
  the script access digest re-pinned (new optional fields, same schema); the descriptor bases carry the new fields;
  the generic Inspector test skips the sea and table (the fixture has no liquid material; covered over HTTP above).
  The reference regenerated (its type pages re-split; seven manual links and one lookup test follow them).
- **Pictures**: none retaken: nothing draws differently (the fluid block, node and channel are read by nothing that
  draws before 49b).
- **Stored beyond W1–W7 and W3b**: none. Defaults in §8 (49a.1). No D-row opened or closed.
- **Check**: the first, 271 s, RED (`gate-check-20261130-181339`): tests still expecting stroke version 4, manual links
  to the re-split reference pages, the Inspector test's sea fields; and three export tests (`loadable`,
  `frozen-engine`, `voxel-water`) refused with "the configured exportRoot is not a directory" together at about 166 s
  of the run, each passing in `check --failed` (57 s, then 28 s for the last link); not found, not seen again. After
  the fixes `tools/gate.sh check` GREEN at 876ea8cb, 259 s (`gate-check-20261130-182411`: 951 unit files, boot 5 of
  5).

### 49a.2

- **Built so far** (916f659d, f4ac1414): `derived-liquid.ts` rewritten (the layout of §8 49a.2), the media's runs in
  `derived-medium.ts`, derived v38, the transfer lists through `liquidBuffers`; `sea.ts` (`floodSeaMask`,
  `markSeaOpen`, `composeSeaCells`, `SeaChunkSource`). `voxel-liquid-draw.ts` unchanged: it draws the quads, ignoring
  the vertex data until 49b.0.
- **Tests**: `tools/voxel-bench/liquid-derive.test.ts` (slow list, 46 s): every face and every vertex's depth and
  shore on the town's ponds (832 tops, no side, no bottom, depth 42 steps), the hilly lake and the caves' pools (sides
  only at the loaded area's edge), a river written down a 0.8 m/m slope by the spline writer (288 faces where it
  pours), against a reference that reads the store cell by cell; a pool's bank dug to its bed shows no wall, dug a
  cell deeper 18 faces; bottoms only over open space; the eye test on the town's chunks (over 200 points under the
  surface, none over it); the sea on a beach world (flooded from the edge, a basin behind a ridge dry, a breach joins
  it, the liquid part over it matching the reference). Run broken once (third agent: sides toward every open cell): the hilly lake and caves' pools, the dug bank
  and the sea fail (faces the cells do not show; 18 faces at the bank dug only to its bed); the town's ponds and the
  fall still pass (their water meets no open cell at its own rows), so the town's case does not guard the rule. `liquid.test.ts` rewritten on the new layout (F7's proof
  unchanged and green; the streamer test compares faces, vertices and runs in real workers, the liquid-only reach
  now 3 cells); `voxel-chunk-view.test.ts`'s pool draws 35 then 30 quads.
- **The backend's mask** (b45a7f8d): workspace `voxel-sea.ts` `writeWorldSeaMask` reads the sea's surface row through
  the far build's reader (`FarWorldSource`: the world, its prop overlay, its placed structure grids), the box the world
  grid's region files cover, the flood whole; the columns' openness kept in memory by world (never stored), so a
  rebuild reads only the changed chunks' columns. `VoxelWorlds` writes it after a whole far build lands (the folder
  is replaced) and after each far rebuild, at the cache's revision; removed when the world has no sea
  (project-model `voxelWorldSea`). Test `voxel-sea.test.ts` (a world on disk): flooded from the region's edge, a basin
  behind a ridge dry, a breach read over its two chunks alone equals a whole build byte for byte, no sea removes it.

- **Second agent** (d1bc5ad1, 6a568c66, 83dc4ca1, 963017c1): the column rule corrected to W3 as approved (the lead,
  2026-11-30; §8 49a.2 #5 and the format spec reworded): a cell is sea only where its 0.5 m cell column is air up to
  the level; `seaOpenStart`, `seaOpenThrough`, `seaTopChunk`; `SeaChunkSource` reads the chunks over a chunk asked
  alone. `FarWorldSource` takes the sea and composes it in `read()` (the far levels, bricks, fine bakes and content
  keys see it; `seaChunkRows`); the sea goes through `FarCacheJobs`, the far-cache worker and its runner.
  `VoxelWorlds`: the mask flooded from the ground before a whole build, read again over an edit's chunks with the
  columns that flipped against the cache's mask, whose sea rows are built again; a scene edit of a world's sea drops
  the far cache (built whole on the next read). The far info names the sea; `…/far/sea/sea.bin` serves the mask (the
  authoring route and Play's locator). The editor's page wraps its world-grid lattice in `SeaChunkSource` (Scene
  view and Play), the mask read with the far manifest and again when changes land. `BENCH_SEA` set by the bench.
- **Tests**: `packages/voxel/src/sea.test.ts` (a pocket sealed under a sea bed stays dry, opened by a shaft it is
  sea; `SeaChunkSource` asked one chunk reads the one over it and equals a whole pass; all three fail with the old
  rule); `voxel-sea.test.ts` (workspace) adds the far build: the sea in the far levels, a rebuild over a breach with
  the flipped columns' rows equal to a whole build byte for byte (at this world's size the changed chunks' ancestors
  cover the region, so the rows' need is shown by the flipped list, not by a differing cache);
  `tests/integration/voxel-world/voxel-sea.test.ts` (real backend over HTTP, 8 s): the sea set, the cache and mask
  built and served, a chunk read as the page reads it holds the sea past the ground and none in air sealed under it,
  the world's files hold none; a channel dug from a pit flips its columns; a new level rebuilds both.
  `bench-water.test.ts`: the sea step sent with the world's component kept, undone. (A line here said
  `liquid-derive.test.ts` was run broken; it had not been: the third agent ran it so, above.)
- **Not built**: an export's runtime does not compose the sea (game-host has no zstd decoder on the main thread:
  composing there, or in the derive worker, is a choice for the lead); the page re-derives no resident chunk when
  the mask flips (they show the old sea until read again). A column of the mask box with no ground under it (a void
  region) composes sea down every node row of the far build (a 2-region test world took 112 s a build, before a
  sea bed was added).
- **Check**: `tools/gate.sh check` 365 s RED (unit: `check-boundaries.test.mjs`, the word "lives" in a new source
  comment, reworded); `--failed` 47 s GREEN. Pictures not taken yet (a whole far rebuild of staging's town with the sea).

- **Third agent** (8ee93118): **exports** compose the sea: `SeaChunkSource` hands each reached chunk column to a
  voxel worker (`SEA_COMPOSE_JOB`, `composeSeaColumn`: the one composition, which the page runs in place), since an
  export's simulation thread decodes no zstd frame; the ports' `open(world, { sea })` takes the sea from the world's
  `voxelWorld` component and `shippedVoxelPorts` reads the shipped `sea.bin` (no dependency added). A worker is sent
  only the mask over its chunk column. **A sea set again** no longer drops the far cache: the mask is flooded whole,
  written at once, and only the chunks of the columns sea under the old or the new sea go through the ground edit's
  path (`farAfter`), the world's revision moved on with no cell written (`seaChanged`, on no line of strokes) so the
  feed names them; a cache not built or stale is left to its whole build. **A breach** (an edit flipping columns
  against the cache's mask) names the flipped columns' sea chunks in its answer and feed, with its media side
  (liquid part); the mask flood is skipped when no column's openness moved (an edit away from the surface row costs
  a compare of the masks' bytes). The page reads a change's media chunks again when the far route next shows another
  mask or sea (`followSea`).
- **Tests and what each does broken** (`tests/integration/voxel-world/voxel-sea.test.ts`, 4 tests, 11 s; the world
  gains a plateau and the pit runs into a second chunk row): the breach's feed names chunk (1, −1, 2), which the dig
  did not touch (broken: `[1,-1,1], [2,-1,1]` only); a new level's feed names exactly the 132 chunks of the columns sea
  under either level (none of the plateau's 121, nor the land's three), the cache rebuilt (not dropped) equals a whole
  build byte for byte (broken, the old drop: no `seaChanged` on the feed); an export's chunk read through
  `shippedVoxelPorts` in a real worker holds the sea past the ground, none sealed under it, none over the level, and
  its region files hold none; without a sea named it opens dry (broken, no composition: air where the sea is). Run
  broken once each, then restored. `voxel-sea.test.ts` (workspace), `bench-water`, `voxel-fluid-formats`,
  `voxel-worlds`, `stream-core`, `voxel-play-edits` green with it.
- **Pictures** (`~/.cache/thirdlight-phase49/work/49a.2/pictures/`, 10 of 10 in 289 s, against the 49a.0
  baseline; staging's far cache was current at 709, then at 717 after a whole rebuild (D865: 2 revisions behind after
  the wading screen's undos, each run); the first two runs took no water picture: the bench's sea query was refused,
  fixed in d8b0954a). Sees / Wrong / Sure, all the plain liquid look:
  - L35 sea's shore: **the sea now shows**: a pale blue flat sheet filling the valley's channel to its banks at the
    sea's level, out toward the world's edge; the grass and dug banks round it as before. Wrong: one flat colour,
    the sky black from the horizon up (D900). Sure: high.
  - L36 sea from far: unchanged: the valley's grey channel dry from 660 m off. Wrong: no sea past the detail ring (the
    far field draws no liquid before 49b.3's channel). Sure: high.
  - L26 (the town's pond with reeds), L29 lake, L30 river, E16 wading: the same water, faces and shores; a lighter
    blue than the baseline's; L29 now has the far hills behind the lake (the baseline's horizon was flat: its far
    field was not drawn). No wall of water at any bank. Sure: high.
  - L31 fall: the same narrow strip stepping down the face, its steps' sides where it pours. Wrong: reads as stairs
    (the plain look). Sure: high.
  - L32 under the lake, L33 waterline: unchanged (no surface seen from below or at its height before 49b.2). L34
    lava at night: black, refused by the bench (no voxel surface in the frame), as the baseline. Sure: high.
- **Check** (third agent): `tools/gate.sh check` GREEN at 7d3febb8, 293 s (`gate-check-20261130-205823`: 954 unit
  files, boot 5 of 5).
- **Not built**: a structure's move or regenerate that flips the sea is built by the far rebuild but not named on
  the feed (only strokes and sea edits are); the page's re-read of a media chunk waits for the far route's answer
  (the gathered rebuild) before it shows the moved sea.

### 49a.3

- **Built** (557cab2a, 1dffd442): `@thirdlight/voxel` `water/flow.ts` (the flow function: `cornerFlow`, `fallFlow`,
  `liquidFlowAt`, `fallPointsIn`, `flowFieldNear`), `liquid-kind.ts` (the cell reading the liquid part and the flow
  share), `structures/course.ts` (the spline writer's nearest-segment arithmetic, now the guides' too),
  `stream-flow.ts` (`StreamFlow`, `residentFlowCells`); the liquid part's vertices carry it (derived v39); derive
  jobs take `flow` (DeriveInput) beside `pieces`; project-model `fluid-flow.ts` (`flowFieldOf`: a scene's guides and
  the liquids' scales); the runtime's `VoxelWorlds` feeds every world the loaded scenes' guides, `VoxelWorldHost`
  `setFlow`, `flowAt`, `fallsIn` (what 49a.6's `ctx.water` calls; not built here); the Scene view's page sends the
  field (`flow` message) to its worker. Wet banks: `water/bank.ts` (`bankWetness`, `bodyBank`, `bankWrites`), the
  backend's bodies (`voxel-water.ts`: whole, local follow, delete) and the spline writer (v2) write them.
- **Tests and what each does with the feature broken** (each break made once, then put back; log
  `~/.cache/thirdlight-phase49/work/49a.3/broken.log`): `tools/voxel-bench/fluid-flow.test.ts` (5 tests, 25 s): a
  river written by the spline writer on the town flows within 5° of its curve's own tangent (read from project-model's
  curve, not the guide's segments) at the guide's speed at 6,558 vertices inside its band; the river's bank on the
  town (221 cells) wet by height; the town's ponds unguided read exactly 0 at every vertex, and a guide laid over one
  gives [8, 0, 0] inside its band (320), between 0 and 8 in its falloff (120) and 0 past it (392); a fall cut into the
  cliff world's face gives one point at the lip (4 m wide, 19.5 m high, its foot's speed) and its 16 face quads flow
  out and down; 1,398 top cells (1,024 moving) answered alike by the liquid part derived in real `worker_threads`
  workers, the point form over the cells on the test's thread and the runtime host's `flowAt` (the guide narrower
  than its river, so liquid lies in its falloff). Broken: the guide's tangent reversed, the river and the pond tests
  fail; a shore read as a surface a row up, the same two fail (the ponds read non-zero); the fall's foot looked for
  only 3 cells down, the fall test fails; the worker's cut without the falloff, the equality test fails (first with
  a guide as wide as its river it passed: no liquid in the falloff, so the guide was narrowed); a river writing no
  bank, the bank test fails. `tests/integration/voxel-world/voxel-water.test.ts` (real backend over HTTP): a body
  made writes its bank (480 cells, 7, 7, 4 up each wall) in its step, undo and redo byte for byte; a bank dug back
  moves it (42 cells); a level raised moves it up and lowered back; a body deleted dries every bank cell, undo and
  redo exact. Broken (no drying), the level and delete tests fail.
- **Tests changed**: `liquid-derive.test.ts`'s reference reads each vertex's flow as the flow function reads the
  whole store (it asserted 0); `voxel-water.test.ts` (parts liquid and shader, the bank written, the step's box and
  count with its bank); `voxel-splines.test.ts` (a river into a lake: the lake's step now writes its bank round the
  mouth, `writeWater` after `writeSplines`). None archived.
- **Stored beyond W1–W7 and W3b**: none (wetness is stored already; the flow is derived). No D-row opened or closed.
- **Pictures** (`~/.cache/thirdlight-phase49/work/49a.3/pictures/`, 5 of 5 in 174 s, each opened beside 49a.2's take;
  staging's far cache brought current first (736 → 738, a whole rebuild, 23 min at the 10 GB cap) and 2 revisions
  behind again after the run (753 / 755, the bench's undos: D865); staging stopped). Flow does not show in the plain
  look (nothing draws it before 49b.0): unverified in any picture. Sees / Wrong / Sure:
  - L29 lake: the same lake; its dug rim just over the waterline is darker and greyer (the wet bank; 5,977 pixels
    changed, 97 % darker, all along the rim). Wrong: the plain look. Sure: high.
  - E16 wading: the same; the lake's rim at the waterline darker, as L29 (with a few far-field pixels at the horizon).
    Sure: high.
  - L30 river: no change seen (284 pixels, a few at the far houses' edges): the river's wet bank is the thin cut edge
    at its waterline, too small at this distance to show. Sure: medium.
  - L31 fall: no change seen (342 scattered pixels). Wrong: reads as stairs (the plain look). Sure: high.
  - L35 sea's shore: no bank (the sea is composed, not a body: none is written); the changes are a pixel's line
    along the sea's and the hills' edges. Wrong: the sky black (D900). Sure: high.
- **Check**: `tools/gate.sh check` 296 s RED (`gate-check-20261130-221335`: 952 of 955 unit files, boot 5 of 5):
  `voxel-copy.test.ts` (a copy opening the bank counted the bay's liquid only: now with its new bank, 42 cells), and
  two export tests (`frozen-engine`, `voxel-fluid-formats`) refused with "the configured exportRoot is not a
  directory", as in 49a.1's first check; after the fix `check --failed` GREEN, 143 s (`gate-check-20261130-221903`:
  the three files pass). The export refusal was the host's hourly temp cleanup (the "Check flake" line below).
- `voxel-copy.test.ts` changed too (the bay's bank in its count).
- **Check flake** (the export refusal, found): both refusals fell at hh:17:00–05, when the host's hourly
  `~/.cache/clean-disk-tmp.sh` deleted every empty folder two deep under `~/.cache/thirdlight-tmp` at any age, so a
  test's export root, empty until its export, went (D780's cause, in unit tests). Reproduced with that rule looping
  beside `frozen-engine`, `voxel-fluid-formats`, `loadable` (3 of 3 red); the script now deletes only empty folders
  untouched 6 h (`-mmin +360`, as its files), and the same run is green. No repo code changed.
- **Not built (by the contract's split)**: the settle's wet writes are 49a.4's (`bankWetness` is the rule, `bankWrites`
  the drying form); `ctx.water` is 49a.6's (`VoxelWorldHost.flowAt` answers it); nothing draws flow before 49b.0.

### 49a.4

- **Built** (1f00b288, 45d9cebe, 6ffdf39b): `@thirdlight/voxel` `water/settle.ts` (`FluidSettle`, the constants of
  §8 49a.4), `VoxelStreamer.editCells`; runtime `voxel-world-settle.ts` (`WorldSettle`: wakes, due ticks, a tick's
  writes by chunk), `VoxelWorldHost.settleStep`, `setWater`, `settleState`, the wakes in `apply` and `restore`, the
  parked cells on `loaded`; `RuntimeVoxels` feeds every world the loaded `source` bodies and rivers and the liquids'
  rates (project-model `fluidSettleRates`, `riverCourse`, `sourceWaterBodies`) and steps the settle after streaming
  each fixed step; shared `fluidSettle` slice; workspace `voxel-water-table.ts` and its call in the stroke; project-model
  `voxelWorldWaterTable`. Docs: `voxel-engine.md` (the settle, §6 row 7), format spec W3b.
- **Tests and what each does with the feature broken** (each break once, then put back; log
  `~/.cache/thirdlight-phase49/work/49a.4/broken.log`): `tools/voxel-bench/fluid-settle.test.ts` (7 tests, 19 s, the
  real streamer and world host, real `worker_threads` workers): on the town (its largest pond, 208 top cells), 200
  ticks with no edit change no cell; a 10-cell trench dug off the pond fills, every fill step kept (none added), the
  pond and the channel one level within a step, the pond lower by exactly what the channel holds (85 ticks, at most 35
  cells moving a tick); the pond as a `source` body refills to its shipped cells, the channel at its level; a rate of
  0.05 moves less into the trench than water in 60 ticks; two runs loaded in two orders give the same cells after 15
  ticks and at rest; a save taken at tick 15 restored into a fresh host holds those cells (but the banks' wetness) and
  settles to the same cells; a sea over a bed with a pocket sealed under it: a shaft dug fills the pocket (its top row
  within a step of full), the sea full again, and the sea gave exactly what the pocket and shaft hold; a pit dug under
  the water table fills to the table's level while a dry basin the world ships stays dry.
  `packages/voxel/src/water/settle.test.ts` (7, in memory): a wall of water spreads level within a step, every step
  kept; the same cells for two wake orders; lava's rate against water's; a source refills, a dug cell under the table
  seeps, a shipped open cell stays dry; parking and waking on a chunk; banks wet; a 120 × 120 pool moves at most 2,048
  cells a tick and carries the rest. `tests/integration/voxel-world/voxel-water-table.test.ts` (over HTTP): a shaft dug
  without the preview opens 32 cells and no water; with it 40 (the 8 under the table full), the water side's box
  rows -8 … -7, one undo step. Broken: down never first: the channel, two-runs, sea cave and the source test (in
  memory) fail; sources off: both source tests, the sea cave and the table fail; the rate ignored: both rate tests
  fail; a restore waking nothing: the two-runs/restore test fails; the low-place search off: the sea cave fails (the
  high-place search alone levels the town's channel); the table fill skipped in the stroke: the HTTP test fails.
- **The bound on a breached town lake**: the town's ponds hold 208 top cells at most, so a breach there moves 35 cells
  a tick at most and never reaches 2,048 (the count held, the bound not met); the carry is proven on the 120 × 120 pool.
- **Tests changed**: `profiler.test.ts` (the slice list gains `fluidSettle: 2`). None archived. `overSlice` on this
  host: 68 of 70 ticks on the pond (a tick's derive requests), a reading only.
- **Stored beyond W1–W7 and W3b**: none (the settle's state is its cells; no save section, field or file). No D-row
  opened or closed (D782, D783 to 49b.3/49b.4, §8 49a.4 #8).
- **Check**: `tools/gate.sh check` 312 s RED at 4765617c (`gate-check-20261130-232324`: 957 of 958 unit files, boot 5
  of 5): `collision-ready.test.ts` asserted the chunk's full result the moment the column read as settled, but a
  column settles on a chunk's collision-only result first (its body stands for the ground), which under load lands a
  step before the full one; the test now waits for the full result after the column settles (what it proves, that
  nothing settles before chunk 1 lands, is unchanged). `check --failed` GREEN, 38 s (`gate-check-20261130-232915`).
- **Pictures** (`~/.cache/thirdlight-phase49/work/49a.4/pictures/`, 6 of 6 settled in 239 s; staging's far cache
  brought current first, 753 → 755, about 24 min; staging stopped after). Each opened beside 49a.3's take (L26 beside
  49a.2's); no edit is made in them, so the settle moves nothing and the water must stand as before. Sees / Wrong / Sure:
  - L29 lake: the same lake, shore, wet rim and reeds of grass at the same level; nothing drained. Sure: high.
  - L30 river: the same river in its bed to the town. Sure: high.
  - L31 fall: the same narrow strip stepping down the face. Wrong: reads as stairs (the plain look). Sure: high.
  - L35 sea's shore: the same pale sea filling the valley to its banks. Wrong: the sky black (D900). Sure: high.
  - E16 wading: the walker in the lake's shallows in Play (the settle runs there), the lake at its level, its rim as
    before. Sure: high.
  - L26 the town's pond with reeds: the pond full inside its kerb as before. Sure: high.
  Motion is unverified (stills): no picture digs, so none shows water moving.
- **Unverified**: motion (stills only); a woken sea at the world's edge pours off it, a river's open end spills
  (roadmap's notes).

### 49a.5

- **Built** (30b0be9d, 6d2dc11d): project-model `wind-gust.ts` (moved from three-adapter `wind-field.ts`:
  `makeWindNoise`, `WIND_NOISE_TEXELS`, the layer shares and shifts, the flow period and restart; new: the GPU's read
  as arithmetic `sampleWindNoise`, the scroll `WindScroll` the renderer now ticks, `windGust`), `fluid-waves.ts`
  (`waveAt`, `waveHeightAt`, `WAVE_SET`); runtime `wave-wind.ts` (`WaveWind`), `RuntimeVoxels.waves` and `wavesAt`
  (what 49a.6's `ctx.water` and buoyancy call), `EnvironmentDirector.windView`. Specs: render spec §1 *Waves* (the
  exact formula for the TSL port), `voxel-engine.md` (water, §6 row 4).
- **Tests and what each does with the feature broken** (each break made once, then put back; log
  `~/.cache/thirdlight-phase49/work/49a.5/broken.log`): `tests/fluid-waves.test.ts` (8 tests, 3 s): 1,152 answers
  equal bit for bit on two runs and in a `worker_threads` worker (the game's simulation runs in one); a still fluid
  with no wind, and a swell of amplitude 0 in a gale, exactly flat (height and move 0, normal (0, 1, 0)) at 24
  points and times; the height field's gradient energy along the wind over twice that across it for a wind from +x
  and from +z, and along +x under a +z wind with `windTurn` 0; the normal equals the moved surface's own (finite
  differences) and points up; the noise read equals the byte at a texel centre (wrapped) and the mean half way; the
  gust at a scrolled point equals the byte there (first layer on a texel centre) plus the second layer's read; the
  scroll keeps its place through a change of wind; the parity fixture made again equals the committed
  `tests/fixtures/fluid-waves/parity.json` (108 wave answers: 3 blocks × 3 winds × 4 points × 3 times; 24 gust
  answers, 12 inside a moving zone). `packages/runtime/src/wave-wind.test.ts` (3 tests): `RuntimeVoxels.wavesAt`
  equals the wave function in the wind made by hand (scene wind, a sphere zone whose object moves, then leaves) bit
  for bit at the anchoring step; a script's `setWind` turns and drives it; a still scene wind is flat; two runs of
  120 steps with a blend and a moving zone give the same bits. Broken: the height not driven by the wind, the flat
  test, the fixture and the script-wind test fail; `windTurn` ignored, the turn test and the fixture fail; the noise
  read without its half-texel offset, the byte test and the fixture fail; zones not laid on, the runtime's first test
  fails; the script wind ignored, its test fails; one wave's phase changed, the fixture fails; a random term in a
  wave, the two-run, worker, fixture and all three runtime tests fail.
- **Tests changed**: `wind-field.test.ts` and `helper-goldens.test.ts` import `makeWindNoise` from its new home (the
  golden's key renamed `wind-gust makeWindNoise`, its digest unchanged). None archived.
- **Pictures**: none retaken: nothing draws waves before 49b.0, and the renderer's wind reads the same bytes and
  scroll as before (moved, not changed: the golden's digest and the wind map tests unchanged).
- **Stored beyond W1–W7 and W3b**: none (the fixture is a test's). No D-row opened or closed.
- **Not built**: the active scene's own wind does not reach the simulation thread yet (the runtime holds no scene
  look): `WaveWind.setSceneWind` is the way in, and until a host calls it the waves read `DEFAULT_WIND` with the
  scripts' winds over it; 49a.6 wires it with `ctx.water` (the game host and Play know the scene's look).
- **Check**: `tools/gate.sh check` GREEN at 3ec41900, 307 s (`gate-check-20261201-001837`: 960 unit files, boot 5 of 5).

### 49a.6

- **Built** (10eba246, 3482aefa): `@thirdlight/voxel` `liquidColumnAt` (`water/flow.ts`: the liquid at a point, in it
  or under it within 4 m through open cells, its level, bed and flow); runtime `VoxelWorldHost.liquidAt`,
  `water-api.ts` (`BehaviorWater`, `WaterAt`, `WaterHit`, `FluidEventRecord`), `runtime-water.ts` (`RuntimeWater` on
  `RuntimeVoxels.water`: `at`, `raycast`, the followed objects' enter and leave after each step's physics, the events
  in the primitives' channel and `ctx.water.events()`), `character-swim.ts` (`CharacterSwim`, in the character and
  arcade profiles; `swimming` on the controller's status and `characterState`); project-model `swimDepth`,
  `swimFloat`, `swimSpeed`, `swimClimbOut` (controller, optional, validated, canonical after the climb and wall
  fields, in the Inspector's Swimming group), `fluidWavesById`; the scene's wind: `VoxelWorldPorts.sceneWind`, read for
  the active scene (`EnvironmentDirector.activeScene`) each step, the game page sending its scenes' winds to its
  simulation worker (init `voxels.winds`, the `scene` message's `wind`). Docs: `voxel-engine.md` (water: queries,
  events, swimming, no buoyancy), the manual's `surfaceAt` water row points to `ctx.water`, the reference.
- **Owner stop: buoyancy and drag for bodies** (§8 49a.6 #1). The engine has no dynamic bodies, so "a box of wood
  floats and settles at its density's depth, a stone box sinks" and "a floating body drifts along a river's flow" are
  not built or proven; what they need is listed there. What is proven in their place: a gravity body dropped into the
  lake sinks to the bed and goes in once; a swimmer drifts along the river's flow.
- **Tests and what each does with the feature broken** (each break once, then put back; log
  `~/.cache/thirdlight-phase49/work/49a.6/broken.log`): `tools/voxel-bench/fluid-physics.test.ts` (4 tests, about 8 s:
  a real runtime with the 3D controller on the Rapier port, a world of region files streamed by `worker_threads`
  workers): `ctx.water.at` over the lake (−1.5 m depth, level −0.5, bed −5, density 1000, still), in it, in the river
  (the guide's 2 m/s along +x), on dry ground and 4.5 m over the lake (null); a ray down (5.5 m, from above) and up
  (2.5 m, from below), none over ground; a calm scene wind flat at 20 steps, a gale off the level at more than 10 of
  20. A character walking east into the lake swims, floats with its origin within 0.1 m of −0.95 m mid-lake, climbs
  out over the 0.5 m bank and walks on (x > 12.5 m, standing at 0.91 m), `fluidEnter` then `fluidLeave` once each in
  `ctx.water.events()` and in its own script's `ctx.events`; a gravity body dropped in goes in once and stays. The
  same walk locked to the plane z = 0 alike, z exactly 0 every step. A character in the river with no input drifts
  more than 3 m downstream in 2 s, across the flow under 5 cm. Broken: swimming never entered, the two crossings
  and the drift fail; the flow not carrying a swimmer, the drift fails; no climb-out, both crossings fail; a body
  read at its exact underside, the walk test fails (the gravity body on the bed reads ground and chatters, 392
  events); an enter every step in a fluid, both crossings fail; the scene's wind not handed to the waves, all four
  fail (the default breeze moves the surface); `at` without waves, the wind test fails.
  `packages/project-model/src/climb-walls.test.ts` (swim fields refused out of range, their defaults, canonical order,
  absent kept out) and `descriptors.test.ts` (the full controller sample carries them).
- **Tests changed**: `descriptors.test.ts` (its controller sample), `script-fields.test.ts` (the access digest re-pinned
  for schema 8: new optional fields), `tests/visual-script/catalogue.test.ts` (`water.at`, `water.events`,
  `water.raycast` skipped: objects and a list, no graph output yet). None archived.
- **Check**: `tools/gate.sh check` 316 s RED at 41620b57 (`gate-check-20261201-012231`: 955 of 961 unit files, boot 5
  of 5): the typings named the event type by an inline import the generated module cannot resolve; the reference
  was generated before the graph API; two manual links to reference pages the regeneration renamed; the catalogue
  lacked `ctx.water`'s skips; the access digest not re-pinned; and a host with no scene winds reset the waves' scene
  wind each step (`wave-wind.test.ts`: now only a host that hands them sets it). After the fixes `check --failed`
  GREEN, 39 s (`gate-check-20261201-013101`: the six files pass).
- **Pictures** (`~/.cache/thirdlight-phase49/work/49a.6/pictures/`, E16, 1 of 1 settled in 23 s; staging's far cache
  brought current first, 774 → 776 after a read of its far route, about 23 min; staging stopped after). Opened beside
  49a.4's take. Sees / Wrong / Sure:
  - E16 wading: the same walker (the box with the controller) standing in the lake's west shallows in Play, the water
    at the same level round it, the same rim; it stands, not swims (the shallows are under 0.6 of its height). The
    far hills at the horizon differ by a few pixels (the far cache rebuilt). No floating box: no body floats (§8
    49a.6 #1). Wrong: the plain look. Sure: high. Swimming, floating and climbing out are not in any picture
    (motion, and no picture puts a walker in deep water): unverified by eye, proven by the unit tests.
- **Stored beyond W1–W7 and W3b**: the four optional controller fields, which the row asks for ("its numbers data on
  the controller with engine defaults"); nothing else (no save section, no command field). No D-row opened or closed.

### 49a.7 close fixes

The review's should-fix rows, fixed in its order (each test run broken once; defaults in §8 "49a.7 close fixes"):
- **D901** (efecaa47): the world's edge holds the settle's liquid as a wall. `regionFilesColumns` (voxel
  `region-file.ts`, also the sea mask's box now) given by the ports (`voxel-shipped.ts`, the editor's `RangeWorld`,
  Play's wrapper) as the connection's `columns`; `SettleWorld.outside`. Test `tools/voxel-bench/fluid-settle.test.ts`
  (real streamer and workers): a pit dug in a sea bed at the world's corner, and a river channel open to the edge,
  sleep within 400 ticks (6 and 3), 200 ticks more write nothing, no water past the edge. Broken: 11,231 and 2,111
  cells still active at 400 ticks, the overlay at 15,100 and 2,178 cells and growing.
- **D902** (672eec07): the flood runs over the surface row's 0.5 m cells (a column's cells a 16-bit word); the mask is
  unchanged; a mixed sea column keeps the cells joined inside its chunk to the chunk's open sea columns. Test
  `liquid-derive.test.ts`: a one-cell dike inside a 2 m column, the polder and the dike column's far side dry. Broken
  twice: the old flood marks the polder sea; the new flood without the cell read composes the far side.
- **D903** (3eff6ddf): a gas is open to the flood and the composition (`isGasRole`), the sea takes its place. Test:
  fog over the whole bay, the bay sea under and in it, the fog over the level kept. Broken: the bay is not sea.
- **D904** (4e8887af): a waiting cell's own rate share (`settle-rate.test.ts`: two sheets of a tick's looks each, the
  lava looked at on odd ticks only; every lava cell moves in 200 ticks; broken: 0 of 8,192). A rate of 0 sleeps.
- **D907** (c8fd0c65): `SETTLE_SEARCH_CELLS_PER_TICK` = 65,536 bounds the looks' searches (test: a 64 × 64 surface a
  step off level, 65,641 read at most a tick, asleep after 96 ticks; broken: 4,198,716 in one tick).
- **D909** (2498259a): a river refills only the world its scene names (`voxel-worlds.test.ts`, the hosts' own
  `setWater` heard: a 1, b 2; broken: a 3, b 3).
- **D906 in part** (at the check's red, below): a stacked world's floor (its lowest listed stack, `WorldColumns.minY`)
  bounds the sea's composition on every reader (`SeaChunkSource.floor`: the page, exports; the far build's
  `FarWorldSource`) and the settle (a wall under it). `sea.test.ts`: a void column is sea down to the floor, not past
  it (broken: sea in the chunk under the floor). A column world still composes to the bottom: the row stays open.
- **Left open**: D906 for column worlds, D905, D908, D910, D911 (owner questions or 49b's).
- **Check**: `tools/gate.sh check` 341 s RED at 3e95cc17 (`gate-check-20261201-025921`: 961 of 962 unit files, boot 5
  of 5): `voxel-fluid-formats.test.ts`'s export test timed out at 180 s (186 s; it took 171 and 177 s in the two checks
  before this item and 107 s alone: a real far build and export over HTTP). It joins the slow list with its time
  (178 s; the phase run keeps it); D906's floor added with it. `check --failed` GREEN, 209 s
  (`gate-check-20261201-031659`). The floor's change was run by hand (sea, sea mask, liquid derive, settle, the
  fluid formats over HTTP: green), not by a whole check.
- **Pictures** (`~/.cache/thirdlight-phase49/work/49a.7/fix-pictures/`, L35, L36, E16, L29, 4 of 4 settled in 135 s;
  staging's far cache brought current first, 778 → 780, about 24 min). Opened beside 49a.4's (L35, L29), 49a.6's
  (E16) and 49a.2's (L36). Sees / Wrong / Sure:
  - L35 sea's shore: the same pale blue sheet in the valley's channel to its banks at the sea's level, the same grass
    and dug banks; no change I can see (the town's shore has no thin dike, no fog on the sea). Wrong: the sky black
    (D900), the plain look. Sure: high.
  - L36 sea from far: unchanged, the channel dry past the detail ring (49b.3). Wrong: as before. Sure: high.
  - L29 lake close: unchanged, the same lake, rim and reeds. Wrong: the plain look. Sure: high.
  - E16 wading: the same walker in the same shallows, the same water and rim; the Problems tab reads 2 (was 1),
    which the picture does not say (not looked into). Wrong: the plain look. Sure: high for the scene, the count
    unread.
  - What the fixes change (the edge, a thin dike, fog on a sea, a large lava spill, a river in a second world, the
    search bound) is in no picture and no motion is judged from a still: unverified by eye, proven by the tests.

### 49a.7 phase run

The lead's phase run at f1be8605 (`~/.cache/thirdlight-logs/gate-phase-20261201-032100`, 3,126 s, memory peak 10.4 GB)
was RED on unit and pictures:
- build done (24 s); lint clean (88 s); boot 5 passed (28 s).
- unit RED (519 s): 987 of 993 files passed, 4 skipped, 2 failed: `tools/voxel-bench/relief.test.ts` and
  `relief-ring.test.ts` (both on the slow list, so no check ran them since 48's phase run).
- perf (recorded, never gating): page heap 670 MiB, GPU 1,080 MiB; the GPU measurement failed ("no GPU frame times
  arrived (0 in a second)").
- pictures RED: 50 of 52 taken and settled (2,379 s); E12 "did not settle: no far node drawn", L3 "did not settle: the
  light volume". L34 settled but the bench refused it (no voxel surface in the frame).

Causes and fixes (phase-fix agent):
- **Relief units: main's one roof path, not 49a** (d3cde167, D912). Both files pass at 977768f1 and fail at 79743089
  (D829's fix on main, after 48's phase run), run in a scratch worktree at each. With every roof closing down onto its
  wall, a supported roof's floor lies back to back on the wall's top face. `baseCreaseRule` (`base-surface.ts`) fixed
  a face's corners and edges where a plane cell touched them, but the points the split adds inside the face stayed free
  and the air cell a slab closes down through was not read: the wall top would move away from the fixed floor (relief:
  "0/127/0=255 0/-127/0=0"). It now fixes every point of a face that looks into a roof cell or that air cell (a point
  rule read at the point). The crack check (`relief-checks.ts` `watertight`) counted triangles along an edge, and two
  sheets back to back share each other's inner lattice edges (×4 against plain ×0 or ×2: no opening); it now sums
  each edge's directed traversals, so only an outline edge counts, and it must run as the plain outline along it.
  Mutations still fail it (dropped triangles; a split that differs by vertex). Both files green alone, with
  `relief-mesh`, the voxel `relief-ring`, `voxel-relief`, `roof-mesher` and `mesh-cases` (65 tests).
- **E12: the far cache behind at the map's start (D865), not the format-4 cache.** The run's E12 found the town's
  cache at revision 842 with the world at 846 and waited its 240 s; a whole build of the 8 km town takes about 23
  minutes (measured: 04:30 to 04:53, one far worker, 842 → 856). Retaken alone on a current cache, E12 settled in 4.8 s
  with 622 far nodes and 11,269 bricks drawn from the format-4 cache: the page's far reader, the far info and the
  routes are fine. The same retake reproduces D865: E12's own eight steps and their undos left the cache at 871 with
  the world at 879 after 121 s (the cache last written at 04:56, revision 871, during the L34 run's undos). On the
  cache current again, a dig and its undo by hand each followed within 4 s, so the trigger is among E12's other steps
  (two materials, a structure, a fog body, a water body and their undos). The world's `follow` (`voxels/far`) reads
  null even after a follow landed: it is no signal. Not fixed here (its cause is still unfound; D865 open with these
  facts). A phase run's pictures on the town reach E12 after runs that may leave the cache behind, so E12 can fail the
  same way until D865 is fixed.
- **L34: no light at night** (29ec13c4). The bench lays a point lamp 2.5 m up in the yard between the trench and the
  camera (`LAVA_LAMP`, only when the lava camera is named; the night preset lights every point lamp; deleted with the
  street lamps after). The old eye's line to the trench ran through the corner of the house south of it; the camera
  now stands at (50, 3.5, −12) in the yard west of the trench. `lighting-cameras.test.ts` proves the lamp in air,
  seeing the trench and the wall north of it, and the camera seeing both. Lighting is unchanged.
- **Perf: the host, as far as a short look tells.** The no-load GPU clock read 89 frames with 90 of 90 completions;
  the measurement then had 0 frame times in its first one-second ballast window, the page drawing (1,037 far nodes).
  No 49a commit touches the measure, its ballast or the timestamp path; the host's load was 6–8 at its start. Not
  rerun (one run a phase).
- **L3** (the cave, "did not settle: the light volume"): lighting's (D852's kind); lighting is not changed in 49a.
- **Retakes** (`~/.cache/thirdlight-phase49/work/49a.7/phase-fixes/`, E12 and L34, 2 of 2 settled in 342 s, staging's
  cache current first). Sees / Wrong / Sure:
  - L34 lava at night: the yard lit warm from the lamp: the trench in the grass with its rim, the lava a flat salmon
    sheet filling it, the brick house beside it with its windows and door, the white house's wall on the left, dark
    beyond. Wrong: the lava reads salmon pink, not orange, and lights nothing (the plain look; its glow is 49b's).
    Sure: high. No earlier take to compare (refused every time since 49a.0).
  - E12 world map: the whole 8 km town from above in the map's frame, drawn from far nodes alone, the house, fog box
    and water ring markers, the Map panel with its switches; as 48's take. Wrong: the Problems tab reads 2 (not looked
    into, as E16's). Sure: high.
- **Run by hand** (no gate): the generators, `npm run build`, `npm run lint`, `node tools/check-docs.mjs`; vitest on
  `relief`, `relief-ring` (bench), `relief-mesh`, `relief-ring` (voxel), `voxel-relief`, `roof-mesher`, `mesh-cases`,
  `lighting-cameras`, `picture-list`, `bench-water`: green.


### 49a.7 the close

- **Picture read** (a fresh agent, the pack `~/.cache/thirdlight-pictures/gate-phase-20261201-032100/`, read.md there):
  52 pictures; 36 as before, 14 changed as expected (the town water's record colour, wet banks, the sea in L35, gables
  smoother since main's D829, L34 lit), 2 unsettled (L3: the light volume, D852's kind; E12: D865, retaken settled).
  L34 and E12 in the pack are the retakes after the fixes (29ec13c4; E12 on a current far cache). No new D-row.
- **Last check** on the final code (801d8791): GREEN, 291 s (`gate-check-20261201-052356`).
- **Closed at the phase end**: D855, D901–D904, D907, D909, D912 moved to `audit-closed.md`; open from 49a: D900,
  D905, D906, D908, D910, D911.
- **Test time**: 9 checks, 9 `--failed`, one whole-check rerun (49a.1's), 3,887 s; the phase run 3,126 s: about
  117 min against the 75 planned (§7). Agent time about 13 hours against 30–45 estimated.
- **Outside the repo**: the host's hourly `~/.cache/clean-disk-tmp.sh` now deletes an empty folder only after 6 hours
  (the cause of the export reds; "Check flake" under 49a.3). The owner is told.
- **Acceptance**: `archive/briefs/acceptance-49a.md` (five questions), published with `tools/review/add-phase.mjs`
  (the page keeps 49a and 48). The merge into `main` and the deploy wait for the owner's word.

### 49b opening

- **three.js**: installed 0.187.0 is the newest (npm `latest` 0.187.0; GitHub r187, 2026-10-30); nothing to assess.
- **The slow list once** (49a's lesson: these files run only in the phase run): all 28 files of
  `tests/slow-unit-files.json` run on this branch at 3f7269a2, four calls on 4 workers in a capped scope (197, 149,
  74, 46 s): 28 green, 314 tests, none skipped.
- **D865 fixed** (e28c61f6). Which commands reach the follow: every command that moves the world's revision goes
  through `save` and then `farAfter` (strokes, structure, fog, water and spline writes, their undo and redo, prop overlay
  writes, plant ops); a structure's place follows by `farFollow`; a material set writes no voxel and moves nothing; a sea
  set skipped its mask while a follow was pending (now it settles the follow first). None of them lost a change. The
  cause was the reader: a page streaming the far field reads far files between a command and its rebuild, and
  `farFile` took the cache, behind only by what the follow held, as stale and built it whole (24 minutes on the town),
  gathering every later change into that build; the follow's own answer was then "being built" (the `follow` with no
  nodes). A probe on a small world with a far read after each of E12's 16 steps counted 9 whole builds. `farStale` is
  now the one test for a whole build (the far route, its files, the fine bake's start, the export, a sea set).
  `tests/integration/voxel-world/voxel-far-follow.test.ts` (over HTTP, real far worker): E12's steps and undos with a
  far read after each; the world moves 10 revisions and the far route's first ask answers the cache at the world's
  revision, the follow named with its nodes, no whole build. Broken (the fix stashed): red, the follow has no nodes.
- **E12 on staging** (`run.mjs pictures --only E12`, a capped unit, 148 s): the town's far cache was current before
  (world and cache 881, no rebuild needed); E12 laid its five steps, dug three strokes, undid all eight, and its far
  read at the end found the cache current in 1.9 s (before: 8 revisions behind after 121 s). After the run: world 891,
  far cache 891, without a manual rebuild. The picture (`~/.cache/thirdlight-phase49/work/49b.open/pictures/E12-world-map.png`,
  opened) against 49a's pack: **Sees** the whole town from above at 60°, 622 far nodes, the house, mist and lake
  markers, the Map panel; **Wrong** nothing new (the Problems badge reads 1 where 49a's read 2; not looked into);
  **Sure** yes, settled in 4.8 s, the jump settled in 53.5 s.
- **Check**: generators (no change), build, lint, docs check; `tools/gate.sh check` at 867ad5dc RED, 300 s (units
  961 of 962 green, boot 5 of 5): `voxel-material-looks.test.ts`, its two compiles of one program differed in where
  `ambientOcclusion` is declared and set; untouched by this work, green in 49a's checks, so it depends on the files
  before it in the shared worker (three's process-wide node state; not traced). Isolated in `vitest.config.mts` with
  that reason; `check --failed` GREEN, 35 s. Test time about 6 min of check, the slow list 466 s, E12 148 s.

### 49b.0

- **Built** (4488928e, c3a4d383): three-adapter `fluid-shader.ts` (the program: `applyFluidShader`, `FluidUniforms`,
  `fluidWaveSum`, `TSL_WAVE_MATH`, `FLUID_TERMS_BY_TIER`, `FLUID_RENDER_ORDER`), `material-library-fluid.ts` (the
  library's fluid side: clock and waves' wind, the tier, holds, graphs held by fluid draws, `meshWater`),
  `material-glow.ts` (`recordGlow` moved), `voxel-liquid-draw.ts` rewritten (`VoxelFluidLooks`, a program a liquid
  material; tops cut into cells; groups by material), `voxel-light-volume-liquid.ts` (the glow grids); project-model
  `fluid-waves.ts` made generic (`WaveMath`, `waveSum`, `waveFraction(s)`; `waveAt` bit for bit as before);
  `WindField.waveSample`; the graph's `fluid` node reads `GraphCompileEnv.fluid`; `MaterialLibrary.fluid`,
  `SceneAdapter.materialLibrary`, the hosts hand it to `VoxelWorldDraws` (the Scene view without holding the clock:
  `fluidAnimated` false, 49b.4's); the adapter sets the tier each frame; a made spline's water wears
  `meshWater()`. **Removed**: `installWaterNodes`, `VoxelLiquidLook`, `LIQUID_ROUGHNESS` (the plain look). Defaults
  in §8 (49b.0). Docs: render spec §1 *The fluid shader* and *Waves*, `voxel-engine.md` §3 *Liquid*.
- **Tests and what each does with the feature broken** (each break once, then put back; log
  `~/.cache/thirdlight-phase49/work/49b.0/broken.log`): `tests/fluid-shader-waves.test.ts` (2): the shader's wave sum
  (`fluidWaveSum`) built as TSL and evaluated on the CPU node by node (constants, uniforms, operators, maths,
  selects; any other node refused) equals the 108 committed `waveAt` answers bit for bit in doubles, and in 32 bits
  stays within 0.17 % of the height scale and 0.0017 of the normal (bound 1 %), 4 km out and an hour in; rows past
  the count are off, 0⁰ reads 1. No WebGPU runs in Node: the WGSL is compiled, not run. Broken: the count switch off
  (every row summed), both fail; one operation of the shared sum changed, the parity fails.
  `packages/three-adapter/src/fluid-shader.test.ts` (6): the built-in look compiles on a real liquid part at each
  tier, the low tier with one colour texture fewer (no scene copy; broken: low refracting, fails); a graph reading
  all ten outputs of the `fluid` node compiles with no problem through the library onto the liquid's draw, reading
  its vertex data and the scene's depth, the same graph on a plain mesh reading neither (broken: the node reading
  zeros on a fluid's draw, fails); a `water` material and `meshWater()` draw the fluid program (transparent, depth
  written, both faces, moved vertices) and the library animates; no plain look is exported (broken: water built as
  a plain standard material, fails); the liquid geometry cuts tops on cell corners and groups by material; a lava
  pool derived from real cells hands the volume one up-facing emitter at its top (3 m, its glow × 16 faces × 0.25 m²),
  none from the same cells not glowing or from no liquid (broken: liquid not written into the glow grids, fails);
  `volumeChunkArgs` leaves the grid on liquid- and gas-only entries (broken: the grid sent, fails).
- **Tests changed**: the WGSL digests of the `water` shader kind re-recorded (`test-wgsl.ts`, `vertex-paint-draw.test.ts`:
  its program is the fluid shader's; every other kind unchanged); `wgslRenderer` hands the backend its renderer (the
  depth copy asks it); `voxel-chunk-view.test.ts` reads the liquid's faces and its program's order;
  `voxel-light-volume-glow.test.ts` builds the look watch with its grids. None archived.
- **D911** narrowed (its row: the noise and the time term now the CPU's; the zone map and the clock remain); **D913**
  opened and fixed (a liquid- or gas-only batch reset the volume's grid of its chunk to air). Stored beyond W1–W7 and
  W3b: none. The bench's lava carries a fluid block (bench data).
- **Pictures** (`~/.cache/thirdlight-phase49/work/49b.0/pictures2/`, 11 of 11 settled in 282 s; the first take,
  `pictures/`, had E3 unsettled (the Scene view kept drawing for the held fluid clock: fixed, `fluidAnimated`) and
  the engine's detail pattern at full slope (blotches of sun glint over every surface: read at a normal map's slope
  since). Staging's far cache followed the runs (D865 fixed). Opened beside 49a's pack
  (`gate-phase-20261201-032100`). Motion is unverified (stills). Sees / Wrong / Sure:
  - L29 lake: the lake now varied blue with soft lighter streaks (the sky in the moving normals), a pale band along
    every shore where the bed shows through shallow water; the same rim, reeds and level. Wrong: the shallow band
    reads pale grey-white rather than clear water over its bed (the dug rim's grey under a light tint). Sure: high.
  - L30 river: the river blue with streaks along its course, a pale stepped band at its near bank (the cut cells'
    edges through shallow water). Wrong: the stepped bank edge shows more than before. Sure: high.
  - L31 fall: the strip of steps down the slope now pale grey-blue and see-through. Wrong: still reads as stairs (no
    fall sheet or mist: 49b.1). Sure: high.
  - L32 under the lake: sky and the far hills through the surface, the bowl's terraces; a sliver of surface at the
    upper left. Wrong: seen from below the surface draws no tint (49b.2's). Sure: high.
  - L33 waterline: the surface edge-on as a pale line at the horizon, the bowl's bed below it clear (the eye just
    under the moving surface this take; the first take, the eye just over it, showed the bed through a blue tint).
    Wrong: no waterline split (49b.2). Sure: high.
  - L34 lava at night: **the lava glows** and lights the trench's walls orange and the far house red (dark before);
    its sheet reads salmon-white at the middle (its strength-4 glow past the tone curve). Wrong: not orange at its
    middle. Sure: high.
  - L35 sea's shore: the sea a lighter blue with a fine glinting texture to the valley's banks. Wrong: the sky black
    (D900). Sure: high. L36 sea from far: unchanged (no far water, 49b.3). Sure: high.
  - L26 reeds: the pond inside its kerb a deeper blue with sky streaks, the reeds standing in it. Sure: high.
  - E3 water body: the selected lake in the yard's hollow drawn in the fluid look (blue, lighter at its rim, still:
    the Scene view does not animate it yet). Sure: high. E16 wading: Play, the walker in the lake's shallows; the
    lake in the fluid look with sky streaks; the Problems badge reads 3. Sure: high for the scene, the badge unread.
  - D362 (TAAU on blended draws): the liquid writes depth and motion, so a still view resolves; nothing smeared in
    these stills; motion unverified. Reflections from SSR: which tier the pictures draw at was not checked; nothing in
    them shows a reflection of an object.
- **Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` at 932df72d RED, 305 s
  (`gate-check-20261201-170325`: 960 of 964 unit files, boot 5 of 5): the four program-digest tests held the `water`
  kind's digest recorded before the last shader change (the wave fractions, the detail slope); re-recorded, `check
  --failed` GREEN, 40 s (`gate-check-20261201-170843`).

### 49b.1

- **Built** (2000deb5, and the docs and bench commit after it): three-adapter `fluid-ripples.ts` (`RippleField`: a
  `CameraWindow` of 256² × 0.125 m, one pair of `WindowTargets`, one compute step a frame of a damped wave equation
  from `rippleStepSteps`, the interaction field's state texture read at each texel's centre (`moverPushSteps`), each
  splash a ring (`ringSteps`); runs only while a fluid is drawn and something presses or splashed in the last 5 s;
  `fluid-ripples-reference.ts`, the CPU reference in plain arithmetic, test-only); `InteractionField.changing`,
  `motionTexture`; the material library's fluid side holds the field (`LibraryFluids.ripples`, `rippleFrame`, run after
  the interaction field's pass); the fluid shader reads it (tops' normals × `foam.interaction`, foam where it is
  steep) and the graph's `fluid` node's ripple outputs read it in both stages (no longer flat). Runtime
  `fluid-effects.ts` (`FluidEffects`: splash, wake, mist requests with `source: 'fluid'` and `fluid { kind, strength
  }`, after each step's fluid events), `VoxelWorlds.afterPhysics` and `fallsIn`, `RuntimeWater.insideNow`; the page
  rings the ripple field from a splash request. Project-model `fluid-effects.ts` (`FLUID_EFFECT_IDS`, `FLUID_EFFECTS`:
  splash 40 droplets and a ring of 20 foam puffs, wake 6 flecks, mist a looping 24/s soft rise in the wind; billboards
  with the player's default sprite, no texture or model); the Basic Kit's `pack.json` ships them as three `setEffect`
  commands (written by its build script; pack bytes 656,457 B unchanged, 12 commands; `packIds` knows `setEffect`).
  Defaults in §8 (49b.1). Docs: render spec §1 *Ripples*, `voxel-engine.md` §3 *Liquid* and *Effects on fluids*, §6
  row 4's users, the MCP tool docs' kit contents, the reference regenerated, `docs/pictures.md` E16.
- **Owner stop** (§8 49b.1 #1): a fluid's own switches for its splash, wake and mist (off, or another asset) are not
  in W1; every fluid plays the engine's three. What it needs is listed there.
- **Tests and what each does with the feature broken** (each break once, then put back; log
  `~/.cache/thirdlight-phase49/work/49b.1/broken.log`):
  - `tests/fluid-ripples-parity.test.ts` (4): the pass's per-texel TSL (`rippleTexelNode` with its push from
    `moverPushSteps` and `ringSteps`) evaluated on the CPU node by node (the evaluator 49b.0 wrote, moved to
    `tests/support/tsl-cpu.ts`; no WebGPU in Node: the WGSL is compiled, not run) equals the plain-arithmetic reference
    step within 10⁻¹² relative in doubles and 10⁻⁵ m in 32 bits, on 22 texels (under a walker, on two rings, calm, at
    the edge and where the window's two-cell move brings in nothing); the reference: a ring reaches 2 m in a second and
    not 4 m, the same both ways, its energy under 1 % after 4 s more; a walker moving at 1.5 m/s ripples behind it, one
    standing makes exactly none; the ripples stay on the ground as the window follows a moving eye. Broken: the
    Laplacian's 4h as 3h, or the ring at its distance not its band: the parity fails.
  - `packages/three-adapter/src/fluid-ripples.test.ts` (3): no pass and no bytes until something presses, a pass a
    frame while a walker moves, rest after 5 s quiet, a splash alone wakes it, no fluid drawn lets it rest, nothing on
    WebGL 2; the pass's WGSL (one store, five loads, one sampled read of the interaction field, a loop, rgba16float);
    the fluid program with the field reads one more texture and four or more more sampled reads, and a graph's ripple
    outputs reach the field's texture in both stages (flat without one). Broken: the shader ignoring the field, or a
    pass that never rests: each fails.
  - `tools/voxel-bench/fluid-physics.test.ts` (3 new, with the real runtime, Rapier and streamed region files): a
    gravity body dropped in splashes once (at its point, on the surface, strength over 0.5), one let down 5 cm onto the
    surface throws none, the player's step off the bank splashes once; a swimmer crossing at 2 m/s leaves 16–20 wakes
    over 9 m, mostly 15 ticks apart, on the surface in the lake; one that stops leaves none in its last 2 s, one carried
    along the river none; a pool on a raised block throws mist at its four falls' feet (on the ground, 0.5 m out) when
    the camera is near, stays without stops for 2 s more, and none 24 m+ away by the still lake. Broken: a splash pushed
    twice, a splash on every entry, a wake while still, a wake against the ground not the flow, mist with 64 m reach,
    the velocity read over two steps (D914): each fails its test.
  - `tests/fluid-effect-assets.test.ts` (3): the three are valid effects with the engine's ids, compile with no
    diagnostic, name no texture; on the CPU evaluator the splash's 40 droplets rise over 0.3 m, die at the surface and
    the effect ends, the wake's 6 flecks stay on the surface, the mist loops; the kit's `pack.json` ships exactly them.
    `packages/backend/src/packs.test.ts`: adding the kit over HTTP stores the three as shipped. Broken: the pack without
    its `setEffect` commands (both fail), the spray without its kill at the surface (fails). The build script's line
    removed alone changes no shipped byte (passes: the file is what is checked).
- **Tests changed**: `fluid-shader-waves.test.ts` (its evaluator moved to `tests/support/tsl-cpu.ts`), the `water`
  kind's program digests re-recorded (`test-wgsl.ts`, `vertex-paint-draw.test.ts`: its program reads the ripples),
  `packs.test.ts` (the kit's commands may be `setEffect`). None archived.
- **D914** opened and fixed (49a.6's fluid event speed read over two steps); **D915** opened (the effects' particles
  draw as squares without a texture). Stored beyond W1–W7 and W3b: none (the effects are the kit's content, made by
  existing commands; the request's `fluid` field is a runtime message).
- **Pictures** (`~/.cache/thirdlight-phase49/work/49b.1/pictures/`, E16, L29, L31, 3 of 3 settled in 124 s; staging's
  far cache followed, staging stopped by the run). Opened beside 49b.0's (`pictures2/`). Motion is unverified (stills).
  Sees / Wrong / Sure:
  - E16 wading: the walker has walked from the shallows into deeper water (the box now stands half under, further out
    in the lake), the follow camera behind it; a trail of pale flecks on the surface behind it toward the shore (the
    wake's puffs); the surface round it the fluid look as before. Wrong: the flecks read as flat white squares, not
    foam (D915); the ripples are not to be told apart from the detail pattern in this still. Problems badge 2 (was 3,
    not looked into). Sure: high for the walk and the wake's puffs, low for the ripples.
  - L29 lake close: unchanged (no mover, no splash: the field rests). Sure: high.
  - L31 fall: unchanged. The mist is played by the runtime, in Play only; L31 is the page's camera without Play, so no
    picture shows mist (proven by the unit test). Sure: high.
- **Check**: generators (the reference regenerated), build, lint, docs check by hand; `tools/gate.sh check` at 61f958e3
  GREEN, 415 s (`gate-check-20261201-175547`: 967 unit files, 4 skipped, boot 5 of 5; load mean 15.6 on the shared
  host). Test time about 7 min of check, 124 s of pictures, the touched files run by hand while building.

### 49b.2

- **Built** (f37207f3, 14a64c2c, 18edafcc, 46dc9549): voxel `liquid-eye.ts` (`liquidEyeIn`, `liquidSurfaceOver`),
  `water/ambient.ts` (`surfaceSoundsIn`), `liquidTopOf` exported; three-adapter `fluid-underwater.ts` (`Underwater`:
  the eye's sources, the pass's uniforms and node, `causticPattern`, `UNDERWATER_TERMS_BY_TIER`), the library's fluid
  side holds it, `VoxelChunkView.liquidEye` and the chunk draws' kept runs, `VoxelWorldDraws` a source, the post plan's
  `underwater` stage after the fog volumes (`PostPipeline.update` takes the key light), `fluidWaveHeightAt`, Snell's
  window in `applyFluidShader`, `SceneAdapter.underwaterEye`; game-host `audio-buses.ts` (`makeMixerGraph`,
  `muffleSettings`), `GameAudioOwner.setMuffle`, host-audio's `listenerMuffle`; runtime `fluid-ambience.ts`
  (`FluidAmbience`, `poolAmbient`), `AudioMixer.ambientPlay`/`ambientStop`, `VoxelWorlds.surfacesIn`; project-model
  `fluidSoundsById`. Defaults in §8 (49b.2). Docs: render spec §1 *Under a fluid*, `voxel-engine.md` §3 *Under a fluid*.
- **Tests and what each does with the feature broken** (each break once, then put back; log
  `~/.cache/thirdlight-phase49/work/49b.2/broken.log`):
  - `tools/voxel-bench/liquid-eye.test.ts` (2): on chunks the real derive made, a lake 26 rows deep across two
    section tops and a chunk top: the surface found from deep in the lower chunk, in and over its partly filled top
    cell, over the water within the reach and not past it, none in the wall or outside; a sweep of every point against
    a reference read of the cells (over 300 inside); a pool on a block: in it and at its lip, none in the air the fall
    pours through. Broken: no join across runs, the lake fails; no answer over a surface, both fail.
  - `voxel-chunk-view.test.ts` (1 new): the view's eye from its drawn chunks' runs, the surface as a world height, with
    its root moved up and turned; a pool walled in and covered (no face drawn) still holds the eye. Broken: runs kept
    only for parts with faces, the covered pool fails (first try passed: the pool still poured at a side; walled in).
  - `fluid-underwater.test.ts` (4): the eye from the views (one holding it before a nearer surface under it; the
    pass's fog, density, caustics and scale from the fluid; shafts off at low; the sun's share and the dusk light; no
    eye far over: at rest; present only while a view draws liquid); a fluid with caustics off draws none; the pass
    compiles into an output program (the depth read, 32 sine/cosine terms of the waves, the shafts' 12-read loop,
    Worley cells, `fwidth`); the surface from below compiles with Snell's window at every tier. Broken: the first
    view's answer taken (no inside first), fails; shafts on at low, fails.
  - `tests/fluid-underwater-waterline.test.ts` (1): the pass's waterline at the near-plane points of nine columns of a
    camera 4 km out (a swell and a lake's waves, three clocks) evaluated on the CPU node by node equals the surface
    plus `waveHeightAt` bit for bit in doubles, within 1 % of the swell in 32 bits; each column's nine rows split as
    the CPU says (rows on both sides). Broken: the height read at the still point (no steps back), fails.
  - `game-host/src/audio-muffle.test.ts` (4): the cutoff by state (out and at 0: 20 kHz; 1: 250 Hz; 0.7 about
    930 Hz; monotone; past 1 held); the owner's graph puts a low-pass on sfx and voice only, open until told, gliding to
    the fluid's cutoff and back; a muffle told before the context is its first setting; a context with no filters plays
    unfiltered; the host tells the owner only on a change. Broken: the filter on the music bus too, fails; told every
    frame, fails.
  - `runtime/src/fluid-ambience.test.ts` (2): pooling (two falls in one cell at their middle, nearest first, a liquid
    naming no sound or a fall under 1 m: none; 20 pools: the nearest 8); loops started and stopped as the set changes,
    negative handles, the scripts' state untouched and their first handle still 1. `fluid-physics.test.ts` (1 new, the
    real runtime, Rapier and streamed region files): near the block, the river and the lake, 8 loops (more pools
    sound): the block's four falls pooled into one at (−14.5, 4, 10), six along the flowing river, one at the lake's
    west shore; standing still nothing more starts or stops. Broken: no pooling, both fail (four falls); no bound,
    both fail (10 loops).
- **Tests changed**: the `water` kind's program digests re-recorded (`test-wgsl.ts`, `vertex-paint-draw.test.ts`:
  its program draws Snell's window); `fluid-physics.test.ts`'s water carries a sound set and its harness keeps the
  audio commands. None archived.
- **Pictures** (staging, capped scope; 3 of 3 settled in 103 s, `~/.cache/thirdlight-phase49/work/49b.2/pictures/`;
  L32 and L33 again after the caustics' gain, 2 of 2 in 94 s, `pictures2/`; a probe with caustics × 20,
  `probe-caustics/`, code put back). Opened beside 49b.0's (`49b.0/pictures2/`). Motion and sound unverified. Sees /
  Wrong / Sure:
  - L32 under the lake looking up: the bowl's terraces tinted blue-grey and fading into a deep teal fog; the far
    bank, a green hill in 49b.0, gone into the fog; overhead the surface shows a bright pale window (the sky through
    Snell's window) with a soft wave-bent edge and teal outside it (the mirrored water); faint light bands on the near
    terraces. Wrong: caustics barely show at the default strength under the fog (their web is plain only in the × 20
    probe); the window reads white and blobby (detail normals at full bend from below). Sure: high for fog, tint and
    window; low for caustics and shafts.
  - L33 at the waterline: the split across the picture with a thin dark line, sky and hill clear above it, below it
    the bed tinted teal and fogged (49b.0: no split, the bed clear); the two takes split at different heights (37 % and
    near the top, following a crest's arch: the clock moved). Wrong: between the split and the far edge-on surface a
    wide flat grey-teal band (the underside mirrored, unlit). Sure: high.
  - L29 lake close: as 49b.0 (the eye far over the water draws no pass). Sure: high (looked at; no pixel diff tool on
    the host).
- **Stored beyond W1–W7 and W3b**: none (the sound set is W1's; ambient loops and the muffle are runtime messages).
  No D-row opened or closed.
- **Not built**: caustics on the ground under shallow water seen from above (cut, §8 49b.2 #7); the eye in mesh water.
- **Check**: generators (the reference regenerated), build, lint, docs check by hand; `tools/gate.sh check` at c8024f9b
  GREEN, 376 s (`gate-check-20261201-190002`: 972 unit files, 4 skipped, boot 5 of 5; load mean 20.5 on the shared
  host). Test time about 6 min of check, 5 min of pictures, the touched files run by hand while building.

### 49b.3

- **Built** (e8d7c8d5, 028412b4, 4e39320b and the docs commit): `@thirdlight/voxel` `far-liquid-build.ts` (`FarLiquidTops`, `farLiquidParent`, `farLiquidLevels`, `farLiquidRects`); workspace `farColumnNodes` takes each region column's tops from the chunks its nodes read (no second read), `buildFarCacheInto` writes every level's channel, `voxel-far-liquid-build.ts` `rebuildFarLiquid` (a changed node column read from its top down until every cell column found its top; its channels and ancestors' written into `Q`, the rest carried); `farCacheStale` builds a cache without the channel again; the far follow gathers liquid-only chunks apart (`FarFollow.add(…, liquidOnly)`), `rebuildFarWorldCache(…, liquid)` builds no node or brick for them; the backend's worker and runner pass them. Page: `regionFarSource` reads `Q` past `FAR_LIQUID_LEVELS` (the far route, Play's route, exports), the far field reads a brick node's channel with it and the far brick job decodes it into rectangles beside its bricks; a node of water and air draws its surface alone; three-adapter `voxel-far-liquid.ts` (`FarLiquidView`, owned by `VoxelFarView`; looks from `VoxelFluidLooks.farLook`), the near cover's `levelZero`. Stats: `far.water`, the bench's `farWater`. Defaults in §8 (49b.3). Docs: format spec W7, render spec §4 *The far fluid draw*, `voxel-engine.md` §3 and §6 row 3.
- **Tests and what each does with the feature broken** (log `~/.cache/thirdlight-phase49/work/49b.3/broken.log`):
  - `tools/voxel-bench/far-liquid-channel.test.ts` (slow list, 32 s): real far builds on disk; the hilly world's small lake (1,432 liquid 2 m columns) and the town under a sea 1 m over its ground (the far build composing it from the world's mask: 3,387 of 4,096 columns, every mask column at the sea's height, houses and fences standing out), every lowest-level channel column against a reference that reads the cells column by column; the coarsest level holds water. Broken: a 2 m column water only where half its cell columns are: 57 hilly columns differ. (Broken: the first liquid cell column's surface, not the highest: both pass, the lake and the sea are flat; the highest rule is held by the made case below.)
  - `packages/voxel/src/far-liquid-build.test.ts` (4, in the check): the top rule on made cells (the highest surface of a column, mist and an opening seen through, a roof and a cave's ground not), a full top cell on a node's top face, the parent's rule and levels, rectangles cover each column once, the far brick job hands back a node's rectangles.
  - `tests/integration/voxel-world/voxel-far-liquid-follow.test.ts` (real backend over HTTP, its far worker): a dug pit rebuilds 3 nodes and their bricks; water filled into it rebuilds 3 channel nodes, 0 nodes, no brick, every `L` and `B` file byte for byte, the `Q` files written, the pit's column 248 eighths in the water; its file served by the far route and by Play's; the undo the same, the column gone. Broken: no change taken as liquid-only: 3 nodes built, fails. (The first picture run found Play's route refusing `Q` files, the far field there drawing nothing: fixed, 4e39320b, and this test now reads Play's route.)
  - `packages/three-adapter/src/voxel-far-liquid.test.ts` (2): a far change's rectangles draw one quad at the surface (3 m, 12 by 8 m) in the record's deep colour and roughness, a node of water alone no node draw, a record's change makes it again, removed takes it away; the program compiles (the look attribute, the cover's 3D texture, a discard). Broken: the far view handing the liquid view no change: fails. (Broken: no hiding where level 0 draws: passes; the hiding is judged from pictures.)
- **Tests changed**: `voxel-far-liquid.test.ts` (a built cache holds an empty channel; a format-3 cache is built again), `voxel-far-fine.test.ts` (a format-2 cache is built again for its channel), `voxel-sea.test.ts` (the breach rebuilt with `rebuildFarWorldCache`, the channel with it, equal to a whole build), `voxel-far-view.test.ts` (the cover's `levelZero`). None archived.
- **D783 fixed; D782 narrowed** to gas (the stream mips', far nodes' and fine bricks' liquid cells are read by no draw; the far ground fields' water fields still read the far nodes' liquid as of their last geometry build). **D916 opened** (below). Stored beyond W1–W7 and W3b: none (the channel is W7's; `levelZero` and `far.water` are runtime messages).
- **Staging**: both worlds' far caches built again for the channel (the 8 km `far` 19:55 → 20:24, 30 min at the 10 GB cap); 13 level-2 nodes hold water at rest (the town's ponds), 113 with the bench sea set (`seaprobe.mjs`). A first picture run hit its 540 s timeout mid-way (L5 refused: Play's route, above) and left the bench water's entities (lake, river, fall, five lamps: deleted by hand through commands) and the lake bowl and lava trench dug (left: later runs say "there already" and take the same pictures).
- **Pictures** (`~/.cache/thirdlight-phase49/work/49b.3/pictures/`, 4 of 4 in 268 s; L29 again alone, `pictures-L29/`; a probe in red, `probe36c/`, proved the far water draws, code put back). Opened beside 49b.0's (L35, L36), 49b.2's (L29) and 49a's pack (L5). Sees / Wrong / Sure:
  - L36 sea from far: **the sea now shows from 660 m**: a light blue flat band filling the valley from its bend out to the world's edge, its banks following the valley's sides; the grass round it as before. Wrong: the sky black from the horizon up (D900); the far water reads a light sky blue, not the black (it reflects the environment, not the black backdrop). One flat colour, no detail. Sure: high.
  - L35 sea's shore: the near sea as before (textured, glinting); past it, where the valley runs on toward the edge, the far sea now drawn as a paler, flat, almost white-blue sheet up to the horizon line, where 49b.0 showed the valley's far banks and floor dry. Wrong: the seam reads as a straight light band where the near sea ends (the detail ring's chunk edge): the far sheet is lighter and flat (the far look, fog) against the near's darker glinting water. Sure: high.
  - L29 lake close: the lake as 49b.2; behind it, the river past the detail ring is now a thin pale water line where 49b.2 showed a dotted dark row (its bed). Wrong: the main pack's L29 was refused by its counts (D916), the retake alone too, though the picture draws the scene. Sure: high for what it shows.
  - L5 far view: no change seen (no far water in its frame; the town's ponds lie inside the detail ring). Sure: high.
  - D900: the far water does not read the black sky. Medium and high: not taken (the bench takes low).
- **Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` at e23a3e58 GREEN, 340 s (`gate-check-20261201-210717`: 975 unit files, 4 skipped, boot 5 of 5; load mean 10.9). Test time about 6 min of check, about 25 min of pictures and probes, a 30 min far rebuild of staging.
- **Not built**: the sea's horizon past the far nodes (cut, §8 49b.3 #5); far water in fine nodes (levels 0–1, worlds baked finer than 2 m) and the mesh fallback; the page refreshing only the channel of a liquid-only change (the far field reads the changed ancestors' nodes again as for any change; the backend builds no node).

### 49b.4

- **Built** (6fda87ce, f0c6cc83, b036f0d9, 8791fe62, fa57efb3, c31f26d3, ba1ef4ea): project-model `fluid-presets.ts`
  (`FLUID_PRESETS`, `fluidPreset`, `liquidPresetMaterial`, `presetIsFull`) and value subpaths `voxel-fluid`,
  `fluid-presets` for the editor (their own boundary commit); editor `session/fluid-edits.ts` and
  `ui/material/FluidCard.tsx` in the voxel section of a liquid; `MakeMedium` opens the presets; `session/world-water.ts`,
  `ui/water/WorldWaterFields.tsx`, a body's Source switch; the `voxelWorld` descriptor's two height handles (a scene
  height with no value draws no ring); the Sculpt rail's Water table preview (`VoxelStroke.waterTable`, the arming's
  `waterTable`); the Flow rail (`flowGuideCreate`, the fill gesture's `flow` kind, `voxel-flow-arrows.ts`, the worker's
  `flowArrows` message, voxel `water/flow-arrows.ts` `flowArrowsIn`); the Scene view's moving fluids
  (`fluidAnimated` on, `ViewMarks.ask/begin/asked`, `MaterialLibrary.animated(besidesFluids)`). Defaults in §8 (49b.4).
  Docs: `voxel-engine.md` §6 row 8, `docs/pictures.md` (E17, E18, 54 pictures), the component reference regenerated.
- **Tests and what each does with the feature broken** (log `~/.cache/thirdlight-phase49/work/49b.4/broken.log`):
  - `tests/integration/voxel-world/voxel-fluid-editor.test.ts` (9, a real backend over HTTP, a world on disk; each
    control's edit built by the editor's session function): all 35 fields of the block set by their control's value,
    read back from the files and cleared to nothing (the record ends as made); each preset applied (a full block, its
    colours; lake after acid takes the glow away; a field changed after keeps the preset's name); a graph material's
    graph copied in and the built-in look back; a material made from each preset; a body's Source on and off; the sea
    and the table on at the object's height, changed, off, a terrain liquid refused; both rings dragged (their grips,
    the commit sent, snapped to 0.25 m) and no ring on a world with neither; a dig armed with the preview on carries
    `waterTable` and its water box lies under the table, off stays dry, an Add carries none; a flow guide laid (one
    scene change, no voxel) and the arrows over a bench-generated pond: none still, along the stored guide (+x, the
    point form's answer at each, full speed at its middle). Broken: a preset keeping the old glow (2 fail); the unset
    ring guard gone (fails); the stroke never sending the preview (fails); the arrows read without the guides (fails).
    (A group left empty by a clear passes broken: the backend's canonical form drops it.)
  - `voxel-fill-tool.test.ts` (1 new, the brush tool with a fake pick in Node): the arrows read round the pointer, not
    again under 2 m, a drag sends one `createEntity` of the guide, read again 0.6 s after it was made, gone on another
    rail.
  - `tests/scene-view-fluids.test.ts` (3): the marks' frames (a fluid alone leaves the signal at 0; a fade beside it
    holds it until it stops); the Scene view's liquid holds the clock and asks with `animated(true)`; no editor source
    names the settle (`FluidSettle`, `WorldSettle`, `settleStep`, `VoxelWorldHost`). Broken: fluid frames counted
    (fails). `fluid-shader.test.ts`: with the wind held the mesh water's library is animated, not besides fluids.
    Broken: the fluids counted besides (fails). `picture-list.test.ts`: the list's bound 54.
- **Pictures** (yard and staging, capped units; `pictures/` E3 of four, `pictures2/` E17, `pictures3/` L34 and E18, all in
  `~/.cache/thirdlight-phase49/work/49b.4/`; the first E18 did not arm (the Guide tile not clicked), the second did not
  settle (the screen's pointer kept moving): the screen fixed. Staging's far cache current before (1051) and after
  (1078, the bench's steps and undos). Opened. Motion unverified (stills). Sees / Wrong / Sure:
  - E3 water body: as 49b.0's (the lake blue with sky streaks, lighter at its rim, its ring); the Inspector's water
    section now shows Source (off); the picture settled with the fluid moving. Wrong: nothing new. Sure: high.
  - E17 Fluid card: the lake beside the water material's Inspector: Fluid, the preset Lake with Apply, "Started from
    Lake", the look on the built-in fluid look, Look open with "10 set" (deep and shallow colour swatches, absorption
    0.15 … fresnel 3, glow off), each set field's × beside its label. Wrong: the asset pickers' "— the engine's own —"
    is wide; the Waves group is below the fold. Sure: high.
  - E18 Flow rail: the world mode's Flow rail (Guide armed; speed 1, width 4, falloff 4), the status "Flow guide made…",
    14 thin blue arrows over the lake all pointing the drag's way (west to east), the pointer's cross on the water.
    Wrong: the arrows are faint against the water; the drag's end met the far bank, so the stored guide rises 1.5 m
    (`{at: [8, 1.5, 2]}`). Sure: high.
  - L34 lava at night (preset at 0.8): the trench's sheet a pale peach-orange, its rim lit warm; against 49b.0's
    salmon-white (4) less white, against the 1.5 probe (salmon-pink) more orange. Wrong: still pale at its middle, not a
    deep orange; the walls lit a little less than at 4. Sure: high for what it shows; whether it reads as lava is the
    owner's.
- **Unverified**: a real pointer on the sea's and the table's rings, on the table preview's switch and on the card's
  fields past the preset (proven by the session functions over HTTP and a fake pick); the Flow drag and the preset
  were done with the browser's pointer in E17 and E18. Fluids moving in the Scene view (stills). Stored beyond W1–W7
  and W3b: none. D910 fixed (8791fe62); no D-row opened.
- **Check**: generators (the component reference regenerated with the descriptor's handles, committed with them),
  build, lint, docs check by hand; `tools/gate.sh check` at 8c3c880d RED, 353 s (`gate-check-20261201-220313`: 976 of
  977 unit files, boot 5 of 5; load mean 14.1): `voxel-sea.test.ts`, two far-route reads "fetch failed" (ECONNRESET)
  in the shared worker, untouched by this work and green alone: isolated in `vitest.config.mts` with that reason (the
  same kind as `voxel-guide.test.ts`); `check --failed` GREEN, 58 s (`gate-check-20261201-221015`). Test time about 7
  min of check, about 9 min of pictures (three runs), the touched files run by hand while building.

### 49b.5

- **Built** (92051f6a, 1d6f3714): project-model `FluidTierSettings` and the tier table's `fluid` row, `levelLighting`'s
  `fluid`, `FLUID_RIPPLE_BUDGET_BYTES_BY_TIER`, `FLUID_RIPPLE_TEXEL_BYTES`, `SCENE_COLOUR_BUDGET_BYTES_BY_TIER`, the frame
  budget's `settleCellsPerTick`; shared `MEMORY_BUDGET_IDS` + `fluidRipples`, `sceneColour`; three-adapter: the fluid
  shader, the voxel liquid draw, the library's fluid side and the underwater pass read the tier's row
  (`FluidLibrary.terms()`), the shader's vertex stage sums the tier's `waveRows` (`fluidWaveSum(…, rows)`,
  `fluidGraphInputs(…, terms)`), `RippleField(interaction, texels)` with `size` and `resize`, its bytes registered under
  `fluidRipples`. Removed (moved): `FLUID_TERMS_BY_TIER`, `FluidTerms`, `FLUID_REFRACTION_SCALE`,
  `UNDERWATER_TERMS_BY_TIER`, `UnderwaterTerms`, `RIPPLE_TEXELS`. Defaults in §8 (49b.5).
- **Docs**: the manual's `features/voxel/fluids.md` and `features/voxel/fluids-in-games.md` (the chapter's index, water,
  materials and limits pages, the lighting tiers' line in `features/debugging.md`); MCP `tool-docs.ts` (a Fluids
  paragraph in the voxel areas: the block, presets, a graph, `source`, `sea`, `waterTable`, a spline's `flow`, what
  runs in a game); `skills/thirdlight` (SKILL §5, traps); `voxel-engine.md` §2 (*Fluids*: the data), §3 (*Fluids* as one
  account: the surface, ripples, tiers, the sea, flow, the settle, waves, queries and swimming, effects, no buoyancy;
  *Under a fluid*; *Liquid past the detail ring*), §6 rows 1, 3, 4, 5 and 7, §7, with no item ids left in it; the
  render spec's tier rows; the reference regenerated (`limits-project-model-3.md` new: the limits page split).
- **Tests and what each does with the feature broken** (log `~/.cache/thirdlight-phase49/work/49b.5/broken.log`):
  - `project-model/src/quality-levels.test.ts` (2 new, 2 changed): the `fluid` row per tier (low's cheap set, ripple
    sizes powers of two, wave rows within the set, no tier below low, low at least the default count), a level reads
    its tier's row and its own `reflections` lays over it; every tier's `settleCellsPerTick` is the voxel constant and
    its `fluidSettle` slice; the memory rows' bytes and sums. Broken (low refracting and gathering shafts): 3 fail here.
  - `three-adapter/src/fluid-shader.test.ts` (changed): the built-in look at each tier, low one colour texture fewer
    and 2 × (8 − 4) fewer sines and cosines than medium (its four wave rows), high's program medium's. Broken (every
    row summed whatever the tier; low refracting): fails.
  - `three-adapter/src/fluid-ripples.test.ts` (1 new): a material library's field takes the tier's size before the
    fluid programs are made again (medium 256 by default; low 128, high 512, a repeat no change), its targets at
    512² after a pass at high, its bytes within the tier's row and counted under `fluidRipples`, back at low its
    ripples dropped. Broken (no resize at the tier's change): fails.
  - `three-adapter/src/fluid-underwater.test.ts` (changed): no shafts at low from the tier's row. Broken (low gathering
    shafts): fails. `game-host/src/page-memory.test.ts`, `tests/fluid-ripples-parity.test.ts` (its reference at the
    default tier's size) changed for the new rows and names. None archived.
- **The manual chapter test** (`tools/manual-voxel-chapter.test.mjs`), `tools/manual-links.test.mjs`,
  `tools/retired-names.test.mjs`, `tools/gen-reference.test.mjs`, `tools/skill.test.mjs` (after the commit: it reads
  the committed skill): green. `node tools/check-docs.mjs`: green.
- **Perf** (the phase run's perf step alone: `run.mjs headroom --quality low --rounds 1 --copies none --scales none`
  in a capped scope, staging's far cache current at 1078, staging stopped after; the report written beside the
  earlier ones in a copy of the reports folder, `~/.cache/thirdlight-phase49/work/49b.5/perf/perf-report.md`, so the
  close's run still reads 49a's as its previous): low tier, 1280 × 720 at its 30 Hz cap, host load 4.0 at the start.
  | | 49b.5 (92051f6a) | 49a (f1be8605) | 48 (2026-11-30) |
  |---|---|---|---|
  | frame rate, missed / drawn | 30 fps, 2 / 89 | — (GPU measurement failed) | 29.8 fps, 1 / 89 |
  | frame p50 / p95 | 33.1 / 38 ms | — | 33.4 / 36.4 ms |
  | GPU frame | 24.34 ms | — | 12.28 ms |
  | near / far / lighting | 5.07 / 3.18 / 5.28 ms | — | 6.26 / 3.06 / 4.89 ms |
  | shadows / post | not readable / not readable | — | 1.74 ms / not readable |
  | page heap / GPU memory | 671 / 922 MiB | 670 / 1,080 MiB | 579 / 1,034 MiB |
  | world fill | 6.3 s | 10.3 s | 7.2 s |
  The GPU frame is the series' highest (12.3–21.0 ms in the six runs from 2026-11-25 to 49a's start), with near, far
  and lighting inside their earlier ranges: the rise lies outside the measured categories. The measurement names no
  fluid category: the liquid draws go with whatever hides them, the ripple compute and the underwater pass with
  none, so **the fluid passes' share is not separable from this run** (at low: no scene copy, no shafts, the 16 m
  ripple field resting with nothing moving, the underwater pass off over the town). Medium and high not run:
  unverified on target hardware. Recorded, never a gate; one run on a shared host.
- **Check**: generators (the reference regenerated, committed), build, lint, docs check by hand; `tools/gate.sh check` at
  fc3942e2 RED, 331 s (`gate-check-20261201-223944`: 976 of 977 unit files, boot 5 of 5; load mean 10.8):
  `tools/voxel-bench/fluid-physics.test.ts`'s ambient sound test pooled the block's four falls at x −14 for −14.5 (a
  loop keeps the place its first sweep gave it, and that sweep ran while one side's chunk was still arriving; the
  harness waited for the lake and the river only, as the mist test's note already says). Fixed in the test (86b285be:
  it waits for the block's pool and the ground beside its four lips); `check --failed` GREEN, 131 s
  (`gate-check-20261201-224617`). Test time about 8 min of check, the perf run about 4 min.

### 49b.6 close fixes

- **Fixes (agent A)**, each with a unit test run red with its fix taken out (logs `~/.cache/thirdlight-phase49/work/49b.6/broken-*.log`):
  - **Staging drift** (7f631a07): 49b.3's cut picture run had left the lake bowl and lava trench dug in staging's town (`voxel-slice`, world `far`). `tools/voxel-bench/far-world.ts` now runs the generator a chunk column at a time (`farWorldColumnFiller`, `farWorldChunks`; the region writer on it, five columns written byte for byte as before). bench-water `takeOutBenchWater`: the bench's objects deleted, its sea taken off, the ground the digs take set back from the generator's values (`set` strokes, one a value), the lava material deleted; `placeBenchWater` runs it first and refuses a step still there; `run.mjs bench-water remove` by hand. Staging: 6,344 cells set back through the commands (the generator's dug set, equal to the drift's count); proof: five region columns (61,440 chunks: the town's four and the fall's) read cell for cell against the generator's output, 0 differing (before: 10 chunks, 6,344 cells, all in the bowl and trench); again after the picture run below. Tests: `bench-water-cut.test.ts` (real backend, a world of the generator's chunks: placed and left, placed again with every step written, taken out, every dug cell as generated; red without the take-out), `bench-water.test.ts` (sea and objects taken out, a step found after the take-out stops the run).
  - **D916** (7ad90a8b): the settle took a world that had not begun to stream (all-zero counts, nothing pending) as still; the refused takes settled in 20.1 s on zeros (good takes 49–51 s), then waited 31.7 s for the light volume, so the picture showed what the counts missed. Not reproduced with the digs left (`probe-L29-old`: 188 chunks): the late start is not the leftovers'. `lighting-cameras.ts` `shotSettledAfter`: still only from the first sample with a chunk or far node drawn (test red with the rule taken out).
  - **D915** (428da4db): the Basic Kit's `basic-soft-dot` (64 × 64, white, alpha (1 − r²)², ETC1S sRGB KTX2 with mips, 1,556 B, made by `build-basic-kit.mts`, same bytes each run) named by all four billboards of splash, wake and mist through the existing `texture` field; no new field. `tests/fluid-effect-assets.test.ts` transcodes the shipped file (round, clear corners and rim). The wading screen imports it on staging from a folder of its own and takes it out.
  - **D919** (5ad01d41): `voxel-sea.test.ts`'s export: the runtime's far field over the built export's far source draws the shipped channel, node for node the backend cache's rectangles (red with the channel's files left out of `shippedFarSource`).
  - **D920** (4856c7a2): `VolumeLiquidGlow.bytes` counts each glow grid copy (78,608 B each) in `pageBytes` (the `voxelStream` row); the volume's chunk edge and grid side defined once in its layout (`VOLUME_CHUNK_EDGE`, `VOLUME_GRID_SIDE` from `shaderGridSide`), imported by colours, emitters and the glow (`voxel-light-volume-liquid.test.ts`).
- **Pictures** (`~/.cache/thirdlight-phase49/work/49b.6/fix-pictures/`, 4 of 4 settled, 276 s), opened beside 49b.3's L29, 49b.1's L31 and E16, 49b.4's L34. Sees / Wrong / Sure:
  - L29 lake close: counted (188 chunks, 1,072 far nodes, 99 far water quads; not refused). The lake as before. Wrong: the river past the detail ring is its dotted dark bed again with a short pale piece, where 49b.3's (refused) take had a continuous pale line (D922); a faint darker band runs across the grass at the far ring. Sure: high.
  - L31 fall: the fall's upper half now draws as a continuous blue water band down its channel where 49b.1 showed the dark cut; the near steps as before. Sure: high.
  - L34 lava at night: no change seen (D920 changes bytes only). Sure: high.
  - E16 wading: the pale square flecks behind the walker are gone; no wake fleck can be made out in the still (soft dots at half alpha on bright water); the sprite shows as a round soft dot in the asset browser. The framing differs (the walker nearer the lake's edge). Motion unverified. Sure: medium.
- **Staging** left stopped; far cache revision 1125 = the world's 1125; no bench folder left.
- **D-rows**: D915, D916, D919, D920 fixed; D922 opened; D917 (agent B), D918 (owner's call), D921 open.
- **Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` at 8db0c553 RED, 369 s (`gate-check-20261201-233252`, load mean 20.4): `fluid-physics.test.ts` (the four falls' loop pooled from three: the wait now asks the runtime's own `fallsIn` for the block's four falls, as the sweep reads them) and `voxel-sea.test.ts` (ECONNRESET on a GET after the far build: an idle keep-alive socket the backend had closed; its JSON GETs resend once on that reset); `--failed` at d5fd7dd3 GREEN, 129 s (`gate-check-20261201-234256`). Test time about 9 min of checks, 8 min of pictures and probes.

### 49b.6 perf (D917)

- **Question**: 49b.5's headroom run read the low tier's GPU frame at 24.34 ms against 48's 12.28, near, far and
  lighting unchanged. Is the rise 49b's fluids, and which part?
- **Built** (agent B): the GPU measurement's seventh category `fluids` (project-model `GPU_PASS_CATEGORIES`, held against
  the `render` row in `GPU_PASS_BUDGET`): `voxel-world-draws.ts` registers every world's liquid near and far (the liquid
  meshes and the far water quads hidden, a world made while hidden starts hidden), `material-library-fluid.ts` the
  ripple pass (held still) and the underwater stage (at rest: its body skipped; the post stack is not built again for a
  hide, a first version that rebuilt it read about 1 ms lower than the same hide without the stage, likely the build
  timed in the windows). Near and far still hide their whole chunks and nodes, liquid with them. `perf-report.mjs` and the headroom
  summary print it. Bench switches, passed to Play: `?voxelLiquid=off` now reaches a world's own view and its far
  water (it reached only structure grids), `?fluidUnderwater=off` leaves the stage out of the post output,
  `?fluidLook=flat` draws the look without its detail pattern (no noise reads). The near liquid's triangles are in the
  world stats (`liquid`). Test `three-adapter/src/fluid-gpu-hides.test.ts` (a real world with a pool through the real
  derive and join, the real material library): the category's passes registered, hidden together and nothing else,
  shown again, a world made while hidden drawn hidden, no ripple pass while hidden, the stage at rest with the eye in
  the pool; the switches. Broken (the world's registration taken out): red (`broken-fluids-category.log`).
- **A/B** at one commit (b7c5bdd7 plus the category; the runs before the stage's hide changed, a-5 after it), staging's
  8 km town, low, WebGPU, 1280 × 720 at the 30 Hz cap, `run.mjs headroom --quality low --rounds 1 --copies none
  --scales none` (the phase run's perf step) in a 6 G scope, alternating, 2026-12-01 23:51 to 2026-12-02 01:08 UTC
  (`~/.cache/thirdlight-phase49/work/49b.6/perf-ab/`; load: the 1-minute mean at the start → end). Near liquid: the
  stats' triangles at the fill (the orbit's place); far water 13 nodes, 18 quads in every run that draws liquid.

  | run | variant | load | GPU frame | resolution | near / far / lighting | post | fluids | frame p50 / p95, missed | near liquid tris |
  |---|---|---|---|---|---|---|---|---|---|
  | a-1 | as is | 9.9 → 3.8 | 7.64 | 1.63 | 5.62 / 3.50 / 5.71 | −2.25 | −1.16 (below) | 33.4 / 39.4, 3 | 1,080 |
  | b-1 | liquid off | 4.1 → 4.9 | 22.93 | 2.07 | 4.53 / 3.76 / 5.75 | −2.86 | absent | 33.2 / 41.0, 4 | 0 |
  | c-1 | stage out | 4.6 → 5.0 | 15.52 | 0.79 | 5.93 / 4.05 / 7.43 | −3.73 | 1.21 | 33.3 / 42.6, 5 | 2,328 |
  | d-1 | flat look | 4.8 → 4.1 | 12.49 | 1.34 | 5.76 / 2.70 / 5.84 | −4.58 | −0.69 (below) | 33.3 / 44.3, 5 | 1,080 |
  | d-2 | flat look | 4.1 → 2.8 | 15.14 | 1.32 | 4.30 / 2.28 / 7.54 | −2.11 | −0.18 (below) | 33.4 / 38.2, 2 | 1,592 |
  | c-2 | stage out | 2.8 → 3.3 | 13.88 | 2.46 | 5.59 / 3.22 / 5.60 | −3.92 | 1.63 (below) | 33.2 / 37.2, 3 | 1,332 |
  | b-2 | liquid off | 3.3 → 2.9 | 17.69 | 1.31 | 6.25 / 3.91 / 5.26 | −4.33 | absent | 33.3 / 39.2, 1 | 0 |
  | a-2 | as is | 2.9 → 2.5 | 12.24 | 1.18 | 5.01 / 2.81 / 5.64 | −4.09 | 0.92 (below) | 33.2 / 39.8, 2 | 1,664 |
  | b-3 | liquid off | 2.3 → 2.7 | 10.91 | 1.31 | 6.25 / 4.60 / 6.31 | −2.59 | absent | 33.2 / 39.8, 1 | 0 |
  | a-3 | as is | 2.6 → 2.7 | 19.19 | 1.70 | 4.32 / 2.51 / 4.89 | −4.12 | −0.62 (below) | 33.5 / 36.6, 0 | 416 |
  | d-3 | flat look | 2.7 → 3.2 | 23.30 | 2.98 | 6.08 / 2.83 / 5.45 | −4.28 | −0.64 (below) | 33.0 / 39.2, 2 | 1,996 |
  | c-3, c-4 | stage out | 3.2 → 1.3, 1.2 → 2.2 | no reading | — | — | — | — | 33.1 / 36.7, 0; 33.2 / 53.0, 5 | 1,332; 1,664 |
  | a-4 | as is | 2.0 → 2.1 | 14.12 | 2.01 | 4.82 / 2.53 / 5.23 | −1.93 | 1.24 (below) | 33.5 / 36.3, 0 | 416 |
  | c-5 | stage out | 1.9 → 3.2 | 7.84 | 0.87 | 5.06 / 3.53 / 5.91 | −3.84 | 1.07 | 33.3 / 37.4, 0 | 1,664 |
  | a-5 | as is (stage at rest for the hide) | 7.1 → 3.4 | 13.14 | 1.36 | 5.74 / 3.62 / 5.25 | −3.64 | 0.82 (below) | 33.2 / 36.0, 0 | 0 |
  | a-6 | as is | 3.3 → 2.1 | no reading | — | — | — | — | 33.5 / 38.8, 1 | 2,328 |

  Medians of the GPU frame: as is 13.14 ms (7.64–19.19, five runs), liquid off 17.69 (10.91–22.93), stage out 13.88
  (7.84–15.52), flat look 15.14 (12.49–23.30). Three runs of seventeen gave no GPU reading (the ballast doubled to
  4,096 copies without a window past the cap, then windows without frames: D923). **48's commit not run**: a worktree
  of f9367f3d (main before 49) built (its node_modules linked to this worktree's, the lockfile the same; its dependency
  check refused the linked tree, the bundles built) over a copy of staging's data root never drew a far node in 7 min
  (its engine is older than the 8 km world's 49a far cache and liquid); the worktree and the copy were removed.
- **Conclusion**: the rise is **not the fluids**. The GPU frame (the ballast line's intercept) moves 7.6 to 23.3 ms at
  one commit on one route with nothing changed, wider than 48's 12.28 to 49b.5's 24.34; with the liquid not drawn it is
  no lower (median 17.69). The `fluids` category, read in the same frames, is under the measurement's resolution in
  every run with the stage in (−1.16 to 1.24 against 1.2–2.0 ms), and about 1.1–1.6 ms in the two runs without the
  stage that resolve (c-1, c-5: liquid draws and the resting ripple field). Near, far and lighting hold their ranges in
  every variant. No cut is made: nothing at low shows a cost the A/B can tell from its spread; the frame's p50 is 33.0–
  33.5 ms (the cap) in every run. Medium and high (the colour copy, shafts, 256² and 512² ripples) not run: unverified
  on target hardware. Remains on the performance pass's list (`docs/perf-recommendations.md` row 50): the GPU frame as
  a phase-to-phase number, and the fluids' share at a fixed clock.
- **D-rows**: D917 fixed (measured and attributed); D923 opened (the GPU measurement's empty runs).
- **Check**: generators (the limits reference for `GPU_PASS_BUDGET`), build, lint, docs check by hand; `tools/gate.sh check`
  at c6506afb GREEN, 341 s (`gate-check-20261202-011304`: 980 unit files, boot 5 of 5; load mean 10.7). Test time about
  6 min of check, 70 min of bench runs. Staging left stopped, its far cache at 1125.

### 49b.6 phase run

- **The run** (`tools/gate.sh phase` at 2423ac76, logs `~/.cache/thirdlight-logs/gate-phase-20261202-011917`, 2,946 s,
  memory peak 9.7 GB, load mean 5.1, peak 15.8), its summary line by line:
  - build: done (27 s).
  - lint: clean (95 s).
  - unit: RED, 1 of 1,013 files (1,008 passed, 4 skipped, 583 s): `tools/voxel-bench/far-world.test.ts`, a stale
    expectation (it predated 49b.3's liquid channel: a format-4 build carries the channel at every kept level), fixed by
    the lead at f1428ccb.
  - boot: 5 of 5 (27 s).
  - perf: 29.9 fps with no load, GPU frame 13.35 ms, page heap 555 MiB (217 s; recorded, never gating).
  - pictures: 54 of 54 taken and settled (1,997 s), pack `~/.cache/thirdlight-pictures/gate-phase-20261202-011917`
    with `read.md`. The read: 32 as before, 13 changed as expected; D924 (E12), D925 (L35, L36), D926 (L32), D927
    (L11, L13–L15) opened, D922 (L29) and D900 named again.
- **Causes and fixes (agent C)**, each with a unit test run red with its fix taken out where one can be written (logs
  `~/.cache/thirdlight-phase49/work/49b.6/broken-d924-eye.log`, `broken-d925-first-sea.log`):
  - **D924** (a7249445): the map drew nothing new. The underwater pass's eye (49b.2) looks the camera's chunk up each
    frame through the chunk view's `chunkKey`, which throws past the world's box; the map's camera is 9.8 km up, so every
    map frame failed (`render_failed`, no console error: a probe of the view's frames read 0 drawn after M) and the
    canvas kept the frame before the map (the close roof). The level-0 lookup of the liquid and gas eyes answers nothing
    there (`voxel-chunk-view.ts`); `voxel-chunk-view.test.ts` asks the eye 9.8 km over, past a side and under the floor
    (red: "chunk (0, 868, 0) is outside the world"). The Problems badge (7 in the run, 4 in the retake, 1 on a fresh
    staging): 1 retired-systems line (as in 49a) and refused bench commands, each a Problem: the bench water's take-out
    deleting a lava material that is not there (once a water run, once the wading screen) and the flight camera's
    behavior published again; no product problem and no missing asset. E12 and E16 now list them in their facts.
  - **D925** (ede37d96): the backend never built the sea. `VoxelWorlds.scenesChanged` keeps each world's sea to tell
    a change; the first voxelWorld change a process sees had nothing before it and was taken as the start, and a
    picture run starts staging and sets the bench sea before any other such change (a probe: no channel column over
    the valley 140 s after the set; set again in the same process: 42 level-2 nodes in 10 s). The seas are recorded
    when a project's world is first read (`OpenWorlds`' opening hook), and before that a world whose far cache holds
    no mask counts as having had none. `voxel-sea-restart.test.ts` (two backends on one data root: the sea set as the
    first command after a start; a new level after a start with the world read first by a stroke; each against a
    whole build byte for byte): red without the fix. Also `voxel-sea.test.ts` gained a sea set right behind two
    digs whose far rebuild has not landed (green before and after: not the cause). The bench placed no water when
    only sea cameras were asked (`light-shots-cli.ts`): fixed with it.
  - **D926** (dde9ef15): the shaft gather clamped its samples onto the picture's edge; toward a sun off the top, every
    pixel whose way left the picture within reach read the edge's surface (lit), the rest did not: one straight line.
    A sample past the edge now sees nothing. Lighting elsewhere unchanged (the pass's other terms untouched). No unit
    test: a screen-space gather has no CPU twin to hold it against; the compile test holds; proven by the picture.
  - **D922** cause found, not fixed: the far field makes the nodes wholly under the near field's load cylinder last
    (`far-field.ts` `todoList`, `underNear`), so under the level-1 ring coarse stand-ins stay, and their channel (the
    parent's rule) loses a 4 m river; the level-1 ring draws no liquid (`voxel-chunk-view.ts`, level 0 only). 49b.3's
    take had no near chunks in yet (D916's late start), so level-2 nodes drew the river: that pale line was the
    transient. A backend probe after placing the water: 312 liquid columns in the river and lake's level-2 nodes, so
    the channel is right. Fixing it is a far-work and memory trade (refine the liquid nodes under the level-1 ring, or
    draw level-1 liquid with its mips refreshed for liquid, D782): left for the lead or the owner.
  - **D927** (not changed, the owner's question): from above a pond reads grey-violet because at a steep angle the
    surface reflects little (the fresnel term is low), the Lake look's absorption over a 1–2 m deep pond barely tints
    the light, so the dug bed (grey stone and dirt) shows through under a weak blue; at a low angle the same water
    reflects the sky and reads blue.
- **Retakes** (`~/.cache/thirdlight-phase49/work/49b.6/fix-c-pictures/`, 6 of 6 settled, 389 s; staging's far cache
  current at the start), each opened beside the run's take and the good ones (49a's pack, 49b.open's E12, 49b.3's L35,
  L36). Sees / Wrong / Sure:
  - E12 world map: the whole town from above again, as 49b.open's take (the terrain, the snow ridge, the markers: the
    lake's ring, the house, the mist's box); settled in 4.8 s, 622 far nodes, no near chunk. Wrong: Problems 4 (above).
    Sure: high.
  - L35 sea's shore: the far sea is back past the near sea, a pale flat sheet to the horizon as in 49b.3's take (412
    far water quads, 49b.3: 412); the near sea as before. Wrong: the seam where the near sea ends (as 49b.3); the sky
    black (D900). Sure: high.
  - L36 sea from far: the sea fills the valley to the world's edge as in 49b.3's take (382 quads, 49b.3: 382). Wrong:
    D900. Sure: high.
  - L32 under the lake: no shafts and no hard line; Snell's window a soft bright shape without the sharp pale triangle,
    as 49b.2's take. Wrong: none new. Motion unverified. Sure: high.
  - L29 lake close: as the run's take (135 far water quads against 99: the lake's nodes); the river past the near ring
    still its dotted bed with a short pale piece (D922, above). Sure: high.
  - E16 wading: as 49b.6 fix A's take (the walker in the shallows, the lake, the soft-dot sprite in the asset list).
    Wrong: Problems 4 (above). Motion unverified. Sure: medium.
- **Staging** left stopped; far cache revision 1337 = the world's 1337; no bench object left (five objects, as
  generated), the sea off.
- **D-rows**: D924, D925, D926 fixed; D922 open with its cause; D927 the owner's question.
- **Check**: generators (no change), build, lint, docs check by hand; `tools/gate.sh check` at 3d547f77 GREEN, 322 s
  (`gate-check-20261202-031910`: 981 unit files, 4 skipped, boot 5 of 5; load mean 10.2). Test time about 6 min of
  check, 25 min of pictures and probes.


### 49b.6 the close

- **Picture read** (a fresh agent; pack `~/.cache/thirdlight-pictures/gate-phase-20261202-011917/`, read.md there): 54;
  32 as before, 13 changed as expected, 9 marked wrong; E12, L32, L35, L36 fixed after the run (D924–D926) and their
  retakes put in the pack (the run's takes in `.raw/phase-run-takes/`); L29 (D922) and the ponds (D927) remain.
- **§5's 49b.6 row** had been overwritten with status by a close agent; the lead put back the approved wording from
  f9367f3d (§6 holds the status).
- **Closed at the phase end**: D783, D829, D865, D905 and D908 (won't fix: owner 2026-12-01), D910, D913–D917, D919,
  D920, D924–D926 moved to `audit-closed.md`.
- **Test time**: 15 checks (6 red, each fixed, then `--failed`), 3,844 s; the phase run 2,946 s: about 113 min
  against 75. Agent time about 11 hours against 35–50 estimated.
- **Acceptance**: `archive/briefs/acceptance-49b.md` (five questions), published with `tools/review/add-phase.mjs` (the
  page keeps 49b and 49a); `acceptance-48.md` archived. The merge and deploy wait for the owner's word.
## 10. Questions (at most five; each default stands if not answered)

1. **Two sub-phases.** 49a (data, flow, settle, physics, queries) closes, merges and deploys before 49b (the look,
   ripples, underwater, far, editor) starts. Until 49b, water still draws in the plain look, with the new flow and
   settle under it. **Default: two sub-phases**; the other way is one phase of about 70–95 agent hours with one close. **Answer: the default stands** (owner, 2026-11-30).
2. **The sea's rule.** An open cell below the sea level is sea when its column is open from it up to that level; a
   cave sealed from the sea stays dry until a dig opens it, and then the settle fills it. **Default: as written** (the
   other way, a flood from the world's edge, is exact for overhangs but costs a walk over the world). **Answer (owner,
   2026-11-30)**: "split between sea, and water level. Not every game will have a sea but it should work as described
   with a separate water level for when dug into the ground beyond a certain level. This allows things like dry lake
   beds or creating dry terrain below sea level where the ocean surrounds": W3 (the sea, from the world's edge) and
   W3b (the water table).
3. **Finite water.** A breached lake drains into what it reaches and stays lower; a body marked `source`, a river's
   inflow and the sea refill. **Default: finite unless marked**; the other way makes every body a source. **Answer: the default stands** (owner, 2026-11-30).
4. **Flow overrides as flow guides** (splines drawn on the Flow rail) rather than painted per cell. **Default: guides**;
   painting flow per cell needs a new stored channel (a format entry beyond W1–W7). **Answer: the default stands** (owner, 2026-11-30).
5. **Mesh water folded in.** A model or spline mesh with the `water` shader draws with the fluid shader, its old
   params read as the fluid block's defaults; the look of existing mesh water changes. **Default: folded in.** **Answer: the default stands** (owner, 2026-11-30).
