# Voxel rendering and materials — format page (46d additions)

Status: **complete for 46d** (checked against the code in 46d.8a): §1 material record (46d.3a, 46d.3b), §2 texture
sets (46d.4a–46d.4d), §3 relief part (46d.5a; carved by the GPU since 2026-12-27), §4 far tree, far cache and both far
draw modes (46d.7a–46d.7c), §5 requirement traceability (46d.8b). This page holds every format addition of 46d (rendering and materials), each as a
versioned, add-only step with its owner note, so the [format spec](voxel-format-spec.md) v1 (APPROVED by the owner
on 2026-11-02) is not grown further; the derived steps 28 → 31 are also rows of its §3.7 history and its §3.8 table.
**Nothing here is approved yet:** every step is "default chosen, owner to confirm" ([plan 46d](../plan-phase-46d.md)
§9), and which far draw mode is the default is the owner's pick (§4). Steps:

| Step | Item | What | Stored formats |
|---|---|---|---|
| material record parts | 46d.3a | `physical`, `gameData`, `voxel` on a material; `content.materialProfiles` | schema 8, add-only |
| texture sets | 46d.4a, 46d.4d, 46d.10, 49h.1 (H1) | catalog `voxelMaterialMaps` (before 49h.1 `voxelTextures`), the table's fourth block; height in the albedo's A (46d.10, the normal's A in 46d.4d) | manifest v5, add-only |
| derived 28 → 29 | 46d.5a | the relief part | none (derived) |
| derived 29 → 30 | 46d.6c | owned faces merged (format spec §3.7) | none (derived) |
| derived 30 → 31, far cache 1 | 46d.7a | openings closed at coarse levels; the far cache | none (derived, cache) |
| far serving and modes | 46d.7b, 46d.7c | far routes, catalog `far` rows, `voxelFarField` / `voxelFarError` | manifest v5, schema 8, add-only |
| emissive, glow mask | 46e.12d, 46e.12e | `params.emissive` × `emissiveIntensity` read by voxel surfaces and the light volume (§1); a texture set's ORM A read as the glow mask (§2) | none (readings of what is stored) |
| a quality level's voxel light, L1 | 49g.5 | `qualityLevels[].voxelLight`: `volume` \| `off`, optional; absent, the level's tier's (`voxelLightVolume.enabled`: low off, medium and high on): low draws direct light only by its tier (the flat term at `indoorShare` under the sun field's cover), and a level's `voxelLight` lays over that switch alone (owner 2026-12-04, plan 49g §3) | schema 8, add-only |

§ numbers name the format spec's sections unless marked as this page's. Kits are on
[voxel-kit-format.md](voxel-kit-format.md), the role spec on [voxel-role-spec.md](voxel-role-spec.md), the texture
layout on [voxel-trim-layout.md](voxel-trim-layout.md).

---

## 1. Material record

**Owner note (46d.3a, 2026-11-08):** an add-only step inside project schema 8, not a new format: three optional
parts on the existing material record and one optional content list. A project or build without them reads and
writes byte for byte as before (each part is canonicalized last, only when present). Nothing in the approved
format spec, the role spec, the texture layout or kit format 1 changes; kit format 1's `materials` list keeps its
meaning for the ids no material record names (below). Default chosen, owner to confirm (plan 46d §9).

**Where it lives.** `project-model` `materials.ts` (`MaterialDef`), `material-profiles.ts` and `voxel-materials.ts`.
A material is still its own resource file, as before; profiles live in `content.json`
(`content.materialProfiles`). The record has no version of its own: it rides the project schema (8; a newer schema
is refused whole), unknown fields at every level are refused, and later steps only add fields.

**Fields, in canonical order** after the existing ones (`materialId … layerSheets`):
- `physical?` `{profile?, density?, friction?, restitution?, flowRate?}`: a physical profile id (an engine one or the
  project's) and the numbers it changes. density kg/m³ in (0, 30,000], friction [0, 4], restitution [0, 1],
  flowRate [0, 100] (relative to water = 1; solids leave it out) (`PHYSICAL_LIMITS`). Resolved number by number:
  the material's own, else its profile's, else `PHYSICAL_DEFAULTS` (density 1000, friction 0.5, restitution 0).
  An empty block is left out canonically.
- `gameData?`: any JSON nested at most 32 deep (`game-data.ts`, the kit format's rule), object keys sorted, never
  read by the engine.
- `voxel?` `{id, use, kit?, tileMetres?, heightDepth?, blendMetres?, surfaces?, gas?, dressing?, fluid?}`, in that
  order (`blendMetres?` added by 46d.11, owner note below; `gas?` and the use `gas` by 47b.2, G3, owner note below;
  `dressing?` by 47b.8, G5, owner note below; `fluid?` by 49a.1, W1, owner note in the format spec §3.10):
  - `id` 1–4,095 (the voxel value's 12 material bits; 0 is air), **unique in the project** (`voxel_id_taken`);
    every world of the project shares the ids. The stored record always holds it; a `setMaterial` may leave it out
    and the command gives the id the material already has, else the smallest no material and no world cell holds
    (`freeVoxelId`), named in the answer (X1, 49f.1; owner 2026-12-02: a command relaxation, the record unchanged).
  - `use` `construction` | `terrain` | `liquid` | `gas` (required on a material; an instance may leave it to its
    chain).
  - `kit` a voxel kit id the project has (`kit_missing`; deleting that kit is refused the same way); never with
    `liquid` or `gas` (`voxelUseTakesKit`).
  - `tileMetres` 0.5–64 m a texture repeat (absent: `CONSTRUCTION_TILE_METRES` 4 for construction,
    `TERRAIN_TILE_METRES` 2 for terrain and liquid, the derive's own constants).
  - `heightDepth` 0–0.25 m between the height map's 1 (the surface) and 0 (absent: 0.02 m). Relief only recesses,
    and half a 0.5 m cell keeps both sides of a one-cell wall apart.
  - `blendMetres` 0–0.5 m (`VOXEL_MATERIAL_LIMITS.blendMetresMax`, one cell; 0 a hard cell line) over which it
    blends into a neighbouring material (absent: its world's, below). Inherited along an instance chain as the
    other fields.
  - `surfaces` `{wall?, floor?, ceiling?}`, each a texture set `{albedo?, normal?, orm?}` of plain texture
    assets (not arrays: each becomes one layer of its map's array in 46d.4a). Floor and ceiling fall back to wall,
    wall to the material's own look (`voxelSurfaceSet`). Empty sets are left out canonically.
  - `gas` `{color?, density?}`, in that order, only on a material whose (resolved) use is `gas`: the plain look's
    two fields. `color` "#rrggbb", lower case (absent: `VOXEL_MATERIAL_LIMITS.gasColorDefault`, white); `density`
    the **full density per metre**, 0–8 (`gasDensityMax`; absent: `gasDensityDefault` 0.5, raised from 0.1 when
    the look was first drawn, 47b.7: 2 m of it passes about a third of what is behind): what a gas cell of shape
    15 holds, a cell of shape d holding d/15 of it (format spec §2.2, G1). Inherited along an instance chain field
    by field; an empty look is left out canonically; `voxelGasLook` gives the look with the defaults filled in.
    **Its lighting and simulation fields (F1, 51.1; owner 2026-12-07)**, add-only within schema 8, the block's order
    `color`, `density`, `lit`, `glow`, `noiseMetres`, `interactive`, `regrowSeconds`: `lit` 0–1, the share of the
    colour drawn by the light that reaches it (the sun's colour by the sun field's shade plus ambient), the rest flat
    (absent: `gasLitDefault` 1, lit; 0 the flat look before 51; an absent `lit` stays absent in the document); `glow`
    0–4 (`gasGlowMax`), light given off in its own colour as a multiple of it, lighting nothing else (absent 0);
    `noiseMetres` 0.5–64 m, the detail noise's size (absent: no noise); `interactive` boolean, a subject's passage
    thins it (absent false); `regrowSeconds` 0.5–600 s, read only while `interactive` (absent `gasRegrowSecondsDefault`
    4). Refused out of range or of the wrong type (`field_value` at `…/voxel/gas/<field>`); an older build refuses a
    project holding them (`field_unexpected`). Drawn from 51.2 on (lit, glow), 51.4 (noise) and 51.5 (interactive).
    **As drawn (47b.7, the plain look; 51 replaces it)**: inside the detail ring a chunk's gas part (format spec
    §3.7 *Derived data 34 → 35*) is one more mesh of its draw in `color`, unlit, a pixel's opacity 1 − exp(−`density`
    × the cells' density × the metres of gas behind it along the view ray); from inside a bank one screen-wide layer
    of the same colour and rule (`three-adapter/voxel-gas-draw.ts`; `voxel-engine.md` §3 *Gas*).
  - `dressing` a dressing id the project has (`dressing_missing`; deleting that dressing is refused the same way):
    the dressing asset whose species grow on the material's surfaces (below, *The dressing asset*). Absent:
    nothing grows. Never with `liquid` or `gas` (they have no surface). Inherited along an instance chain as the
    kit is: a voxel variant that names another dressing grows the same ground sparser, denser or with other
    plants where it is painted (the owner's "density by material variations"); one that names none grows its
    parent's. An instance cannot name "none" over a parent that names one: such ground is a material of its own.
  - `fluid` (W1) `{look?, waves?, flow?, foam?, caustics?, underwater?, sound?, preset?}`, in that order, only on a
    material whose (resolved) use is `liquid`; every group and field optional, fields in this order, a field left out
    reading `FLUID_DEFAULTS` (project-model `voxel-fluid.ts`, one table, its reasons beside it):
    `look` {`deepColor`, `shallowColor` "#rrggbb"; `absorption`, `scattering` 0–100 a metre; `roughness`,
    `refraction` 0–1; `normalMap` a texture asset; `normalScale` 0–4; `normalTiling` 0.01–100 repeats a metre (mesh
    water: a UV unit); `fresnel` 0–10, the view-angle mix; `glow` a boolean: whether the material's emissive is its
    glow}; `waves` {`amplitude` 0–20 m, `wavelength` 0.1–1,000 m, `steepness` 0–1, `count` 0–8 whole, `windTurn` 0–1,
    `windDrive` 0–4}; `flow` {`speedScale` 0–10, `stretch` 0–4 (how far normals stretch with the flow), `drift` [x, z]
    each ±10 (a constant drift of the normal maps), `flowRate` 0–100 relative to water (the settle's; absent: the
    material's physical flow rate, else the water profile's 1)}; `foam` {`shoreWidth` 0–20 m, `speedThreshold` 0–50
    m/s, `interaction` 0–4, `texture` a texture asset}; `caustics` {`on`, `strength` 0–4, `scale` 0.1–100 m};
    `underwater` {`fogColor`, `tint` "#rrggbb", `density` 0–100 a metre, `muffle` 0–1}; `sound` {`still`,
    `flowing`, `falling`: audio assets}; `preset` 1–64 characters (the editor's; never read by the engine). Assets are
    checked as other material refs are (an id's form); the textures and sounds ship with the material. Inherited
    along an instance chain group by group, field by field; empty groups and an empty block are left out.
    `resolveVoxelFluid` gives the block with the defaults filled in. Where the `water` shader kind has the same
    quantity, the default is its param's default. **A `water` shader material is a fluid**: its params read as the
    block's fields (`waterParamsAsFluid`: `color` → `look.deepColor`, `shallowColor`, `opacity` → `look.absorption`
    = −ln(1 − opacity), `roughness`, `normalScale`, `waveScale` → `look.normalTiling`, `fresnel`, `flow` →
    `flow.drift`, the `normalMap` slot → `look.normalMap`); nothing is rewritten on disk. A material wanting a look
    the block cannot give names a graph (its own `graph`), which reads the `fluid` input below. Drawn from 49b.0;
    until then voxel liquids draw in the plain look.

**The `fluid` graph input (W2, 49a.1)** (`material-graph-kinds.ts`, add-only to the graph kinds): outputs
`flowDirection` (vec2, world x and z), `flowSpeed` (m/s), `depth` (metres to the bed), `shoreDistance` (metres),
`foam` (0–1), `rippleHeight` (m) and `rippleNormal` (vec3), `waveHeight` (m) and `waveNormal` (vec3), `below` (1
where the surface is seen from below). On a draw that is not a fluid's every output reads 0; no draw hands a graph its
fluid's values before 49b.0, so until then every output reads 0 everywhere (the compiler's case gives zeros and no
problem).
- `content.materialProfiles?`: `[{profileId, name, density?, friction?, restitution?, flowRate?, gameData?}]` by
  `profileId`. Engine profiles are constants (`ENGINE_MATERIAL_PROFILES`: earth, glass, lava, metal, stone, water,
  wood); a project profile with one of their ids overrides it field by field (game data whole), one with a new id
  adds one. A material naming a profile neither has is refused (`reference_missing`).

**The liquid part (49a.2; derived v38, never stored; default chosen, owner to confirm)** (`@thirdlight/voxel`
`derived-liquid.ts`): what the fluid's draws and the eye test read near the eye, per derive section. A cell is liquid
(fill 1–15), open (air, an opening, a gas), ground under the surface (a fill role under the iso) or closed (ground to
the surface, any built role). A liquid cell shows its **top** at its fill, or at the top of a full cell whose cell
above is open or ground under the surface; its **bottom** only where the cell under it is open (never over ground
under the surface: a lake's bed shows no underside); a **side** toward a liquid neighbour of a lower fill (the step,
from that fill to its own), and toward an open neighbour **only where it pours**: the first cell of ground (closed or
under the surface) under the neighbour lies lower than the first under the liquid, each looked for 3 cells down.
So a fall cut into a slope shows its face, and a pool beside air standing on ground as high as its own bed (a bank
dug away to the bed, liquid against a shore) shows no wall: water never stands as a wall against air at its own
level. Each quad carries four vertices (corners (u0, v0), (u1, v0), (u1, v1), (u0, v1) of its plane's axes: x, z for
tops and bottoms, z, y for x sides, x, y for z sides), 6 bytes each: **depth** (u16, fill steps: the height over the
first closed cell under it, capped at 45 = 1.5 m; a top's or bottom's corner the rounded mean of the columns meeting
there that show that face, a side's its own column's), **shore** (u8, sixteenths of a cell: the distance from the
corner to the nearest cell of its row that is not liquid, 0 on the waterline, capped at 48 = 1.5 m) and **flow**
(x, y, z i8, eighths of a metre a second, the flow function's answer at the vertex, derived v39: below). The caps are the derive's own pad (3 cells, the world rules' job
radius), so a value never depends on which chunks are resident and a ground edit's reach derives it again; 8 m
(the surface fields' cap) would need a 16-cell apron on every derive. Tops and bottoms merge into rectangles only
where every cell's four corners carry one value (a lake's middle); otherwise a quad is a cell. The liquid's **runs**
(the media's run: x, z, rows, material, its value the top cell's fill) say where a point is under a liquid's
surface: `liquidEyeAt`, the eye-in-liquid test underwater drawing reads.

**Bank tops (49f.10; derived v41, never stored; default chosen, owner to confirm)** (`@thirdlight/voxel`
`derived-liquid-bank.ts`): in a layer of tops, a cell of natural ground (a fill role, filled to the surface or under
it) in the tops' row carries the surface flat at its height when one of its eight neighbours shows a top (the first
ring, always: the soft ground's rounding of a steep bank can lie inside the bank's cells), or carries it from a
neighbour of the ring before across a shared corner the ground does not cover (the four columns' ground there, each
the cells' fill from two rows under the row to three over it with a built body whole, as the column lattice measures
it, lies under the surface), at most 3 rings out (the derive's pad); the highest surface a neighbour hands it, the
lowest material among equals. The open, built bodies and the media are never carried over: a kerb or wall meets the
water on its own face. One top a carried cell, its quad's spare byte 1 (`LIQUID_BANK`; the draw takes it as any
top), its corners' depth the rounded mean of the tops meeting there (0 where none), shore 0 (the waves stay flat over
the bank), flow the flow function's at the corner. The ground drawn over a carried top hides it by depth, so the
waterline is where the soft ground crosses the surface, never a cell's edge, and no gap opens where a bank rounds
away from the water. A unit with no liquid of its own but some within its reach holds such tops alone (a part with
no runs). Limits: a shore gentler than the rings (a beach rising less than a cell over 3 cells) keeps its waterline
at the third ring, over ground still under the surface; a liquid written level with flat ground (a river at its
banks' height) meets the ground's one-cell rounding along the cells, so its waterline follows them.

**The slope (derived v46, never stored; default chosen)** (`@thirdlight/voxel` `derived-liquid-smooth.ts`): each
vertex carries a seventh byte, its **rise** (i8, fill steps over its quad's corner). A top's corner lies at the
rounded mean of the tops of the four columns meeting there that join it: within a cell (`LIQUID_JOIN_STEPS`, 15
steps) of it, with no closed cell between the two in either column (the nearest such top a column shows); a carried
bank top's corner the same over the liquid columns. So a surface stepping down from column to column (a river along a
falling course: the cells hold its level column by column) is drawn as a ramp, a surface of one level stays flat at
it, and a waterline corner lies between the levels of the water meeting there. No step or pour side is drawn between
a column and a neighbour whose surface joins it; where the corners two joined tops give disagree (a fall beside a
slope) a strip from the lower corners to the higher closes the seam (spare byte 2, `LIQUID_JOIN`, its foot moved by
the waves too). A larger difference is a fall and keeps its face, its edges on the slopes of the tops they meet.
The cells, the settle, the queries and the eye test read the cells' own levels: the drawn surface differs from them
by less than half the step between two neighbouring columns.

**Flow (49a.3; derived v39, never stored; default chosen, owner to confirm)** (`@thirdlight/voxel` `water/flow.ts`):
one function of the cells and the world's flow records, answered per vertex by the liquid part (in a worker's
derive), at a point (`liquidFlowAt`: the surface over the point, its cell's four corners blended) and over a box
(`fallPointsIn`) on the page and the simulation thread, byte for byte alike. A top's or bottom's corner flows by the
**flow guides** (a spline's `flow` section, a river spline's by default: along the curve, first point to last, at
its speed within its half width, blending out linearly over its falloff, within 4 m above or below the curve;
overlapping guides add), then by the **slope** for the share no guide covers (the four cells meeting at the corner,
each column's surface looked for a row up or down, the mean difference of whole fill steps across x and z: 4 m/s for
a slope of one, downhill; a level surface reads exactly 0). A side (where the liquid pours, or steps down to a lower
liquid) is a **fall**: out over the lip at 0.5 m/s and down at √(0.5² + 2·9.81·d), d its drop under the side's top. A
**fall point** is a run of surface cells along one side, in one row and material, beside an open cell whose column's
first ground lies lower than its own (looked for 64 cells down): its lip's middle at the surface, its width, its mean
height to the foot (the first cell under it that is not open) and the speed there. Every speed is scaled by the
liquid's `flow.speedScale` (W1). The world's records reach a derive job cut to the guides' segments that reach its
chunk (within half width and falloff), which answer every place there as the whole field does; a guide added, moved
or taken away derives again the liquid part of the resident chunks holding liquid within its band (any height), a
liquid's scale changed those holding it. Flow is not drawn in the plain look (the fluid shader reads it).

**Wet banks (49a.3; no format change: wetness is stored already; default chosen, owner to confirm)**
(`water/bank.ts`): what writes a liquid writes the solid cells over its shore wet, most where the waterline crosses
or meets a cell and fading up the bank: a cell whose floor stands h metres over the waterline takes 7 − round(6h)
for h under 1 m (7, then 7, 4 for a waterline on a cell face; dry from a metre up). A water body's bank: the cells of
ground (not air, a medium, a gas or a prop) beside its surface row's cells four ways, from that row up, written in the
same step as its liquid, a function of what the body owns: a bank it no longer has (moved, lowered, shrunk, deleted)
is written dry, so undo and redo restore both byte for byte; a bank's cell takes the bank's wetness over any painted
there. A river's (spline writer v2): every column within a cell past its half width, its solid cells from the course's
height up, as written (after its shoulder), so a river moved or deleted takes its bank back with the cells it
replaced. A wetness-only change feeds the shader data alone. The run-time settle's banks are 49a.4's (`bankWetness` is the rule to use).

**Waves (49a.5; never stored; default chosen, owner to confirm)** (project-model `fluid-waves.ts`, `wind-gust.ts`):
one function for the simulation and the fluid shader's vertex stage (one generic sum, `waveSum`, in numbers and in
TSL; its parity test, `tests/fluid-shader-waves.test.ts`, reads the CPU answers in `tests/fixtures/fluid-waves/parity.json`). Inputs: the fluid's resolved `waves` group (amplitude A,
wavelength L, steepness s, count N, windTurn τ, windDrive d), the wind at the still-surface point (unit direction w,
strength with gusts m), the point (x, z) and the clock t (seconds). In this order, in double precision on the CPU:
- **Height**: H = A · max(0, m)^d (JS `Math.pow`, so 0^0 = 1: a drive of 0 keeps A in any wind). H ≤ 0 or N = 0:
  height 0, no move, the normal (0, 1, 0), exactly.
- **Main direction**: b = (1 + (w.x − 1)·τ, w.z·τ), made unit; under 1e-4 long, b = w (+x turned toward the wind).
- **Each wave i < min(N, 8)**, row i of `WAVE_SET` (turn θᵢ, length share ℓᵢ, phase φᵢ: (0, 1, 0), (0.42, 0.71,
  1.7), (−0.55, 0.53, 4.1), (0.9, 0.39, 2.6), (−1.05, 0.29, 5.3), (0.2, 0.83, 0.9), (−0.3, 0.61, 3.4), (1.25, 0.23,
  6)): uᵢ = (b.x cos θᵢ − b.z sin θᵢ, b.x sin θᵢ + b.z cos θᵢ); kᵢ = 2π / (L ℓᵢ); aᵢ = H ℓᵢ; qᵢ = s · min(aᵢ, 1 / (N kᵢ));
  cᵢ = t · √(g kᵢ) / 2π (g = 9.81, voxel `FALL_GRAVITY_MS2`), its fraction fᵢ = cᵢ − ⌊cᵢ⌋ (the page works it out per
  wave in double precision; a shader takes fᵢ, never t); ψᵢ = kᵢ (uᵢ · (x, z)) − 2π fᵢ + φᵢ.
- **Sums**: height Σ aᵢ sin ψᵢ; move (dx, dz) = Σ qᵢ uᵢ cos ψᵢ; gx, gz = Σ aᵢ kᵢ uᵢ.x|z cos ψᵢ; with rᵢ = qᵢ kᵢ sin ψᵢ,
  sxx = Σ rᵢ uᵢ.x², sxz = Σ rᵢ uᵢ.x uᵢ.z, szz = Σ rᵢ uᵢ.z².
- **Normal**: the tangents (1 − sxx, gx, −sxz) and (−sxz, gz, 1 − szz) crossed, z × x: (−gz·sxz − (1 − szz)·gx,
  (1 − szz)(1 − sxx) − sxz², −sxz·gx − gz·(1 − sxx)), made unit. Σ kᵢ qᵢ ≤ s ≤ 1, so the surface never folds.
- The surface point lies at (x + dx, height, z + dz). `waveHeightAt` answers a world point: the still point found by
  three fixed steps p ← (x, z) − move(p) (within millimetres of a 4.6 m swell), the wind read at the world point.

**The wind the waves read**: m = strength + gust · G at the point (`windAt`'s point), G the gust pattern (`windGust`,
the renderer's `WindField.sample` as arithmetic): the engine's neutral noise (`makeWindNoise`, 128² bytes; a scene's
own `wind.noise` texture is the foliage's alone), read as a GPU reads it (texel (i, j) = byte j·128 + i, centres at
(i + ½)/128, repeat, bilinear, level 0, byte/255); G = 0.65 · n(x/S − s₀, z/S − s₁) + 0.35 · n(x/(S·o) − s₂ + 0.37,
z/(S·o) − s₃ + 0.71), S the global wind's size, o its second layer's size share, s the global scroll (`WindScroll`:
fract(dir · speed / size · t) per layer, the second at speed·o_speed over S·o, carried on unbroken when the wind
changes); where a zone moves the pattern (deviation δ > 0) G ← G + (F − G)·δ, F the flowing read of
`WIND_FLOW_PERIOD_S` (6 s) periods as `windGust` writes it. The runtime's `WaveWind` makes the wind from the active
scene's wind (null: `DEFAULT_WIND`) with the scripts' `setWind` shares blended over it, the loaded `windZone`s at
their objects' world transforms this step, and the step clock (step / hz).

**The fluid shader (49b.0; never stored; default chosen, owner to confirm)** (three-adapter `fluid-shader.ts`): one
TSL program for a voxel world's liquid part and a mesh of the `water` kind (a made spline's water too). Inputs: the
fluid's resolved block (W1: the record's `voxel.fluid` over its params read as a `water` material's, over the
defaults; uniforms, so a record's change makes no program), the record's glow (`params.emissive` × strength, when
`look.glow`), the surface's per-vertex data (voxel: depth to the bed and shore distance in metres, facing up, moved
by the waves, flow in m/s, from the liquid part; mesh: none, its UVs for the detail), the material library's clock
and the waves' wind (`WindField.waveSample`: the global wind, the zones' 4 m map round the view, the engine's gust
pattern with the page's scroll), the tier's terms (the lighting tier table's `fluid` row, `LIGHTING_TIER_SETTINGS[tier]
.fluid`: refraction at medium and high, none at low; the wave rows summed, 4 at low and 8 at medium and high). Terms:
- **Order**: transparent, depth tested and written, both faces in one draw (three draws a see-through material's back
  faces and then its front ones otherwise); a voxel liquid sorts before the other blended draws (render order −1),
  which are then tested against its surface.
- **Waves**: the sum above, in TSL, over the tier's `waveRows` rows of the set with those past `count` multiplied by
  0 (a fluid counting more than its tier draws its first rows; the simulation and the waterline sum them all); each wave's period fraction fᵢ
  worked out on the page in double precision before each render (`waveFractions`) and handed in as uniforms; a
  vertex moves by (dx, height, dz) × its shore fade, smoothstep(0, 1 m, shore) on tops and on the sides' edges that
  meet a surface (0 on bottoms and on a fall's foot over open space); the normal is the sum's at the pixel, over the
  still point under it, mixed by the fade. Tops are cut into 0.5 m cells on the page (the vertex data blended from
  the quad's corners).
- **What a pixel shows** (three-adapter `fluid-filter.ts`; near and far alike): its footprint on the level is c = 2 ·
  0.5 px / (P₁₁ · rows) · d across the view and a = c / sin(elevation) along it; along a wave's way, √(c² + (a² − c²) ·
  cos²) of the angle between the two. A wave (or the detail pattern) of length L is drawn whole where that is under L/4,
  not at all past L/2 (smoothstep of the squares), and the variance of the slopes it no longer shows, σ², widens the
  roughness r in their place: (r⁴ + σ²)^¼. The gusts' own swing goes the same way at 8 m.
- **Waves in the normal alone** (the far water's, and the near water's as they sink before it, below): a view ray that
  comes to the level at P has met a wave of height h before it, so the waves (and the pattern on them) are read at P −
  (dx, dz) − v · h / √(rise² + 4σᵥ²), v the view's way over the ground, rise its height a metre of it, σᵥ² the variance
  along the view of the slopes drawn so (under a low view one step finds no wave: the bound keeps them in order). What
  that leaves, the share 4σᵥ² / (rise² + 4σᵥ²) of it, turns the normal toward the eye: a slope that faces it by A is
  drawn facing by (A + √(A² + 4σᵥ²)) / 2, which on the mean is what a normal spread of slopes shows of itself, each
  counted by the picture it fills. So flat water mirrors the low sky no more than the same water raised does.
- **Depth**: L = the view ray's length from the surface to the scene behind it (three's depth copy before the
  transparent draws), at most 64 m, 0 seen from below; T = exp(−absorption · L); haze = 1 − exp(−scattering · L).
- **Colour**: deep share D = clamp(max(1 − T, haze) + (1 − |n·v|)^fresnel · T); the lit albedo is deep × D (foam
  over it); what is seen through, (1 − D)(1 − foam), is the scene behind tinted by mix(1, shallow, 1 − T), added
  unlit. Refraction (where the tier has it): the scene colour copy (three's viewport texture, one copy a render at
  the frame's size, so at the level's render scale) read at the screen point + n.xz · refraction · 0.04 · min(L, 1 m),
  straight behind where that read's depth lies in front of the surface; opaque. Without it: alpha 1 − (1 − D)(1 −
  foam) over what is drawn behind, untinted.
- **Reflections**: the material's own (roughness `look.roughness`, metalness 0): the sky and the environment (the
  screen-space reflections are drawn into opaque surfaces only).
- **Normals**: the waves' normal plus a detail pattern (the fluid's normal map, else the engine's own) read at the
  surface point × `normalTiling` twice, half of `FLUID_FLOW_PERIOD_S` (2 s) apart, each dragged by (flow.xz ·
  stretch + drift) over its period and restarting at weight 0; its xy × `normalScale` bends tops only. A pixel shows
  it by its footprint on the wave's own slope (shorter where that leans to the eye), the engine's as 1.5 repeats long, a
  map's waves as half of one.
- **The engine's own pattern** (three-adapter `fluid-pattern.ts`): three values of gradient noise over the water's two
  ways and time (a cell each 13 s), read from a tile made once a page: 32 cells a side by 2 of time, meeting itself at
  every end, 192² × 8 texels of RGBA8 (1.1 MB). Worked out at the pixel it was over half of all a water pixel took. The
  near water reads it as a cubic B-spline over 4² texels in four reads a layer (a plain read's facets would show in what
  the water mirrors), the far water, whose pixels are as wide as a texel, in one. The two layers read it turned 0.46 and
  −0.87 rad from the world's axes, so its repeats lie in no rows.
- **Ripples**: the ripple field round the camera (three-adapter `fluid-ripples.ts`; never stored) read at the
  pixel's ground point: its normal n_r gives the slope s = (n_r.x, n_r.z) / n_r.y × `foam.interaction` on tops, added
  to the normal; its height × `foam.interaction` is the graph's ripple height. Pixels only (the vertices lie 0.5 m
  apart). The field: the tier's `rippleTexels`² texels of 0.125 m on a `CameraWindow` (low 128²: 16 m round the camera;
  medium 256²: 32 m; high 512²: 64 m; made again, its ripples dropped, when the tier changes), RGBA half floats (x: h now, y:
  h a step ago), one compute step a frame of the frame's dt (at most 1/30 s): h' = ((2h − h₋ + C·∇²h)·keep − push) ·
  clamp(edge / 8 texels, 0, 1), C = (1.5 m/s · dt / 0.125 m)², keep = e^(−1.5 · dt), ∇² the four neighbours' sum less 4h
  (0 outside the window), the state moved with the window by whole texels first; push = the interaction field's
  pressed amount p under the texel's centre × min(|v| / 1.5 m/s, 1) × 0.15 m/s × dt (none where p < 10⁻³) plus, once
  for each splash, 0.1 m × strength × (1 − q²)², q = min(|d − 0.5 m| / 0.3 m, 1) (a ring); it runs while the
  interaction field changes or for 5 s after a splash or the last press, and only while a fluid is drawn. The texel's
  size and the wave's numbers are the same at every tier.
- **Foam**: max(shore band, fast flow, ripples) × the pattern's breakup on tops: the band 1 − smoothstep(0, shoreWidth ·
  (0.65 + 0.35 sin(1.3 t − 2.5 shore)), shore) (the lapping; a voxel liquid's shore is the farther of its cells'
  distance and its depth there, a mesh's its vertical depth; a band narrower than the pixel's footprint is drawn as
  wide as that, by the share of it the band fills), the flow
  smoothstep(threshold, 2 · threshold + 0.1, |flow|), the ripples smoothstep(0.2, 0.6, |s|) (where things move); foam covers 90 % in white 0.85.
- **Glow**: glow × deep, added unlit; the light volume's glow grids write a glowing liquid's cells as its entry so
  the voxel surfaces' emissive rule (open cells beside it glow, its faces are emitters) covers it.
- **A graph in place of the built-in look**: the material's graph compiled with the shader's terms as its `fluid`
  node (flow direction and speed, depth: the larger of the vertex's and the scene's vertical depth, shore, foam,
  ripple height and normal (above), wave height and normal, below), drawn in the same order with the
  waves moving its vertices.

**Under a fluid (never stored; default chosen, owner to confirm)** (three-adapter `fluid-underwater.ts`, voxel
`liquid-eye.ts`, game-host `audio-buses.ts`, runtime `fluid-ambience.ts`, voxel `water/ambient.ts`):
- **The eye**: each voxel view that draws liquid answers where the camera stands in it from its drawn chunks' liquid
  runs (the chunk draw keeps them, faces or not): `liquidEyeIn` finds the run of the eye's cell and joins the runs over
  it (same material, touching, the lower full) up to the surface, its top cell's fill; the eye is in the fluid under
  it, or reads that surface from up to `LIQUID_EYE_REACH_CELLS` (4, 2 m) over it, so waves can rise over the near
  plane. A view holding the eye wins, else the highest surface; its material's resolved block gives what follows.
  Mesh water (the `water` kind, a made spline's) has no runs: the eye is never in it.
- **The pass**: a node after the fog volumes, before depth of field and bloom, drawn while a view draws liquid (the
  post stack is then built; a scene with liquid and no other post effect draws without MSAA, as fog volumes do) and
  switched by a uniform while the eye is in or near a fluid. A pixel is under water where its near-plane point lies
  below the still surface + the waves' height over that world point (project-model's `waveHeightAt` in TSL,
  `fluidWaveHeightAt`: three steps back from the moved surface), with a 1.5 px line darkened 70 % along the split.
  Under it, over the metres m of water its ray runs through (to the scene, or to where it rises through the still
  surface; at most 256 m): colour × mix(tint, 1, exp(−absorption · m)), then mixed toward the fog colour × daylight by
  1 − exp(−density · m), alpha 1. While the eye is in it: caustics × (1 + k) on what lies under the surface (not the
  surface or the sky), k = web × strength × 3 × exp(−absorption · depth) × daylight, the web two drifting Worley
  patterns' edges (F2 − F1 < 0.22) at the surface point along the sun's slant, cells `caustics.scale` across; shafts
  add tint × strength 0.6 × (12 depth reads toward the sun's screen point over 0.6 of the way, counting the surface or
  sky seen, weighted 1 − t) × radial streaks (48 round the sun) × how far the sun lies ahead. Daylight: 0.08 + 0.92 ·
  smoothstep(−0.05, 0.3, sun height) (1 with no key light). The tier's `fluid` row: shafts at medium and high,
  caustics at every tier.
- **From below** (the fluid shader): facing f = |n·v|; outside Snell's window (f under cos(asin(1/1.33)) ≈ 0.66, ±0.04)
  the surface mirrors the water under it, drawn as the fog colour unlit and opaque (total internal reflection);
  inside it the world above shows through, bent by the normal as from above (at least a metre's bend).
- **The listener's filter**: a low-pass (Butterworth, Q 0.707) on the sfx and voice buses (music and ui unfiltered)
  whose cutoff is 20 kHz out of every fluid (passes everything) and 20 kHz · (250 / 20 000)^muffle in one (water's 0.7:
  about 930 Hz), gliding with a 0.05 s time constant; the page tells it the fluid the last frame's eye was in.
- **Ambient sound**: round the listener (32 m across, 12 m up and down), swept a row of cells a step: falls dropping
  1 m or more (`fallPointsIn`), flowing surfaces (0.3 m/s or more) and shores (a still surface cell beside ground at
  its row, or beside an open cell over ground) a column a metre (`surfaceSoundsIn`); pooled by kind, liquid and 8 m
  cell at the middle of what each pools (falls louder by width × height up to 16, flowing by summed speed up to 8, shores
  by length up to 16); the nearest 8 with a sound in the liquid's `sound` set (falls `falling`, flowing `flowing`,
  shores `still`; none named: silent) play as looping sfx at their place (linear 3 → 32 m), 1 s fades, handles of
  their own (negative) outside the scripts' audio state; chosen again at each sweep's end.
- **Not built (cut, plan §7's first)**: caustics on the ground under shallow water seen from above (a term in the
  voxel surface and model shaders under a fluid column).

**The dressing asset, format 1 (47b.8, G5)** (`content.dressings`, project-model `dressing.ts`; a project resource
of kind `dressing`, each its own file `<name>.dressing.json`, `assets/dressings/` by default; set and deleted by
`setDressing {dressing}` and `deleteDressing {dressingId}`). A dressing is `{dressingFormat, dressingId, name,
species}`, in that order: `dressingFormat` 1 (`DRESSING_FORMAT`; any other is refused whole, a newer one as
`dressing_format_unsupported`), its id, its name (1–128 characters) and **`species`, an ordered list of species
entries** (it may be empty). Unknown fields are refused at every level. A species entry is, in canonical order:
- `model`: a model asset id (the model placed). Not checked against the project's assets: deleting an asset is
  never refused for it, and a model the project lacks grows nothing.
- `piece?` (H2, 49h.9; owner 2026-12-05; add-only within format 1): one piece of the model's file, 1–128
  characters: the base name of its top-level `<piece>_LOD<n>` (`_COL`, `_OCC`) nodes, as a model object and a
  scatter rule name a piece. Absent: the whole file. The cover draws that piece alone and a large plant is stamped
  from that piece alone (its render levels and its own `_COL`, where the file places them; the stamp cached by the
  file's digest and the piece). `setDressing` refuses a piece the model's current file does not hold
  (`reference_missing`, the file's pieces named), checking only a (model, piece) the dressing did not name before;
  a model not imported yet is not checked; a model imported again without the piece grows nothing of that species.
- `class`: `cover` | `large`. **Cover** (grass, flowers, reeds, pebbles) is made near the camera from the voxels
  and never stored. **Large** (trees, bushes, boulders) is stored, round-tripped and shipped, and **placed by no
  engine code** until 47p.
- `density`: candidates per m², 0.0001–100 (each kept where its conditions hold fully).
- `spacing?`: metres kept between the entry's copies, 0–8 for a cover entry (a chunk's cover is made from the
  chunk and the chunks beside it, whose fields reach 8 m past a point), 0–100 for a large one. Absent: 0.
- `scale?`: `[min, max]`, a random uniform scale between them, 0.01–100. Absent: `[1, 1]`.
- `yaw?`: a random turn about up, 0 to this many degrees, 0–360. Absent: 360.
- `align?`: 0 upright to 1 along the ground's normal. Absent: 0.
- `sink?` (V1, 50.2; owner 2026-12-07; add-only within format 1): metres each plant is lowered into its ground,
  −100–100. Absent: 0. A cover point is lowered where it is drawn; a large plant's foot is placed lowered (stored
  in its tile's list and stamped there), so a change of it makes the species' tiles again.
- `seed?`: a whole number; with the entry's place in the list it picks its jitter, sizes and turns. Absent: 0.
- `conditions?`: where it grows. **Exactly these eleven** (`DRESSING_CONDITIONS`), each left out meaning any, read
  from the surface fields of the surface a candidate stands on (format spec §3.7; `voxel-engine.md` §6 row 1):
  - `material`: a set of voxel material ids, 1–4,095 (the surface cell's is one of them);
  - `role`: a set of role names a surface can have (`terrain`, `wall`, `floor`, `roof`, `foundation`, `stair`,
    `pillar`);
  - `slope`: a range in degrees, 0–90;
  - `height`: a range in metres, in the grid's own frame;
  - `sky`: `true` (under open sky only) or `false` (under cover only);
  - `wetness`: a range, 0–7 (the cell's wetness);
  - `waterDepth`: a range in metres of liquid standing on the surface (0: dry; `{max: 0}` is dry ground only);
  - `materialEdge`: a range in metres to the nearest surface of another material, 0–8;
  - `construction`: a range in metres to the nearest built cell (a block role, or a structure's stamp), 0–8.
    Both distances are the surface fields', searched 8 m out: 8 also means "none nearer";
  - `noise`: a range, 0–1, over value noise across the ground, with the noise's own `scale` (metres between its
    bumps, 0.01–100,000; required) and `seed?` (a whole number; absent 0);
  - `area` (H3, 49h.9; owner 2026-12-05; add-only within format 1): a list of boxes, at least one, each
    `{grow: "inside" | "outside", min: [x, y, z], max: [x, y, z]}` in that order, in world metres, min ≤ max on
    each axis (faces count as in). A point (the surface's x, height and z) passes where it lies in one of the
    `inside` boxes (any point, when none is listed) and in no `outside` box: 1 or 0, never a fade. No count of
    boxes is bounded. Read in the same rule pass by both classes (the cover's points and the large set's
    candidates). A change of a large species' boxes alone (its other fields, and whether it lists any `inside`
    box, unchanged) makes again only the plant tiles each box that came or went meets, grown by the plants'
    reach; the first `inside` box or the last one going is a change of the whole ground of the materials naming
    the dressing. A painted mask channel is a later step.
  **A range** is `{min?, max?, fade?}` (the engine's rule range, `@thirdlight/shared` `FadeRange`): 1 inside
  `[min, max]`, an absent end open, falling to 0 over `fade` past an end (absent or 0: a hard edge). **A species
  grows at the product of its conditions** as a share of its density (`@thirdlight/voxel` `dressing-rules.ts`,
  `dressingShare`; `dressingWhyNot` names the first condition, in the order above, whose value is 0).
- **The drawing fields** (V1, 50.2; owner 2026-12-07; add-only within format 1), after `conditions` in this order,
  each absent meaning what every dressing drew before them; each a scatter rule's own field with its bound:
  - `castShadow?` (large): the plants cast the key light's shadow. Absent: false (left out when false).
  - `shadowDistance?` (large, only with `castShadow: true`): only plants within this many metres of the camera cast,
    1–10,000, into the moving shadow map. Absent: every drawn plant casts, into the cached static map. The Dressing
    card writes the foliage near ring (`FOLIAGE_NEAR_METRES`, 40 m) when it turns shadows on.
  - `blobShadow?` (large): a soft dark disc of this radius (metres at the plant's scale, 0.05–100) on the ground
    under each plant near the camera. Absent: none.
  - `impostorSize?` (large): a screen size (the density falloff's bounds, to 1) below which a plant draws its
    octahedral impostor instead of its meshes. Absent: its meshes all the way.
  - `coverDistance?` (cover): metres from the camera the cover reaches, 1–10,000, thinning out from 60 % of it.
    Absent: the cover path's 40 m (`SCATTER_COVER_DISTANCE_DEFAULT`).
  - `bendAway?` (both): a factor on how readily the plants give way to passing subjects, the interaction field's
    bound (0 never). Absent: 1 (left out when 1).
  **A field of the other class is refused** at `setDressing` (`field_unexpected`, saying why: ground cover never
  casts the key light's shadow, draws no disc and thins out before an impostor; a large plant is drawn to the
  detail reach), as `shadowDistance` without `castShadow`. A change of the drawing fields alone (all but `sink`)
  makes no plant tile again: they reach the draws through the species' rule (`dressingSpeciesRule`).
Canonical form: fields in the orders above, defaults left out (a 0 spacing, `[1, 1]`, 360, 0, a 0 seed, an empty
range, an empty `conditions`, a 0 sink, `castShadow: false`, a `bendAway` of 1), the two sets ascending, the area's boxes in the order given, **the species in the
order given** (an entry's place is
part of its seed: moving an entry moves its plants). The placement fields (`density` … `seed`) are a scatter
rule's own, with its bounds (`SCATTER_LIMITS`), so the rule scatter core places an entry as it places any ground
cover rule. **Nothing else is stored**: no per-plant list, no painted density (the two reserved record bits stay
unspent), no hand-added or erased plants.

**Rule plants keep clear of props.** A cover point inside a hand-placed prop's box across the ground, from 0.5 m
under its foot to its top, is not grown. The box is the prop's shape as the light stamps read it (its collider,
else its model's bounds; `propBounds`), handed to the cover source as plain numbers: nothing is stored on the
prop or the dressing for it.

**What a build ships (47b.8).** The catalog's `dressings` block: the dressings the shipped (resolved) materials
name, each as authored; their species' models (cover and large) are assets of the build and dependencies of the
project-wide blocks. A dressing nothing names ships nothing.

**Owner note (47b.8, G5, 2026-11-26):** approved with plan 47b (§4): "`voxel.dressing` on the material record, and
the dressing asset (format 1). A material names one dressing asset. The asset is its own file: an ordered list of
species entries, each a model, a class (cover or large), density, spacing, scale and yaw ranges, alignment, a seed
and conditions. 47b places the cover class; the large class is stored and placed by 47p. Project schema bump with
an upgrade step that adds nothing." Defaults chosen, owner to confirm (plan 47b §8 "47b.8"): the schema bump is a
**recorded step of schema 8** named `dressing` (how every change since 8 was made; it changes no document, and a
project's `upgrades` list gains the name on its next open); the record's own `dressingFormat`, `dressingId` and
`name`; scale as `[min, max]` and yaw as 0 to a number of degrees, the scatter rule's forms; a range with a `fade`;
each condition's form above.

**Owner note (47b.2, G3, 2026-11-26):** approved with plan 47b (§4): "Voxel material use `gas`: a fourth use beside
construction, terrain and liquid, with two fields for the plain look: colour and full density (per metre). 51 adds
its lighting and simulation fields." An add-only step inside project schema 8, as the record's other parts were
(no schema bump: a project without a gas material reads and writes byte for byte as before; a build before it
refuses the use and the field, as it refuses any unknown one). Default chosen, owner to confirm (plan 47b §8): the
two fields are one optional block `voxel.gas`, where 51's fields can join them, with the defaults and the range
above. A gas material's shader family stays what its shader gives (`standard`): how a gas is drawn is 47b.7's.

**Variants are material instances** (`instanceOf`, at most `MAX_MATERIAL_INSTANCE_DEPTH` 8 deep). An instance
inherits its chain's `physical` (number by number), `gameData` (top-level keys, the nearer level's winning; a
non-object replaces) and `voxel` fields (field by field, texture sets map by map) and overrides any. **The voxel id
is identity, never inherited**: an instance with its own `voxel {id, …}` is a voxel variant; one without is a mesh
variant only (no voxel use).

**Shader families** are a derived read, never stored (`materialFamilyOf`): `graph` (a graph material), `decal`,
`liquid` (water shader or liquid use), `projected` (construction or terrain use; the same record on a mesh draws
`standard`), `standard` (standard, foliage, atlas, trim, unlit); `effect` is the effect records'. No new shader
types.

**The kit binding.** The piece table's material → kit pairs (§3.9 of the kit page) are built from the records:
`boundVoxelKits(kits, materials)` gives each kit, as `materials`, the ids whose (resolved) material names it, then
the ids of its own format-1 list that **no material record names**; a liquid or a gas binds none. The kit check adds an info
row (`binding`, "Set the binding on the material") while a kit has a list. The editor's views compute it from
`queryGameConfig`; a build (Play and export) ships each kit with its bound ids, so the runtime reads one list.

**What a build ships.** The materials the game uses, resolved (instances folded in), each `physical` block
resolved against the project's profiles (every number filled in, the profile id kept, the profile's game data
under the material's own keys), so the runtime never reads a profile. **Every voxel material is used** when the
game holds a voxel world (`material-use.ts`): a world's cells name materials by voxel id, any id may be in its
files or painted at run time, so a build ships them all instead of reading every region file (46d.3b; default
chosen, owner to confirm). No format changes: the manifest's `materials` list carries them as any material.

**What the world draws (46d.3b).** The voxel surface's material table (a texel a voxel id: colour and pattern,
tiles and crack layer, relief layer and depth; three-adapter `voxel-surface.ts`) is built from the records
(`voxel-material-looks.ts`): `params.color` → colour, `voxel.tileMetres` → the construction and the terrain tile
both (drawn at the nearest tile dividing the 512 m texture phase), `voxel.heightDepth` → the relief depth over the
height layer the page names; what a record leaves out, and every id no record names, keeps the per-id stand-in
(`voxelStandInLook`), the test pattern included until texture sets are drawn (46d.4a). A record change rewrites and
uploads the table only (the feeds rule: looks are shader data; no derive, mesh or grid upload), in Play, an export,
the Scene view and the voxel world page alike. Since 46d.4a the test pattern is gone from the default program: a
record's surface texture sets draw from arrays (§2), the colour tinting them; an id without a set draws its flat
colour.

**What the game reads (46d.3b).** `ctx.voxels.materialOf(id)` / `materialAt(x, y, z)` answer `{id, materialId,
name, use, kit, physical, gameData}` from the build's shipped records (`voxelMaterialInfos`; frozen), handed to the
runtime with the world ports. Chunk colliders keep the engine's one friction: Rapier's triangle-mesh colliders have
no friction per triangle, so per-material friction is game logic over these reads.

**Measured** (vitest, Node): a record with every part 414 bytes compact (79 without them); a project with all
4,095 voxel ids given a material loads (validate + canonical) in 63 ms, one material edit on the trusted block
5.5 ms, the list 1.65 MB compact.

**Owner note (46d.11, 2026-11-09): material blend distance.** The owner asked for the blend distance per material
with a world default, the smaller winning where two meet. An add-only step inside project schema 8, not a new
format: two optional fields, nothing else changes, an older project loads unchanged and draws as before (the
default is the 0.25 m the hosts drew with). `MaterialDef.voxel.blendMetres?` (above) and the `voxelWorld`
component's `blendMetres?` (0–0.5 m; absent: `VOXEL_MATERIAL_LIMITS.blendMetresDefault` 0.25 m, half a cell), both
canonical field by field (the world's after `decalLayers`). Drawn: the material table's third block carries each
material's own value in b (−1: none); the world's is the surface's uniform. Of the eight cells round a pixel the
narrowest blend any solid cell asks for (its material's own, else the world's) is the blend there
(three-adapter `voxel-surface-blend.ts`, `seamBlendMetres`), so both sides of a seam blend alike; air asks for
nothing. Shader data only (the feeds rule): a record edit uploads the table, a world's object edit sets the
uniform; no derive, mesh, grid upload or new program. Play, exports and the Scene view read the world's value from
the scene's `voxelWorld` object (the same link as its decal layers); the voxel world page has no object and takes
`?blend=` (default the engine's), its records' own values as the hosts. Cost: eight more table texels a pixel (13
in all; a 4,096-texel float table, cache-resident).

**Owner note (46e.11, 2026-11-17: approved with changes, relayed by the owner's other session): emissive voxel
materials.** An add-only step inside project schema 8, not a new format and with no new field: the voxel path reads
two fields the material record already has, `params.emissive` (a colour, default black) and `params.emissiveIntensity`
(0–16, default 0; `MATERIAL_PARAMS`). A voxel material whose strength is over 0 and whose colour is not black
**glows**: its glow is the colour in linear light × the strength, a radiance in the units the lights use (a white glow
of strength 1 is as bright as a white wall lit by π units of light). Inherited along an instance chain as any
parameter. The glow is the material's, never the voxel's: nothing is stored per voxel, in a region file or in the far
cache; every project, build and export stays byte for byte as it was.
- **Drawn** (no mask): the material table carries each id's glow (the a of its tiles, relief and layer texels, which a
  pixel reads for its materials already: no new read, no new binding); a near voxel surface (level 0 and the level
  1–2 mesh rings, every draw path) adds glow × the pixel's colour (its texture set's albedo × the tint, or its flat
  colour without a set) to its emissive, blended between neighbouring materials as the colour is, so a glowing block
  keeps its texture. The test patterns' debug program draws none. Past the mesh rings the far field draws the
  material's one value (below, "Lit") unlit since 49h.8: *Far glow* under the far field's bricks.
- **Lit**: the voxel light volume keeps, for each kept level-0 open cell, beside its bounce colour, the mean glow of
  the solid cells across its faces, each solid cell's glow being its material's one value: glow × its mean colour (the
  tint × its wall set's texture mean, measured once on the GPU as for the bounce colour; the tint alone without a set
  or before the means are measured): a second 32-bit word a cell (RGB9E5, as the light), written only where some cell
  glows, never stored on disk. A ray of the update that meets a surface sees that glow + its bounce. Each kept brick's
  glowing faces are also emitters in the volume's own lamp table (a rectangle a facing: their power over their
  bounding rectangle); the cells of the bricks an emitter reaches aim at it (π L × the exact form factor, behind a
  walk), and their rays leave out the glow an emitter counts, so each glow is counted once.
- **Edits**: shader data only (the feeds rule): a paint or a dig of a glowing material rewrites the cells' words as
  any grid change; a record edit rewrites the table and the cells beside the materials whose glow or bounce colour
  changed, and marks what their light reaches; no derive, mesh or grid upload.
- A project whose voxel materials already carry a glow (ignored until now) starts to glow. No glow in the far field
  in 46e-b. Where a texture set's ORM map has an alpha, it is the glow mask: §2, "Owner note (46e.11, 2026-11-18): a
  glow mask in a texture set's ORM alpha" (drawn glow × mask; the volume's one value glow × the mean of what is drawn).

## 2. Texture sets

**Owner note (46d.4a, 2026-11-08):** an add-only step inside project schema 8 and runtime manifest v5, not a new
format: one optional catalog block (`voxelTextures`) and a fourth block of rows in the surface's material table (a
runtime texture, not a file). A build or project without voxel texture sets reads and writes byte for byte as
before. Nothing in the approved format spec, the role spec, the texture layout or kit format 1 changes. Default
chosen, owner to confirm (plan 46d §9).

**The arrays.** Per map type one texture array: `albedo` (sRGB, **the height 0–1 in A**, linear; texture layout v1
as amended 2026-11-09), `normal` (tangent-space, OpenGL green up, its A unused), `orm` (occlusion, roughness,
metalness; **its A the glow mask**, below). A layer is one distinct texture set of
the voxel materials' `voxel.surfaces` (`project-model` `voxel-surface-textures.ts`, `voxelSurfaceTextures`):
layers numbered in ascending voxel id, wall then floor then ceiling; equal sets share a layer (a floor falling back
to its wall, two materials on the same textures). A set without an albedo has no layer (its surfaces draw the
material's flat colour); a set leaving out a normal or ORM map takes that map's neutral constant layer (a flat
normal; AO 1, roughness 0.8, no metal, glow mask 1: `VOXEL_ORM_ABSENT`); a map no set names has no array (the surface
reads its neutral value).
The page draws them from its material pool (below, 49h.2a), never as whole arrays: sets may differ in size, each
file laid in its slot by its own. Authored size: 4096² for a 4 m construction tile (1024 px/m), so a 2 m terrain tile carries 2048 px/m.

**Owner note (H1, 49h.1, agreed 2026-12-05; changed by D-A the same day): voxel material textures shipped by
material, KTX2 only.** An add-only step of runtime manifest v5; the project's stored texture assets are unchanged. A
voxel set binds only single-image KTX2 textures (Basis Universal ETC1S or UASTC, no array, no cube map) holding their
whole mip chain down to 1 × 1; `setMaterial` refuses any other with the reason (project-model `voxel-set-files.ts`,
read from the texture's recorded facts: a (map, texture) the material did not name before is checked, so an old
binding stays editable). The engine never encodes a voxel texture: a build lists and ships each stored file as it is
(`backend` `voxel-map-files.ts` reads its header only), under `vmap-<digest>` with its mip parts like any streamed
texture. No backend join, no project-wide array. A set naming an image bound before (or a texture imported again as
one) keeps its data, draws flat and has one Problems line a material and texture (`voxel_texture_not_ktx2`,
`voxel-set-problems.ts`), withdrawn once the texture is a KTX2 again; Play leaves it out of the build and names it
(`voxel_map_flat`), an export refuses it (`export_scene_invalid`).

**The build's block** `voxelMaterialMaps?: [{map, texture, id, width, height, levels, byteLength, encoding, materials}]`
(project-model `voxel-material-maps.ts`): a row a (map, texture), the shipped texture's id, its file's size, levels,
byte length and encoding (`uastc`, `etc1s`), the voxel ids naming it. Absent when no voxel material has a set with an
albedo. (The older `voxelTextures` block, each map's joined array, is gone from the manifest.)

**The material pool (49h.2a; default chosen, owner to confirm).** Each page draws the voxel surfaces' texture sets
from one pool (three-adapter `voxel-material-pool.ts`, made by `WorldLooks`: Play, the Scene view and the voxel world
page alike), keyed by (map, texture), not by material, so variants naming one file share its slot. One compressed
array texture a map (albedo, normal, ORM: `voxel-map-pool.ts`) of slots as large as the largest file named, at most
one construction tile at the level's texel density (`voxelPoolSlotEdge`: 2048² at low and medium, 4096² at high): the
town's 1024² files sit in 1024² slots, 16² bench files in 16² slots. Play knows every file's edge from the build's map
rows (`voxelMaterialMaps`' `width`), so its slots are sized when the records come, before anything is written, and
never made again in a Play: a larger file found later is laid in from its level of the slots' size. The editor's views
size them from the files they open (the means read every named albedo's head first); there a larger file found later
makes the three arrays again at its edge and the slots refill, smallest levels first. The slot count is the tier's memory table entry `voxelMaterials` (low and medium 1,024 MiB, high
2,048 MiB) over a set's bytes at that edge (a byte a texel: 256 at 1024² or less, 64 at 2048², 32 at 4096²), capped at
the device's array layers (256), never by a material count; an array starts at 4 layers and doubles by GPU copy as
slots fill. One edge serves the three maps (the shader measures every read's level in it).
Each frame a residency a map (`voxel-material-residency.ts`) ranks the textures the drawn chunks hold (the chunk
derive's material lists, `VoxelChunkView.materialUses`; a structure grid's placed by its root) by distance from the
eye's path over 1 s ahead, wants the nearest that fit, evicts the least recently wanted, and loads 4 at a time. A file
is read a mip part at a time, smallest first (`voxel-slot-files.ts`: the KTX2 as stored, transcoded by the page's
KTX2 loader in its workers), each level written into its slot within 4 MiB a frame (`region-texture.ts`). While a scene
comes in that nobody sees yet (`FrameArbiter.unseen`: a loading screen over the picture) an array loads `UNSEEN_LOADS`
(32) at a time, a file's parts are read at once and transcoded in one piece, and the transcoder has the workers it has
before frames are drawn: a load's every step waits until the page is between two frames, and the scene's start waits for
its near textures. A file the
slot's size starts at level 0, a larger one gives the slot its levels from the slot's size down (its finer parts never
read), a smaller one stops at its own size. A file not square with a power-of-two side and a whole chain, unreadable,
or transcoding to another GPU format than the map's first is refused a slot (named once in Problems,
`voxel_map_refused`; the backend's set check also names a KTX2 not square or with a non-power-of-two side,
`voxel_texture_shape`, a line, never a refusal); a file not there yet, or a load with no progress for 30 s
(`VOXEL_LOAD_STALL_MS`), of its own or of one asked before it, is asked again after a back-off (1 s doubling to 30 s). A texture the host never lists (a
Play's build ships only KTX2s and leaves the rest out; the editor's map route refuses one) is refused at once, draws
flat (its material's colour, its mean white) and is never fetched again; it is named where it was left out (the
backend's set check), not by the pool. The editor's views and the voxel world page read
`POST …/content/textures/voxel-map`, the same bytes, whole. The table's slot values and means are written whether an
array exists or not, for the materials whose values changed alone (a level written, a texture come or gone, a mean
read), and only their entry ranges are sent, once a frame.

**As sharp as it is seen (D2892, `voxel-material-sight.ts`).** Of a file's bytes three quarters are its finest level and
most of the rest the next, and what a picture reads of a texture ends where its nearest surface lies. So every full slot
holds its levels from the quarter slots' edge down (`VOXEL_QUARTER_LEVELS`), and a finer one only once a picture shows
it: texels a metre (the slot's edge over the material's largest tile) × metres to the nearest surface that wears it ÷
the pixels a metre covers at one metre (half the picture's lines × the projection's). A surface that faces the eye at the
corner of a picture is seen up to 1 + x² + y² times as fine as one in its middle (x and y the corner's tangents: 5.5 at
32:9 with a lens of 60°), so there are two steps: first the root of that and a quarter more, which covers the
inner two thirds of a wide picture and is what a scene's start waits for; then, once no load is on its way, the whole of it,
one texture after the other, the nearest first. The metres are those from the way the eye goes in the next three seconds
to the box of each material's surface cells in each eighth of a chunk (`JoinedDraw.boxes`, the format spec's per-chunk
join): by the chunk's ball alone all it holds would count as beside whoever stands in it, and by its eighths a street's
wall 8 m up as beside who walks below. A coarser node counts by its ball, from half its size on, for nearer it only
stands in until the finer ones have come. While someone looks on a slot is first filled to the quarter edge, so that it
is drawn from, and the finer levels come one texture at a time an array; behind a loading screen a load brings all that
is seen in one piece. What a slot holds it keeps. A picture without perspective, or a material whose tile nothing says,
asks for every level. The shader reads no finer than the slot's detail limit (`widening`), and a read that would is rare.

**What is there before it is drawn (D2893).** Behind a loading screen, once what is near is in, the textures of all the
game's materials come to the quarter edge as well (1.4 MB a map at 4096² instead of 22.4), drawn or not: who comes down
over a city sees all of it at once, and none of it was drawn before. A set whose full slots are filled keeps them while
there is room, across scenes and behind loading screens too.

**Means, never white.** Every albedo a material names has its mean colour from the first frames, without a slot
(`voxel-material-means.ts`): its file's head part (the header with the levels of 128² and below) read once a session,
16 at a time (the drawn chunks' albedos first, nearest first: the residency's ranking), transcoded to plain RGBA by a
second KTX2 loader of one worker, averaged on the CPU: the colour from its level of at
most 16², and beside it the mean of colour × the ORM's A at the 128² level (the glow mask). A material whose texture
has no slot (streaming, or past a full pool) draws its colour × that mean (before its mean is read, × a neutral mid
grey, sRGB 128: `MEAN_UNKNOWN`, never white), its normal flat and ORM neutral; the light
volume bounces the same means. A pool too small for the near field (64 m) draws the rest from their means: counted
(`overflow`) and one Problems line (`voxel_pool_full`), never a failure.

A KTX2 albedo with no alpha (its DFD has no alpha channel: an RGB image, or one whose A was 255
everywhere) holds no height: the page lists it (`ktx2HasAlpha`), marks its material's layer in the table with a quarter
(`VOXEL_LAYER_NO_HEIGHT`, dropped by the layer's rounding) and the surface reads mid height (0.5) for it, in the blend
and the relief alike; nothing is stored (default chosen, owner to confirm).

**The table.** The surface's material table (`voxel-surface.ts`, `TABLE_BLOCKS` 10 blocks of 64 × 64 texels) holds per
material id its wall, floor and ceiling slot values of each map (albedo block 3, normal 5, ORM 6) and each side's
albedo mean (blocks 7 to 9, linear rgb). A slot value is the slot plus `VOXEL_SLOT_STRIDE` (1024) × its detail limit
(the finest level written: reads are held at or coarser than it, so a slot sharpens as its levels arrive), plus a
quarter for an albedo with no height; −1: no set, or not resident (the mean then). The pool's arrays and values are set
together (`VoxelSurface.setTextures`) when a slot's limit changes, a texture comes or goes, or a mean arrives: the
table is rewritten and uploaded, no program, grid or mesh changes. The far shade reads the means alone.

**Drawing.** Construction (a cell of a construction role) picks the floor layer on a face whose normal points up
(y > 0.95), the ceiling layer on one pointing down, the wall layer on every other (roof planes included), mapped on
the build grid (U along the face, V up it, the tile's foot on the grid's 0 m line; `tileMetres`, default 4 m);
terrain draws its one set (the wall's) triplanar at its tile (default 2 m). Where ground lies over a built cell in a thin
layer, or ends against one, a pixel of it draws that cell's material too: laid as on the grid's nearest face
(`gridNormal`), not by the ground's smooth normal. A read's mip level comes from how far the surface point moves to the
next pixel, divided by the pixel's own tile: a texture coordinate's own derivative jumps where neighbouring pixels draw
materials of other tiles or projections, and draws a speck there. Each map is read on the same
projection; the normal map is turned by that projection's frame (the grid's U and V, or each axis's) and blended
between the two heaviest materials like the colour. The albedo is multiplied by the material's colour (`color`:
a tint, white for the set as authored). The image's first row is its top. Roughness is the ORM's G (wetness lowers
it), metalness its B, occlusion its R. The test patterns leave the default program (`?patterns=1` on the voxel
world page draws them).

**Owner note (46e.11, 2026-11-18: the mask entry approved as proposed on acc46e-11, relayed by the owner's other
session): a glow mask in a texture set's ORM alpha.** An add-only reading inside texture layout v1 and project schema
8: the A of a voxel texture set's `orm` map is the **glow mask** (0 no glow, 1 the material's full glow; linear). A
designer paints it into the ORM image's alpha (cracks of a lava rock, the lit panes of a window texture); an ORM image
without alpha, a set without an ORM map and a material without a set glow whole (the voxel ORM array's absent value
`VOXEL_ORM_ABSENT` (`project-model` `voxel-surface-textures.ts`) is the material graphs' absent ORM with A = 1; the
layered surfaces', decals' and graphs' own absent ORM keeps A = 0). Drawn: a near voxel surface's glow is glow × the
pixel's colour × the mask (the same ORM read, its fourth channel), blended as the colour is; so bloom follows the mask.
Lit: the light volume uses one value a material, glow × the mean of what it draws over its wall set (the tint × the
mean of texture colour × mask), read by the engine with the texture means from the files (49h.2a; before, measured on
the GPU from the arrays), never set by hand; the emitters' power is the same value. Nothing else changes: the arrays, their encoding (UASTC, linear) and their
GPU format and bytes are as they are; a mask costs file bytes of an ORM layer (3.4 % on a smooth 4096² mask, 18.7 % on
the bench's sharp 1024² crack mask). Not read by the far field (no glow there in 46e-b). **As built, where it differs
from the proposed text:** the volume's value is the mean of the product (colour × mask), not mean colour × mask mean:
the means' pass takes the colour mean from the ≤ 16² level as before and each channel's share the mask keeps from the
≤ 128² level of the albedo and the ORM's A read together (`TEXTURE_STREAM_TAIL_PX`, the always-resident tail; the
encoder's mips ring at a sharp mask's edges and drift its mean up by about a tenth at 32² and below), so a material
whose mask is 1 everywhere keeps its value of before exactly.

**Draw paths (46d.19; default chosen, owner to confirm; WebGPU only).** No format change. Each near draw (a chunk, a
mip node, a seam) takes one of four programs, chosen when its shader data arrives (`voxelDrawPath`): one solid
material in its grid (border cells included) reads one texture set, else two; construction alone at level 0 and
every draw from level 1 out reads one projection a map (the grid's UV on construction, the same pixels; on terrain
the normal's largest axis, sampled with that axis's gradients: no triplanar blend past 64 m), else level 0 reads
terrain triplanar. 18 / 9 / 6 / 3 array samples a pixel. Seams take two materials and their level's projection.
WebGL 2 draws every surface with the full program. Near surfaces are occlusion culling's draws: each tested whole on
the GPU (frustum and depth pyramid) and drawn through its indirect draw; the surface programs declare that no vertex
leaves its geometry's bounds (a relief geometry's bounds hold its relief).

**Residency (46d.4b; default chosen, owner to confirm; 49h.2a as built).** No format change: the files keep every
level. A quality level field `voxelTexelDensity` (texels a metre on a construction tile, one of 64 … 4096 in powers
of two; absent: the lighting tier's, `VOXEL_TEXEL_DENSITY_BY_TIER` low 512, medium 512, high 1024) sets the pool's
largest slot edge (4 m × density); sets are authored at `VOXEL_AUTHORED_TEXEL_DENSITY` 1024 px/m, so a 4096² file gives a
slot its levels from level 1 / 1 / 0. The pool is made again when the level's density or memory changes; it is not
streamed by the page's texture budget (its own memory entry, `voxelMaterials`, is in the memory report).

**Authored size (46d.4c, D532; default chosen, owner to confirm).** No format change. One encode of the pinned
KTX2 encoder takes 12 Mpix (`KTX2_SOURCE_PIXELS_MAX`); a larger image, up to `KTX2_IMAGE_PIXELS_MAX` (32 Mpix,
two 4096² tiles), is encoded in UASTC in stripes of the image's whole width and assembled (`ktx2-striped.ts`):
the top level's blocks are the stripes' blocks one after another (block for block what one encode would make:
UASTC blocks are encoded each on its own), the levels below are the image halved (colour in linear light, normals
renormalized, data as stored) until one encode takes the rest with its own mips; the container is that encode's.
Every mode, a colour image too, goes UASTC there (ETC1S's codebook spans the image). Measured on the 4096²
placeholder sets (one thread, the assembled effort): 14–49 s a map, 2.2–16.7 MB a KTX2, 13 levels, mean error
against the source 0.01–1.39 / 255 at level 0, decoded by three's transcoder. Imports, model texture extraction
and the slot route take it; an array of 4096² layers joins at most 16 of them (`KTX2_JOIN_LEVEL_BYTES_MAX`).

### Kit sheets and crack maps (46d.4c)

**Owner note (46d.4c, 2026-11-08):** no format change: kit format 1, the texture layout v1 and the manifest are
read as they are. Default chosen, owner to confirm (plan 46d §9).

- **A kit's one texture set is its pieces' GLB material** (owner B5): base colour, normal map, and occlusion /
  roughness / metal (glTF: R, G, B of one ORM image) with their factors, as the authoring export writes them. A
  model import extracts the images into KTX2 texture assets (the model's `textures`: image index → asset), which a
  build ships with the model; every host (Play, an export, the Scene view, the voxel world page) hands the GLB
  loader those textures, so a kit sheet streams and counts in the texture budget like any model texture. A kit
  names no material record: the voxel material's arrays dress its faces, the kit's sheet its pieces.
- **Mapping.** A kit with a trim layout (named or its own `sheetLayout`) reads every map at the world-anchored U
  of its run faces, the normal map's tangent frame from that U's screen derivatives; a kit without one keeps its
  authored UVs. Pieces draw lit (three's standard node material), camera-relative.
- **No image** (a placeholder material): a stand-in colour a kit. The labelled UV debug textures (a layout's debug
  set, or the cell checker) draw only on a page that asks (`?trimDebug=1`).
- **Crack maps.** A kit's `damage.crackTexture` (an image, one 4 × 4 m construction tile) is read into the crack
  array's layer (512²) by the brightest texel of each, so a map authored at the base tile's 1024 px/m (4096²) keeps
  its one-pixel cracks; laid on walls and roof planes as before.

### Height, height depth and wetness (46d.4d, 46d.10)

**Owner note (46d.10, 2026-11-09):** the owner moved the height to **the albedo's A** (the engine's layered
surfaces and the owner's convention); the normal map keeps no height. Texture layout v1 is amended add-only
([voxel-trim-layout.md](voxel-trim-layout.md) §9: the v1 row's "normal + height" was a drafting slip). The record's
map keeps the name **`albedo`** (no rename back to `albedoHeight`: records and builds made since 46d.4d stay valid,
and the map is still the albedo; its A is documented as the height, as a layered surface's albedo is), so nothing
stored changes. The albedo array is a height array (`TextureSlotSet.height`, the layered surface's rule): a layer
whose albedo has no height in A (opaque or one value) gets one from its brightness at assembly, so it never blends
by a constant. This replaces the 46d.4d note below where they differ. Default chosen, owner to confirm (plan 46d §9).

**Owner note (46d.4d, 2026-11-08; superseded on the height's home by the 46d.10 note above):** D531 resolved toward the approved texture layout v1 and R111: **a voxel
texture set's height lives in its normal map's A**, nowhere else. Two changes to this page's unapproved 46d steps,
not to any approved spec: the material record's map `albedoHeight` is renamed **`albedo`** (its A is unused) and the
catalog block's key with it (nothing of this branch is merged or shipped; a record or build naming `albedoHeight` is
refused as an unknown field), and no voxel array derives a brightness height any more (the layered surface's albedo
convention stays the layered surface's). Default chosen, owner to confirm (plan 46d §9).

- **Height.** The albedo array's A, 0–1 (1 the surface, 0 the material's `heightDepth` below it), read on the same
  layer and projection as the colour, in the pixel (blend, water, lighting) and at an explicit level in the vertex
  stage (relief). An albedo without a height in A reads its brightness height (above); a material without a set
  reads height 1: no relief, no crevice. The normal array's A is never read.
- **Height depth** (`voxel.heightDepth`, metres; absent `VOXEL_MATERIAL_LIMITS.heightDepthDefault`, 0.02) is in the
  surface's material table (third block, g) for every material; the r channel is the debug program's test height
  layer (−1 none).
- **Height blend, in metres** (three-adapter `voxel-surface-wetness.ts`, `heightBlend`): of the two heaviest
  materials (A, B with B's cell share s), each surface's level (h − 1) × depth is raised by its share times
  (the deeper depth + `HEIGHT_BLEND_CONTRAST_METRES` 0.01 m); the higher wins over that contrast. A whole share shows
  its material alone; two materials without depth blend by share. Colour, normal, ORM, the recess (relief) and the
  water all use that blended share, in the pixel and in the vertex stage (relief, explicit level).
- **Wetness R111** (`wetLook`; the voxel wetness bits, 0 … 7 → 0 … 1): albedo × (1 − 0.5 w) × (1 − 0.2 water);
  roughness × (1 − 0.6 w), then toward 0.03 by the water; the normal toward the surface's own by 0.4 w + water;
  the water line at w² × 0.6 of the blended height's 0–1, a pixel below it under water over a 0.04 shore. So levels
  1–2 only darken and shine, the crevices fill from level 3, level 7 stands as water in the lowest 60 % of the
  height range. Shader data only: no remesh, no format change (the bits exist since format v1).
- **Not covered:** kit pieces draw dry (their material does not read the cells' wetness; D538). Relief on the
  debug program (`?patterns=1`) keeps the engine's test heights (`voxel-relief.ts`) and its lighting normal from
  their screen derivatives; the texture sets' lighting normal is the normal map's.

## 3. Relief part

**Owner note (2026-12-27):** the owner asked for the carved voxel materials of 46d to be tried again at medium and high
now that the engine is WebGPU first, and said go. Derived data steps **49 → 50** (nothing stored, nothing to upgrade, no
world regenerated; a worker of another version is refused as ever). The relief part is no longer the surfaces again in
lattice steps, made by the workers round the focus (46d.5a, 46d.5b: withdrawn with its ring, its share of the stream
budget and its shadow casters). It is the bodies' faces as patches, which the GPU splits and carves for the picture it
is about to draw. The settings keep their names; `voxelRelief` now counts points along 16 pixels. **Off on every tier**
(`RELIEF_STEPS_BY_TIER` 0) until the owner has seen it and what it costs on a graphics card. Defaults chosen, owner to
confirm: the distances (16 m medium, 24 m high), one shadow for flat and carved, collision flat.

**The part** (`DerivedData.relief`, `@thirdlight/voxel` `relief-patches.ts`): every face the bodies of a level-0 section
draw, 8 bytes each: its cell, the way it looks, whether it shows its own cell's material alone, its crack, and what its
four edges and four corners may do. An edge is **flat** where the surface goes on, a **crease** where two bodies' faces
meet at a right angle (the record says which way the other face looks), or **stays** where the bodies end at something
that does not move with them (terrain, a liquid, a roof's planes, a beam, a cell a break cuts), a kit piece's edge told
apart. A corner is **free** where one plane or one crease runs through it, **carved** where surfaces looking along all
three axes meet, one way along each (a wall's top at a building's corner, a step's end; the record says which ways),
else it stays. It is read from the cells round the edge or corner alone, so every face at it says the same of it, in
this section or the next. The patches cover exactly the faces of the bodies' merged surface, which stays what collides,
casts, is picked, takes decals and is drawn far off. Outside the canonical bytes; a section derives it while its world
asks for relief (`DeriveInput.relief`, `stream-relief.ts`), so turning relief on derives the resident sections once, and
moving derives nothing.

**Carving** (three-adapter `voxel-relief-shape.ts`, one arithmetic for the shaders and the test that looks for cracks).
A point sinks below its face by its material's height there (the albedo's A, blended as the pixels are, at the mip
level of the points' distance). By a crease it also moves along its face as the other face sinks, and the height goes
over to the one both faces take at the crease, so a building's corner is notched where a joint reaches it. By a carved
corner it goes over to where that goes, as deep along all three axes (over three times the depth there, 5–25 cm), or
the tip would stand out of the edges beside it. Toward an edge or a corner that stays it comes to rest (12 cm; beside a
kit piece still for 8 cm, whole from 20 cm). **No
crack, by construction**: whatever a point of an edge does is worked out from what both faces know of it, and an
edge's points are its own level's, whatever the faces' insides are split to.

**Splitting** (`voxel-relief-pass.ts`, a compute pass each frame). For every patch of the surfaces in view and in reach:
culled by the view and by the side it shows; a level for each edge from its own middle and the deeper of the materials
at it, so its points stand 16 / n pixels apart, farther where the material is too shallow to show it; the inside takes
the finest of them. Up to 2⁷ stretches a face (a point every 4 mm), past 2⁵ as several lattices. The lattices are listed
by level for one indirect draw. The lists have room for many times what a frame can afford; a face past them would be
missing. Everything is worked out in the metres of the grid a chunk belongs to (the world's, or a structure's own,
`voxel-relief-grid.ts`), the eye put into that frame: there every place is exact, however the structure is turned, so
its faces meet as the world's do; only the finished points are turned into the world (`FrameNodes`; 32 frames at once,
the world's and those of the nearest structures). A split screen's pictures are split one after another, each for its
own eye and height in pixels, into its own stretch of the lists and arguments: the room is parted between them, as the
screen is.

**Drawing** (`voxel-relief-draw.ts`, `voxel-relief-program.ts`, `voxel-relief-store.ts`). The patches of the surfaces in
reach lie in one store of pages (4 MB, the nearest first where it is full). Which chunks are carved changes with the
ground pool's lists and goes by the nearest eye, once for all pictures: the pool leaves the bodies' indices out of those
surfaces' draws for the pictures (a second set of arguments) and the carved draw takes them; every other camera draws
the surfaces whole. A structure's surfaces are in no shared draw: a carved one leaves its bodies out of its own draw
range while a picture's camera draws it, and is kept out of the occlusion tests, whose second draw would take all of it;
it holds a row of the world's table only while its patches are on the GPU. The program is the surface's
own, its mesh attributes answered from the patch, so material, light and texture reads are the flat draw's. The points
move, the faces' normals do not; two things are added to the texture's own: along an outer crease the normal leans
toward the other face's, so the corner looks worn round (over 0.4 times the depth, `reliefWorn`; less where points
stand farther apart), and one that turns away from the eye is bent into view (a stone's side seen over its face's edge
would mirror the sky). Whether a point lies under a roof is read at each vertex; as these stand closer than the sun
field's columns, it goes over from column to column there (`SUN_FIELD_SOFT_COVER_KEY`). The program is built ahead in
the background like the pool's; until it is there everything is drawn flat. A chunk is carved whole or drawn flat
whole. **Flat**: one with a see-through subject behind it, one whose patches have not come; beside it the carving comes
to rest over 25 cm.

**Marks.** A surface a projected decal reaches is drawn by the shared draw that wears the decals (a draw of its own
until that one's program is built, as a structure's always is) and stays carved: only what is not carved of it is drawn
there, and the carved draw takes the world's decals while such a surface is in view. A carved pixel looks its marks up at the place on its flat face that it lies
below, and by that face's facing (`DECAL_PLACE`, `DECAL_FACING`, which the program's context answers): a mark lies over
the stones and through the joints as it was put on the wall. By its own place a mark would end where a joint is deeper
than its box reaches, and by its own facing fade on a joint's sides. A clipped decal, a mesh cut from the flat surface,
stays in its plane and hides the joints under it.

**Settings.** `voxelWorld.levels.relief` (metres from the camera, 0: none; default 16 m = `DEFAULT_RELIEF_RADIUS_CELLS`,
never past `level0`): carved whole to 4 m before it, fading to flat at it (`reliefFade`). It scales by its tier's own
`RELIEF_RING_SCALES` (low 0.71, medium 1, high 1.5), or by the level's `voxelRings` when it sets one. A quality level's
`voxelRelief`: `RELIEF_STEPS` 0 | 2 | 4 | 8 points along 16 pixels; absent, its tier's. A page takes `?voxelRelief=n`
for every level. `ctx.voxels.setRings({levels: {relief}})` changes the distance at run time; `rings()` reports it and
`reliefSteps`. Play, exports and the Scene view draw it (`VoxelWorldDraws`); WebGPU with first-instance indirect draws
only, elsewhere everything is drawn flat. The Scene view builds its other programs at their first draw: it hands the
warmer the shared ground draw's and the carving's once a world asks for relief (`warmCarving`), so without relief it
draws as before, and, drawing on demand, it draws on until they are there (`VoxelGroundPool.coming`).

**Shadows and collision** are the flat surface's: carved surfaces cast none of their own, and a carved point asks for
its shadow from where it would lie on its face (`receivedShadowPositionNode`), so a joint gets no shadow of its own from
the maps; the contact shadows (`post-contact-shadows.ts`), which march through the depth as drawn, find those of the
deeper ones. The pixel works that place out from its face's plane, which comes to it in a flat varying: a pixel node
that names a value the vertex stage kept would have three do the whole carving again for every pixel, wrongly (its
inputs are flat there).

**Not carved:** roof planes, terrain, what is left of the cells round a hole (`break-surface.ts`), levels past 0, the far
field; they keep their heights in their normals and blends.


## 4. Far-field data

**Owner note (46d.7a, 2026-11-08):** derived data steps **30 → 31** (nothing stored, nothing to upgrade, no world
regenerated; a worker of another version is refused as ever): the chunk tree's downsample closes narrow openings and
keeps wider ones as openings. Level-0 results are v30's byte for byte. A new derived store, the **far cache**
(format 1), is never committed and is built again whenever its format or its world's revision differs. Nothing in
the approved format spec, the role spec, the texture layout or kit format 1 changes. Default chosen, owner to
confirm (plan 46d §9, the 46d.7a defaults). The draw modes that read it (voxel-mip meshes, ray-marched bricks) are
46d.7b and 46d.7c.

**Openings at the coarser levels** (`voxel-mips.ts`, every level ≥ 1, near rings and far tree alike). Before a
parent is downsampled from its 8 children, an opening narrower than `MIP_OPENING_KEEP_CELLS` (2) parent cells is
closed in the body round it: its width is the middle of the three run lengths of opening cells through a cell
(the shortest is the wall's thickness), in child cells, clipped at the parent's sides; it closes only when a body
cell ends that run on a side, takes that body's role and its own material, and is whole. A parent left with no
solid or liquid share but holding an opening cell is an opening (drawn as open space, like air; a gas in the same
parent does not take it: format spec §3.7, G2), so a wider opening
keeps its width up the levels until it too is that narrow. So a 0.5 m door or window is wall at level 1 (no
"legs" under a far front wall), a 3 m gate stays open at level 1 and closes at level 2.

**The far tree** (`@thirdlight/voxel` `far-tree.ts`). The chunk tree over the whole world: a level-L node covers
2^L chunks a side (16 m · 2^L) and holds the voxel mip of that block, a chunk-shaped block of 0.5 m · 2^L cells.
The tree keeps levels `FAR_MIN_LEVEL` (2: 2 m cells, 64 m nodes) up to its top level, the lowest at which at most
two nodes span the world's widest side (`farTopLevel`; 8 for 8 km, nodes 4 km). A node whose 8 children are one
whole solid value (not roof, not opening) is that value without a downsample, which is what the downsample gives.

**The far cache** (`@thirdlight/workspace` `voxel-far-cache.ts`), per world in the project's
`cache/voxel-far/<world>/` (`FAR_CACHE_SEGMENTS`; the project's `.gitignore` keeps `cache/` out of git):
- `far.json`: `format` (1), `worldId`, `edge`, `footprint`, `minLevel`, `maxLevel`, `revision` (the world's when
  built; -1 after a rebuild that was stopped part way, `FAR_REVISION_NONE`: no world's, so the cache is built again
  whole at its next read), and per level its sorted region file names, nodes and bytes.
- `L<level>/`: the level's nodes in region files of the world's format (stacked, the world's footprint and id, zstd
  per node, uniform nodes as 12-byte entries), node (nx, ny, nz) of level L stored as "chunk" (nx, ny, nz). Read,
  checked and decoded by the code that reads the world.
- Deterministic: the same world gives the same bytes whatever order or process builds it. A full build works one
  region column at a time (levels `minLevel` … the level at which a node spans one region, 4 at 256 m), in workers,
  then the levels above from those nodes, into a fresh folder moved into place last.
- An edit's changed chunks make exactly their ancestors at the kept levels stale (`farAncestors`); a rebuild
  (`rebuildFarCache`) builds those, reading their untouched children from the cache, rewrites only the level files
  holding them, then what is made from them (bricks, fine bricks, channels) and, last, `far.json` with the new
  revision, so one cut short leaves a cache that reads as stale; the result equals a full build byte for byte.
- An export ships `farCacheFiles` (the manifest and the files it lists) beside the world's region files, from the
  draw modes' item on (46d.7b: nothing in a game reads it before).

**Selection** (`FarSelection`). Every top-level node holding anything is drawn, or opened into its children while
its on-screen error (2^L cells × pixels a radian / its distance from the eye, at least its own size) is over
`FAR_ERROR_PIXELS` (2 px); an open node closes again only under (1 − `FAR_HYSTERESIS`) of it (0.25). Opening that
would pass the byte budget (`FAR_BUDGET_BYTES`, 48 MiB of stored node bytes) keeps a node closed, largest error
opened first. Nodes wholly inside the box the near rings load are not drawn; nodes reaching into it open down to
the lowest kept level and are marked (`nearOverlap`) for the draw modes to meet the near field. The top level
covers the world, so nothing is cut off at any distance.

**Owner note (46d.7b, 2026-11-09):** the far field drawn as voxel-mip meshes. No stored or derived format changes
(derived 31, far cache format 1 as above); added: the far cache's serving routes, the export catalog's optional
`far` rows of a voxel world (add-only: a catalog without them draws nothing past the near rings), the far mesh job
and its wire, and two quality-level fields. Default chosen, owner to confirm (plan 46d §9, the 46d.7b defaults);
the ray-marched bricks (46d.7c) join as a second mode behind the same switch, and which is the default is the
owner's pick.

**Served and shipped.** The backend serves a world's far cache beside it: `GET …/voxels/<world>/far` (the
manifest and its files `L<level>/<name>` with their tags; 202 `far_cache_building` while it is built) and
`GET …/voxels/<world>/far/L<level>/<file>` by byte range, the same under a play's locator. A missing or stale cache
(another revision, world or format) is built in the backend on threads of its own, a region column at a
time, beside the world's commands. Every applied voxel command has the cache's ancestors of the chunks it changed
built again (`rebuildFarCache`) after it answers (`far: { queued }`, the chunks that wait, or `{ stale }` when the
cache was not current and is built again whole on its next read), and later while the editor has an edit mode open on
the world. `?settle=` says what the far route does with changes that wait: absent, it builds them all and answers
then; `unheld` the same, but a world held by an edit mode answers 202 `far_cache_held`; `never` answers the cache as
it stands (`voxel-engine.md` §2, *A command's far rebuild follows its answer*). An export ships the cache's files as content files beside
the world's region files; the catalog row's `far` is `{ minLevel, maxLevel, files: [{ name: 'L<level>/<file>',
digest, byteLength }] }`, files in name order.

**Selection.** As above, from the stream focus, with no near box: the far field draws under the near field
everywhere (see the near cover), so a chunk the near field has not drawn yet still shows its far stand-in. The
on-screen error is the quality level's `voxelFarError` (pixels at 720 rows and 60°; tiers low 8, medium 4, high 3,
`FAR_ERROR_PIXELS_BY_TIER`), the mode its `voxelFarField` (`bricks` | `mesh` | `off`, `FAR_FIELD_BY_TIER`: `bricks` on every tier since 46d.13c-1; `mesh` is the fallback).

**Far mesh job** (`far-mesh`, `@thirdlight/voxel` `far-mesh.ts`): a node's cells and its 26 same-level neighbours
as the cache stores them (27 entries, index `(dx + 1)·9 + (dz + 1)·3 + (dy + 1)`, null for air), meshed by the
world rules' mesher at the node's level (an apron from the neighbours, so same-level neighbours meet exactly), ground
and base surfaces in one buffer. A vertex is 12 bytes (`FAR_VERTEX_BYTES`): position `uint16x3` in 1/1024 cells
from 16 cells below the node's corner (`FAR_POSITION_ORIGIN_CELLS`), `uint16` look word (material bits 0–11,
wetness 12–14: the first solid cell behind the vertex along its inward normal, then below it, then round it),
normal `snorm8x3`, one byte 0. Every edge where the surface leaves the node's box hangs a skirt of
`FAR_SKIRT_CELLS` (2) of the node's cells along the inward normal, both windings, its triangles last
(`skirtTriangles`).

**Draw batches.** A batch (`ChunkDrawBatch`) may carry `far` (`added`: nodes with their meshes, drawn or drawn
again; `removed`: nodes) and `nearCover` (`min`, `size` in storage chunks and one byte a chunk, index
`x + size₀·(y + size₁·z)`: 2 (`NEAR_COVER_HIDDEN`) where the near field's drawn levels cover the chunk and every
chunk round it, 1 (`NEAR_COVER_EDGE`) in the drawn chunks of its edge ring, else 0; the edge ring is new in
46d.13c-2). A node
replacing others goes in with their removal in one batch once every new node of its group is meshed.

**Drawn** (three-adapter `voxel-far-mesh.ts`): one draw per level and 8 × 8 node columns (`FAR_GROUP_NODES`);
colour from the material table and the wall set's mean albedo (the array's coarsest level), darkened by wetness;
lit, no shadows. Depth: the camera's perspective depth of the distance × 1.05 up to half the far plane, past it
the logarithm of the distance up to 64 km in what remains of the depth range, so far nodes are never clipped at the
far plane and lose to the near field where both cover a pixel; a far fragment in a covered chunk is discarded, and
one in the near field's edge ring takes the distance at which its ray from the camera leaves the chunks drawn near
(`nearRunEnd`, walked through the near cover; meshes a vertex at a time, bricks a fragment at a time), so it shows only
through a gap in the near field and never in front of near ground, though a coarser far surface may lie above it (D577),
and what stands past the near field, the open sea first, stays behind it (D2282).

**Owner note (46d.7c, 2026-11-09):** the far field drawn as ray-marched distance bricks, the second mode behind the
same switch (`voxelFarField` gains `bricks`, add-only; a level without the field still draws meshes). No stored or
derived format changes (derived 31, far cache format 1); added: the far bricks job and its wire. The brick format's
constants (`DISTANCE_BRICK_*`, the tracer's hit and shortest step) moved into `@thirdlight/voxel`
(`distance-brick-format.ts`) with project-model and the tracer re-exporting them unchanged. Default chosen, owner
to confirm (plan 46d §9, the 46d.7c defaults); which mode is the default stays the owner's pick (46d.7d).

**Owner note (46d.13c-1, 2026-11-10):** the ray-marched bricks are the far field on every tier and in every host
(Play, exports, the Scene view, the voxel world page); the meshes stay as the fallback behind the same switch. One
build, one shading and one march are kept (below); the first build (occupancy distances from the node's own cells),
the flat and per-pixel fine shadings, the box-a-brick march and the rasterized bricks are retired (their last tree
is a0de93e3). No stored or derived format changes (derived 31, far cache format 1); the far bricks job's wire gains
nothing new since 46d.12/13b (`build`, `fine`). Default chosen, owner to confirm (plan 46d §9).

**Far bricks job** (`far-bricks`, `@thirdlight/voxel` `far-bricks-faces.ts` `brickFarNodeBy`, format in
`far-bricks.ts`): the same 27 entries as the far mesh job, and with the build `FAR_BRICK_BUILD` (`scale` 2,
`occlusion`) the node's children and one of theirs round them (`fine`: (2 + 2)³ entries of the level below, y
fastest; none below the far tree's lowest kept level, where the node's own cells are read at scale 1). The node's
32³ cells are 4³ bricks of 8³ cells (`DISTANCE_BRICK_CELLS`). Each corner sample is the exact signed distance (node
cells) to the solid read `scale` times finer, a part-full cell solid up to its fill as a height (from the side of its
fuller vertical neighbour, below on a tie; liquid and air are not solid): the distance along y to each vertical
corner line's solid or air spans, then the separable transform's x and z passes (exact: the solid's boxes have
their sides on the corner lattice), negative inside; a surface corner whose 8 finer cells are all whole moved by
½ − their mean fill (whole-cell steps round off by up to ⅜ of a finer cell). A gentle slope of part-full tops is
then a smooth slope, not terraces of the finer cells' steps (46d.13c-2; before, cells under half full were air and
the steps showed as contour bands, D569); quantized to a byte over ± `DISTANCE_BRICK_BAND_VOXELS` (2) cells
(`sampleOfDistance`: 0 is −2, 255 is +2). Read from an apron of the neighbours, so same-level neighbours share their
face's samples exactly. A brick whose samples are all > 0 is `DISTANCE_BRICK_OUTSIDE`, all ≤ 0
`DISTANCE_BRICK_INSIDE`, else stored; a surface lying on a brick face is drawn by its solid side. Output
(`FarBricks`): `side` (4), `bricks` (`Int32Array` 64, x fastest then y then z: block index or a code), `samples`
(729 bytes a block, x fastest), `looks` (`Uint16Array`, a word a sample: the material most top cells in its
trilinear footprint show, thin tops included, then tops a node cell above or below, then side cells only where no
top is in reach), `blocks` (4 bytes a block: brick x, y, z in the node and the node box faces it lies on, bits −x +x
−y +y −z +z), `bounds` (6 bytes a block: the brick cells the surface can be in, low x y z then high), `occlusion`
(a byte a sample: the field's ambient occlusion one and two cells out along the gradient, 0 shut … 255 open). Draw
batches carry a node's `bricks` instead of its `mesh`.

**Drawn as bricks** (three-adapter `voxel-far-bricks.ts`): every stored brick's samples are a 9³ region of a shared
r8 (filtered) 3D texture and its baked samples a region of a twin RGBA8 (filtered) one, uploaded per brick, given
back when its node goes, the atlas grown by GPU copies over frames (`voxel-grid-store.ts`, the near field's store too); a baked sample is the
look word's far colour from a palette the GPU draws with the surface's own `farColour` (`voxel-far-palette.ts`,
256² RGBA8, read back once and again when the material table uploads; resident bricks holding a changed word are
baked again) and its occlusion. Each node's brick table is a page of two more stores (a stored brick's region, its
bounds and node faces). **Far glow** (49h.8, G32; run time only, the far cache unchanged): beside the palette, each
material's far glow by the light volume's rule (glow × the mean of what its glow draws, `voxel-far-glow.ts`
`farGlowPalette`), taken again at each palette draw (and when the texture means arrive); a word whose glow changed is
baked again as one whose colour did. A coarse brick's sample carries its glow over its far colour (the channels'
sums, square-root coded up to 16 ×, `farGlowShare`) in a third r8 (filtered) store in step with the other two, read
by the shade as the filtered colour × the filtered ratio: the glow's strength, its surface colour's hue, spread as
the colours are. Fine bricks and the far meshes read their words' glow from a read-only storage buffer (a vec4 a
material). Every far draw adds it as its emissive. GPU: a sixth byte a sample (`FAR_BRICK_GPU_BYTES` 3,645 →
4,374 a brick) and 64 KiB a far view; the far shade samples 16 textures (was 15). One instanced box draw per group (as the meshes' groups), an instance a node (corner, cell
size, page, box = the union of its stored bricks' marched boxes), one material for all. Each box's back faces are
drawn; the fragment enters the node's box, walks its 4³ bricks in ray order (a 3D DDA over the page, at most
3 × 4 steps, `marchFarNode`) and marches each stored brick over its own box (its bounds, grown by
`FAR_BRICK_LIP_CELLS` (0.5) on the node faces it lies on, so a brick there hangs a steep skirt past its node;
`marchBrickBox`): field = the trilinear sample at the point clamped into the brick plus `FAR_BRICK_SKIRT_SLOPE` (4)
× the distance outside it, hit under the larger of `BRICK_HIT_VOXELS` (0.05 cells) and half a pixel
(`FAR_BRICK_HIT_PIXELS`), step the field (÷ 5 in the skirt), at least `BRICK_MIN_STEP_VOXELS` (0.25), at most
`FAR_BRICK_STEPS` (32) a brick; a ray that leaves the node first is discarded. Normal: the samples' gradient by central
differences `FAR_BRICK_SOFT_SPAN_CELLS` (2) either side, a tap past the brick's face read from the node's neighbour
brick there (its page entry) when stored, else held at the face, blended (smoothstep between cosines
`FAR_BRICK_SOFT_COS_NONE` 0.985 and `FAR_BRICK_SOFT_COS_FULL` 0.9945) toward the narrow gradient inside the brick a
cell either side (`FAR_BRICK_NORMAL_SPAN_CELLS`) where the two disagree (an edge), or the entered face where the
samples are clamped (deep under the surface) (voxel `far-bricks-soft.ts`; 49f.9: the narrow one alone banded with each
cell of height and jumped at brick faces); colour: one filtered read of the baked samples (the eight samples' colours
and occlusions blended by the hit's weights), the occlusion read open from `FAR_BRICK_AO_OPEN` (0.75) and darkening
to `FAR_BRICK_AO_FLOOR` (½) at most; depth: the hit's own (`depthNode`), the same mapping as the meshes, and the boxes
placed with that depth so none is clipped at the far plane. The half-resolution march (the voxel world page's
`?farRes=half`) was retired unused (D574, `archive/removed-phase-46d/`).
**Visibility pass and one shade** (46d.20a; WebGPU, the default there; `voxel-far-visibility.ts`; `?farPass=direct`
and WebGL 2 shade each fragment as above): the brick draws march in their own scene, drawn from the shade's
`onBeforeRender` inside the frame (after the depth pyramid: culled lists and the per-pixel reject as below) into an
RGBA float target with its own depth at the frame target's size; a hit writes one texel: its brick as its node's page
(numbered in the page store) × 64 + its place in the node (the shade reads the region from the page and the
neighbours' for the normal), its place in the brick (12 bits an axis over −1.5…9.5 cells), its view depth, and the face its
ray entered the brick by + 4096 × face code (1–6; 0 = no hit). One full-screen draw in the frame then shades each far
pixel once: its texel, the hit on the pixel's ray at that depth, normal and colour read from the atlas as above, the
standard material (the scene's lights and environment), the scene's fog at the hit's depth, the far depth (behind
the near field in its edge ring) and the hit's own motion for the temporal upscale.

**Baked light (owner note 2026-12-29):** `docs/plan-far-light.md`. A second page store beside the atlas holds a kept
node's traced irradiance and its share of the sun, four bytes a sample, and the far shade reads it in place of the
flat fill and the marched sun shadow where the shown look has a bake. No stored far format changes.

**Visibility feedback** (46d.20b; WebGPU with the visibility pass, the default there; `voxel-far-feedback.ts`,
`@thirdlight/voxel` `far-seen.ts`; `?farFeedback=off` makes none, and WebGL 2 and `?farPass=direct` have none: their
far field selects by screen error alone). Every `FAR_FEEDBACK_EVERY_FRAMES` (4) passes, while no round is out, two
compute dispatches in one pass right after the visibility pass: a clear, then a thread every `FAR_FEEDBACK_PIXEL_STEP`
(2) pixels a side reading its texel and, on a hit (its region read from its page entry), `atomicAdd` on its brick region's count and `atomicMin` on the bits
of its view depth (two u32 a region, indexed x + X·(y + Y·z) by the atlas's regions along each axis). The buffer is
copied for reading in the same turn and mapped whenever the GPU gets there (nothing waits). Each region's holder is
stamped with the far view's version when it was given; a round carries its frame's version and atlas shape, and a
region given later or given back is left out (stale). The round goes to where the world runs (`voxels.farSeen` to the
simulation worker, else straight to the page's simulation) as `FarSeenWire`: its number, the last far event its frame
drew (`FarEvent.seq`, the batch's `far.seq`) and per node seen: level, nx, ny, nz, pixels (counted × step²), nearest
view depth in cells. The far field keeps each node's last sighting and, for each ancestor, the last sighting under it;
a round not newer than the last is dropped. A node is *seen* when it, a node under it or its drawn stand-in was seen
within `FAR_SEEN_TURN_MS` (6 s); *unseen* once rounds have come for a whole window and none has; never a node wholly
inside the near field's load cylinder (the far view leaves those to it), nor one held seen (a node seen again after a
window unseen `FAR_SEEN_RETURNS` (2) times within 4 windows is held seen for 10: a coarse stand-in seen drawn coarse
and hidden drawn fine). The work order puts refinements under unseen stand-ins after the seen ones and ranks a seen
stand-in by the error it was seen at (its nearest pixel). Once the drawn and made nodes reach
`FAR_SEEN_RELEASE_SHARE` (90 %) of the far GPU budget, the selection also opens and ranks an unseen node by
`FAR_UNSEEN_ERROR_SCALE` (¼) of its error (two levels coarser; the top levels always drawn, never nothing), so the
budget goes to what is seen; below it the unseen keep their detail. A round that changes which wanted nodes are
unseen remakes the order and, while releasing, at most every `FAR_SEEN_RESELECT_MS` (400 ms) the selection.
No stored or derived format changes. Default chosen, owner to confirm (plan 46d §9).

**Culled on the GPU** (46d.17; WebGPU, where the frame takes the depth pyramid path; three-adapter
`voxel-far-cull.ts`): a brick group's nodes are rows of the engine's one culled-instance table
(`occlusion-instances.ts`), 16 floats a node in the group's instance buffer (corner + cell size, page + the box's
low corner packed a byte an axis in quarter cells, the world box from `COPY_BOX_FLOAT`, its spare float the packed
high corner). The groups draw in the second pass only (`AFTER_PYRAMID_KEY`), so the pyramid holds the near field
and everything else the first pass drew; the late dispatch tests each node's world box against the frustum's sides
and that pyramid, its nearest point in the far draws' own depth mapping (`far-depth.ts`), and the group's indirect
draw draws the nodes it lists. Nodes wholly inside the near cover's hidden chunks are left out of the view's list
(they stay resident and every other pass draws them). In the fragment, before the node march, a pixel whose ray
enters the node's box behind the pyramid's farthest depth there is discarded (`culledDepthAt`). Occlusion culling's
`auto` takes the pyramid path on WebGPU while a far field draws (the scene asks through `wantPyramidPath`). WebGL 2
and every pass but the view's draw every node as before. Not built (measured, not kept): normals baked per sample
(+40 % far GPU bytes, no measured gain) and a Lambert far shading (darker without the environment term).


**Owner note (46d.18, 2026-11-10): far cache format 1 → 2, add-only.** The owner's vista step 2 (relayed by session
thirdlight-65 with `docs/research/voxel-vista-performance.md` §4/§6): "The far cache stores finished bricks
(distance, colour, normal) per node, written when the world is baked and re-baked for edited nodes only; the runtime
job becomes decode + upload. Removes F5 from the fill. … Needs a far cache version bump (format spec §3.8, owner
note)", and "Bake at world-bake time as written (the bake itself may stay on the CPU: it runs once). For edited nodes
at runtime, try the brick build in compute". The owner's edit design of the same day (plan 46d §6d): "the bake is the
same builder code run ahead of time (identical bricks from identical voxels, or edited nodes seam against baked
neighbours); an edit dirties its node at each level plus border neighbours, workers rebuild those while the old brick
keeps drawing; rebuilt bricks stored beside the save, keyed by their source voxels' content, so a much-edited save
does not rebuild every load." What is stored is what the brick job made (distances, look words, occlusion, the
brick table, blocks, bounds); the colour stays the palette's bake on the page, so a material record's edit still
recolours without a bake. Default chosen, owner to confirm (plan 46d §9, the 46d.18 defaults).

**Baked bricks** (`@thirdlight/voxel` `far-bricks-baked.ts`, `@thirdlight/workspace` `voxel-far-bake.ts`):
- *Layout.* `far.json` gains `bricks`: `blob` (the node bytes' version, `FAR_BRICKS_BLOB_VERSION` 1), `scale` and
  `occlusion` (the build, `FAR_BRICK_BUILD`), and per kept level its region files, nodes and bytes, as `levels`.
  Folder `B<level>/` holds region files of the cache's own format (stacked, the world's id and footprint) whose
  entries are the level's nodes at their node coordinates, each a stored entry (zstd-packed where smaller) of the
  node's bricks encoded by `encodeFarBricks`: `TLFB`, version, side, flags (bit 0: occlusion), a spare byte, the
  block count (u32), then the brick table (i32 each), samples, looks (u16), blocks, bounds and occlusion, all
  little-endian. Every kept node has an entry (one with nothing to draw is a 268-byte table of codes).
- *Built.* A full build writes the nodes and their manifest first, then bakes a job a level file (the level's nodes
  in that file), each node's input made by `farBrickJobCells` from the cache's own entries (the function the far
  field's job uses) and built by `brickFarNodeBy` in a worker-kind store, so a baked node is the bytes the far field
  would build (vitest, byte for byte through its workers). The backend's build bakes on up to four threads of the
  far cache worker; the bench pool bakes in its workers; the bytes are the same whichever runner and order.
- *Read.* Readers take formats 1 and 2 (`FAR_CACHE_FORMATS_READ`); the backend builds a format-1 cache again
  (stale: "format 1"), and also one whose bricks' blob or build differs. Served under
  `GET …/voxels/<world>/far/B<level>/<file>` (as `L<level>`); exports ship them in the catalog row's `far.files` as
  `B<level>/<file>` (add-only names: an older catalog has none and its far field builds). A far source with bricks
  (`regionFarSource` `bricks`; Play, exports, the Scene view and the page) reads a node's entry at level
  `FAR_BAKED_LEVELS` (64) + its level; the far bricks job then only unpacks and decodes it (`input.baked`), off the
  page's thread. Uploads and the palette bake are unchanged.
- *Edits.* An edit's rebuild (`rebuildFarCache`, the backend's far worker, before the command answers) builds the
  nodes again, then exactly the brick nodes whose read box (the node and its margin of the distance band and a cell
  at the source level) meets a changed ancestor at their source level (`farBrickDirty`: the node over the change at
  each level and its neighbours across the side it lies on, up to 8 a level, 27 at the lowest level built from its
  own cells), and rewrites only the bricks files holding them; the result equals a full build of the edited world.
  Each is looked up first by its content key (SHA-256 of the build, the blob version and every cell entry it reads,
  in order) in the cache's `rebuilt/` store (a file a key, the oldest past `FAR_REBUILT_STORE_BYTES` 64 MiB removed;
  never shipped), so cells returning to a content built before (an undo, a redo) are read, not built. The page's far
  field, told the changed chunks, drops the stale baked entries and makes those nodes again while their old bricks
  keep drawing. The command's `far` answer gains `bricks` (`dirty`, `built`, `reused`, `ms`). Not built: a game's
  run-time edits and saves do not reach the far field (it draws the shipped cache; D594), and the compute brick
  build was not tried (D595).

**Owner note (46d.25a, 2026-11-12): fine bricks, levels 0 and 1, built on the GPU and never stored.** The owner
(2026-11-11, `docs/briefs/streaming-rings-2026-11-11.md` §1): "the gpu compute stage for brick generation at the
0.5/1m level should be attempted for anything beyond the detail ring. Could save us a great deal in simplification
and compute." No stored or derived format changes (derived 31, far cache format 2 as above: the fine levels are
never written anywhere); added, add-only: a far draw's `fine` (the block a page builds from) beside `mesh` and
`bricks`, and the world streamer's `fineBricks` setting. Off by default in this slice (behind `?fineBricks=1`);
default chosen, owner to confirm (plan 46d §9, the 46d.25a defaults).

**Fine bricks** (`@thirdlight/voxel` `far-fine.ts`, `far-fine-nodes.ts`; three-adapter `voxel-fine-bricks.ts`,
`voxel-fine-bricks-wgsl.ts`; WebGPU). The far tree gains levels 0 (0.5 m cells, 16 m nodes: a chunk) and 1 (1 m, 32
m) under its kept levels, never kept: with `fineBricks` on, the selection opens a kept level-2 node into the level-1
nodes over its chunks, and a level-1 node into its chunks, by the same screen error, hysteresis, GPU budget and
visibility feedback as every level, into those children whose blocks' chunks (the child's and one round it) are
resident in the streamer, unless the near cover hides the far field over the whole node (each chunk and every chunk round
it drawn by the near field; `FarFineIndex`). In the cover's edge ring the far field draws behind the near field, so fine
nodes open there: a level 2 kept closed there showed its 2 m roofs past the near roofs' silhouettes. Where the load ring ends across
a level-2 node it opens into its resident children only and stays drawn over the rest (`partial`): the page leaves its
bricks in the octants fine nodes cover out of its brick table (`farFineOctants`, in the same apply as the change), and
the fine nodes' skirts close the octant faces as at any level change. Elsewhere level 2 is the finest, as without. A fine node's input is its **cell block**, the very block the CPU build reads
(`gatherFarCells`): its cells at scale 1 (level 0: the chunk's own) or 2 (level 1: the chunks', twice finer than its
own) and an apron of `farCellApron` (4 or 7) finer cells round it, read from the streamer's chunks (the world's files
with the run-time edits over them), packed 16 bits a cell (fill level in bits 0–3, the cell's look word's place in
the block's own word list in bits 4–15; `packFarFine`); a block of only air or only solid is not sent. The page's GPU
builds the node's bricks from it in five compute passes: the corner field (the CPU build's exact distance to the
solid and air spans, along y per corner line, then along x and z, each within a window of the band: a nearer span
or offset always lies inside it and a farther corner stores the band either way; the surface rule for whole cells),
the stored-brick rule and bounds (`farBricksFromBlock`'s), and per stored brick its distance bytes, each sample's
look by the same vote (at most 8 distinct words a sample are counted), and its occlusion from its own bytes; the bytes are staged in rows a copy puts straight into atlas regions, and the brick
list and distances are read back for the node's page, its box and the CPU's inside test. The page applies a far
change holding fine nodes once all are built (later changes wait), so a swap stays a swap. An edit makes every fine
node whose block reads a changed chunk again from the edited cells (`farFineDirty`); its old draw stays until then.
With fine bricks on the near field draws only its level-0 ring, ending at that ring: levels 1 and 2 are not drawn,
and of their nodes only the one holding the focus stays derived (the mesh rings, their downsample and seams stay in
the code, off). Levels 2 and up are the CPU build's and the far
cache's as above: no level has two builders. WebGL 2 builds none: the voxel world page asks for fine bricks only on
WebGPU; Play or an export that falls back to WebGL 2 with the switch on has the page tell the simulation (`voxels.fine`
off) once the first fine node arrives that it cannot build (said once in the console), and the near field draws its
levels 1–2 again; without the switch every renderer draws as before.

*Fine samples hold look words, textured when shaded* (46d.25b). A fine block's words carry the near surface's
construction bit (`SHADER_CONSTRUCTION_BIT`, bit 15, above the wetness) for a construction cell, so the sample's look
word is the near grid's entry; the far cache's builds leave it out (their words index the far palette). Where a coarse
brick's baked sample holds its palette colour (RGB) and occlusion (A), a fine brick's holds its look word (red the low
byte, green the high) and the occlusion: no byte more a brick (3.6 KiB). The march marks a fine node's hit in the
visibility texel (its face code + 8); the one far shade, for a fine hit only (a branch), reads the eight samples' words
round the hit, takes the two heaviest by the trilinear weights and the second's share, and shades as the near surface
does (`VoxelSurface.farSurface`, the same `textureSetAt`, projection, height blend and R111 wetness): construction on
the 4 m grid tiles with the wall/floor/ceiling set by the hit's normal, terrain on the 2 m tiles blended over the
three triplanar axes (a fine field's normal flips its largest axis from sample to sample on a slope), at the mip whose texels are as wide as the pixel's footprint on the surface (explicit
level: distance × pixel angle ÷ the slant's cosine, at least ¼), the world point from the far view's root and the
floating origin's grid phase, so a texture lies at the same metres on a fine brick as on the mesh it continues. It
fades to the palette's colour (the two words' far colours, live from the table) between the far field's `fineFade`
distances (`farFineFade`: ending where a level-2 cell is the error on screen, or nearer where the load ring keeps level
2 closed, three chunks short of it, the middle of the band where level 2's near side lies; starting at half that), so the level 1 → 2 hand-over joins two palette colours. The colours and sets are
read from the material table and arrays when shaded: a material record's change reaches fine bricks without a
rebuild. What a fine hit reads is the view's `fineTexture` (`albedo`, the default: the quarter-class albedo array alone,
the side's ORM mean from the table and the brick's normal; `off`: the palette's colour), `?fineTexture=` on the pages; `setFar({ fineTextured })` turns it off at run time.

*Sloped roofs are the roof mesher's planes* (46d.25b-2; `far-bricks-roofs.ts`). A roof is stored as a one-cell 45° or
1:2 stair whose cells touch only along their edges; a field of those cells has no inside, so fine bricks drew it as
rounded steps a slanted ray passes between. A fine block (`gatherFarCells(…, fine)`) reads its roofs as the near field
does: a roof cell drawn whole with nothing solid above that the roof mesher's own reading (`roofReading`) lays as a
slope is a **plane cell**, the highest of its column; the block carries a **column table** (per block column, u32:
the plane cell's height plus one in bits 0–7, its top at the column's four corners in quarter cells by the mesher's
`roofTopAt` in bits 8–19, bit 20 a 1:2 slope; `FAR_ROOF_COLUMN`), sent beside the cells (`FarFineCells.roofs`, n² × 4
bytes, only for a block with roofs). A plane cell leaves the cell field (fill 0) and keeps its look word, and counts as
a top in the look vote (a cell under it is not one). The roofs' signed distance at a corner over a roof column is the
height off its plane times the slope's cosine (exact for the plane), elsewhere the distance to the nearest roof
column's span at its nearest corner, over a slab `farRoofThickness` (two sample spacings) deep, so a trilinear read of
the corners just under the top gives the top's plane; it joins the cell field by the least, on the CPU build and in
the GPU's z pass alike (`roofDistance` mirrors `farRoofDistance`). A second plane cell lower in the same column keeps
its cells. The far cache's builds (levels 2+) are unchanged. In the march, a ray entering a fine node's side more than
`FAR_FINE_DEEP_CELLS` (½ a cell) under its surface (the seam where a level-1 neighbour lies lower) takes the ground's
look at any distance, where a coarse node's side does so only within `FAR_INSIDE_LOOK_M` (D626).

**Owner note (46d.26a, 2026-11-12): far cache format 2 → 3, add-only, the fine levels a world bakes.** The owner
(relayed by session thirdlight-65, `docs/briefs/bake-level-2026-11-12.md`): "brick compute and storage should be
tunable per scene. Just select how fine grained scene gets baked with 2m being default but you can change it to one or
0.5 and have it all cached. At any level chosen the runtime brick compute is based on that so no realtime needed if 0.5
is selected or only 0.5 if 1 is selected." What it costs, measured first: plan 46d §8 "46d.26" and the owner page
`docs/briefs/bake-level-storage-2026-11-12.md` (the 8 km world: 355 MB at 2 m, 1.36 GB at 1 m, 5.0 GB at 0.5 m).
Default chosen, owner to confirm (plan 46d §9, the 46d.26a defaults).

**Fine levels baked** (`@thirdlight/voxel` `far-fine-bake.ts`; `@thirdlight/workspace` `voxel-far-fine.ts`).
- *The setting.* The `voxelWorld` component's `bakeLevel` (metres: 2, the default, 1 or 0.5; `FAR_BAKE_LEVELS_M`, its
  far level by `farBakeLevelOf`: 2, 1, 0). A world's cache bakes down to the finest any of the project's scenes asks
  (`voxelWorldBakeLevel`); an export ships the fine levels down to it, whole, never a finer one the cache holds.
- *Layout.* `far.json` `format` 3 gains `fine`: `bakeLevel` (the finest level baked toward, 0 or 1), `build`
  (`FAR_FINE_BAKE_BUILD` 1), `blob` (`FAR_BRICKS_BLOB_VERSION`) and `levels`, coarsest first, each with its region
  files, nodes and bytes and `columns` (its region columns baked, `rx,rz` at the level's node coordinates). A fine
  level's nodes are entries of region files in `B<level>/` (`B1/`, `B0/`) at the level's node coordinates, encoded as
  any baked node (`TLFB` v1, occlusion stored, zstd-packed where smaller): level 0's files tile the world as its own
  region files (a node is a chunk), level 1's span 512 m. A node is stored only where its block draws something; a
  node missing from a baked column draws nothing. The look words are the fine block's (the construction bit set).
  Readers take formats 1, 2 and 3 (`FAR_CACHE_FORMATS_READ`, and 4 since W7); any other is refused. A format-2 cache
  is current for a world baked to 2 m (the coarse levels are the same), and a fine bake rewrites its manifest as
  format 3 (the current format since W7: 4).
- *Built.* After the coarse cache is current, a region column of a fine level at a time, level 1 first, on the
  backend's bake threads (`FAR_BAKE_THREADS`, cores − 1, at most 4): a column's nodes from the world's files
  (`bakeFarFineColumn`: every node over a chunk holding anything, by `bakeFarFineNode`), then, in the world's queue,
  its files and its place in `columns` written (`writeFarFineColumn`); commands go on meanwhile and the chunks they
  change are built again in each column as it lands. A bake stopped part way goes on from the columns written; a
  full build of the cache (another revision on disk) starts it again. The far info answer carries `fine`: the level
  asked, whether it is baking, and per level the columns baked of the world's.
- *One builder.* `bakeFarFineNode` is the GPU build's CPU oracle: the block a page sends (`gatherFarCells(…, fine)`,
  `packFarFine`, `unpackFarFine`), `farBricksFromBlock`, `farBrickOcclusion`. A baked node is the CPU build of the
  same block byte for byte, and within 46d.25a's rounding of the GPU's.
- *Edits.* An edit's rebuild (`rebuildFarWorldCache`) builds again the fine nodes whose blocks read a changed chunk
  (`farFineDirty`) in baked columns, each looked up first by its content key (`farFineContentKey`: the fine build,
  the encoding and every chunk entry the block reads, in order) in the cache's `rebuilt/` store; only their files are
  rewritten. The command's `far` answer gains `fine` (`dirty`, `built`, `reused`, `ms`).
- *Shipped.* A catalog row's `far` gains `bakeLevel` (add-only; absent: no fine level shipped) and may list `B<level>/`
  files from it up to `minLevel`.
- *Read at run time.* A far source offers the fine levels the scenes ask (`fineBakeLevel`: whole in an export, by the
  region columns baked so far in Play, the voxel world page and the Scene view, from the far info's `fine` record), and
  per node whether its column is baked (`fineBaked`). The selection walks them as the fine levels (`FarFineIndex` with
  its sources: a baked child needs no chunk resident and counts as holding something until read; a node missing from
  a baked column reads as nothing to draw), its entry read at `FAR_BAKED_LEVELS` + its level and decoded in a worker
  as any baked node (no block read, no GPU build), the page uploading its samples as the GPU build writes them (look
  word in red and green, occlusion in alpha: `bakeFineFarBrick`), drawn and shaded by the same far pass. Levels finer
  than the bake are built from the chunks where `fineBricks` is on. A backend edit's rebuild bakes the changed
  nodes again (above) and the page reads them again (`FarField.refresh` drops their entries); a run-time edit of a
  baked node is built from the edited chunks while fine bricks are built at all, else it draws the cache's (as D594
  for the coarse levels). With fine levels offered the near field draws only its level-0 ring (near only). Where the
  finest level drawn past the detail ring (0, or 1 with nothing built finer) is baked in every column within the load
  ring round the focus, the voxels are read only to the detail ring's reach (`StreamLod.detailReadReach`: its ring,
  hysteresis, a chunk and 3.5 more for a level-1 node's far side and a derive's neighbours; `StreamReadReach`), checked
  again as the focus enters another chunk; elsewhere the load ring as set. Past the detail speed no baked fine node is
  read (`FarFineHost.fast`, the streamer's level-0 hold): they close into level 2 and come back nearest first after the
  stop. A tier holds baked level 0 to `FAR_FINE_HOLD_M_BY_TIER` metres (levels 2 and 1 open there whatever their
  error: the selection's `openWithin`), and the textures' fade ends no nearer than that hold; the load ring no longer
  bounds the fade where levels are baked. WebGL 2 draws baked fine bricks too (its direct march shades a fine hit in
  the palette's colour of its word); on a world baked to 2 m it keeps the mesh rings.
- *The bake in the editor.* A command that changes the bake level a scene asks starts the world's bake at once (its
  far cache built first when not current); a level no longer asked stops it. The voxel world's Inspector section shows
  per level the columns baked of the world's and the state (baking, stale, paused, baked), with Pause and Resume
  (`POST …/voxels/<world>/far/bake {run}`, a background job's control, not project state).
**Liquid channel (W7, 49a.1; the far-node side channel of `voxel-engine.md` §6 row 3)**: `far.json` format 4 adds
`liquid` (the blob's version and per kept level its `Q<level>/` region files): a node's liquid surface over its
columns, two bytes a column (height in eighths of the node's cell, the liquid's place in the node's palette), so the
far field draws lakes, rivers and the sea past the detail ring as a fluid surface over the far ground. Bytes and what
a column holds: format spec §3.10, W7. Built with the cache's nodes (workspace `farColumnNodes` takes each column's
tops from the chunks the nodes read, `@thirdlight/voxel` `far-liquid-build.ts`), alone after a liquid-only change
(`voxel-far-liquid-build.ts`); a cache without it is built again. The world's **sea mask** (`sea.bin`, W3) lies in the
same folder and ships with the cache.

**The far fluid draw (49b.3; its look and the hand-over 2026-12-26)**: the far field reads a brick node's channel entry
with its node (a read past `FAR_LIQUID_LEVELS`), the far brick job decodes it into rectangles of one height, liquid and
depth band (`farLiquidRects`: runs along x merged down z; a band a doubling of metres, eight in all; each rectangle
carries its four corners' depths, the mean of the same liquid's columns touching each, a bank strip's outer corners 0)
beside its bricks, and the node's draw carries them; a node of water and air only (its bricks empty: bricks skip media)
draws its surface alone. Each rectangle is carried one column of its level further on a side, in strips of the columns
beside it, where the node's own ground (its bricks) lies under the surface at the column's middle and stands at or above
it at the column's outer edge (`farLiquidBankRects`, made in the far brick job; drawn only, the channel unchanged), so the
far ground hides the strip by depth: no square edge or gap at a far shore, no flat shelf over a drop (a fall's step, a
thin rim, the world's edge) or past the node's own columns, and no strip a hair under flat ground already over the
surface at the column's middle (from far it is drawn through it: a pond sunk under the grass a square plate).
- **Draws** (three-adapter `voxel-far-liquid.ts`, `FarLiquidView`, owned by the far view): one liquid is one buffer of
  rectangles, an instance each (its ground, its corners' depths, its height, its bed's fall, how far its height may be
  off), written again in place by a far change, however many nodes hold it. It is drawn twice: its **deep** part, what no
  eye sees through (max(absorption, scattering) × the stored depth along the view ray > −ln 0.012), opaque, after the
  ground (render order 2), so the depth pyramid culls what lies under it; and the **clear** rest, blended as near water,
  right after it (−0.5). A rectangle with no pixel of a part goes in the vertex stage (`farFluidRectHolds`). A liquid with
  a graph is one part, blended. Every program is made with the first water of its liquid and built ahead.
- **Look** (`fluid-far-shader.ts`): the fluid shader's own functions at a pixel over a flat face: the waves in the normal
  alone (above), the pattern, the colours by depth, the shore's foam, the glow, the refraction where the tier has it, the
  scene's lights, shadows and fog, and the view from below; no flow (none is stored) and no ripple field. Its **shore** is
  its depth over its bed's fall, held to 0.04 … 1 m a metre: the fall its rectangle's, or what the scene's depth says
  from pixel to pixel where that is read, at most 2.5 times the rectangle's and 0.05 more.
- **Two sides.** Where the near field draws the ground (its coarser rings, and its level-0 chunks past the hand-over) the
  face writes the camera's own depth, a hair behind its place, and reads what lies under it from the scene's depth, so the
  waterline is the drawn ground's; over the far field's ground it writes the far draws' depth (`farClipPosition`, never
  pushed behind the near field) and takes the stored bed's. A rectangle has a quad for each, a pixel is one's, and one
  clear of the near cover drops the near side's (`farClipPositionBeside`, `FarCover.drawn`, `FarCover.meets`).
- **Waves of its own** (`fluid-far-waves.ts`), by the distance in ends of the near water (60 m where it has none): from 1
  to 3.5 each wave bends by up to 0.7 of the longest, stands higher and lower in groups (± 85 %) and in patches (− 45 % at
  most); from 0.95 to 2 half of their height goes over to a **chop**, a tile of 60 crossing waves (128² texels, 9 waves a
  side, slopes of spread 1) read at the two sizes nearest 5 footprints a wave, from 3 m up (each size turned and run its
  own way with the wind), 1.35 times as steep as one of the fluid's waves, less past 2.5 of its wavelengths. So a wide view
  of the sea shows no rows of the same few waves, and a calm liquid stays calm.
- **Heights.** The channel keeps a surface to an eighth of its node's cell. A rectangle within one such step of a level
  its liquid is known to lie at is drawn at it: the sea's level, and those the near field's water was seen to lie at
  (`FarLiquidView.know`, the last 64 a liquid), at draw time only.
- **The hand-over** (`fluid-band.ts`, `voxel-fluid-handover.ts`): the near water ends E metres from the eye over the
  ground: 0.96 of the detail ring at most, and a metre short of every side a chunk's water reaches whose neighbour the
  near field does not draw at level 0 (the ring's ragged rim, whatever has not streamed in). E comes in at once and goes
  out by 25 m/s. From 0.7 E to 0.88 E the near waves sink to the level, going over into the normal; from there to E the
  near water's pixels go by the fades' dither, and the far water draws exactly those. Only water the far field holds gives
  way: each top's vertices are looked up in the rectangles over them (a vertex attribute, 0.3 m of slack, again after a far
  change, four chunks a frame); a brook narrower than the channel's columns, or water under a bridge, stays to its chunks'
  edges. A chunk whose water is all past E is not drawn. The far water is hidden in level-0 chunks up to there (the near
  cover's level mask).
Fine nodes (levels 0–1) and the mesh fallback draw no far water. The sea is drawn where far nodes are (to the world's
edge) and past them (`FarSeaView`, voxel-far-sea.ts): the far source's sea (`FarNodeSource.sea`: its spec, mask and the
region columns with files) goes to the page with the far change that finds it changed (`FarDrawWire.sea`, `farSeaWire`:
the mask's box and the gap rectangles, the sea columns of region columns no file covers); the page lays them out as far
rectangles at the sea's level, deep (no bed), with rings of rectangles round the box to `FAR_DEPTH_MAX_M` past it (the
innermost 256 m wide, each twice as wide as the one inside it, their pieces about as long as they are wide), in the same
buffer as the rest of its liquid. A far face with corners on both sides of the camera keeps all of it in front of the
camera: behind it the far depth goes on as the straight line it is near it (`farClipZOf`, far-depth.ts).

---

## 5. Requirement traceability (46d)

Where each requirement 46d answers is built, where it is tested, and what is still open. Requirement numbers are
[voxel-format-requirements.md](voxel-format-requirements.md); the owner rows are [plan 46d](../plan-phase-46d.md) §2
(quoted there). "Seen" means pictures looked at (the item's, and the acceptance pack acc46d); every default below is
"default chosen, owner to confirm" until the owner answers acc46d.

| Requirement | Built (item: code) | Tested | Status |
|---|---|---|---|
| R88 displacement (superseded "no displacement tessellation": the GPU splits and carves near faces) | §3: `@thirdlight/voxel` `relief-patches.ts`, `relief-settings.ts`, `stream-relief.ts`; three-adapter `voxel-relief-shape.ts`, `voxel-relief-pass.ts`, `voxel-relief-program.ts`, `voxel-relief-draw.ts`; derived 50 | `relief-patches.test.ts`, `voxel-relief-shape.test.ts` (no crack), `voxel-relief-draw.test.ts`, `voxel-ground-pool.test.ts` | on trial since 2026-12-27; off on every tier until the owner's verdict |
| R89 subdivision LOD separate from voxel shape LOD; displacement never touches collision/occupancy | split by the picture alone (§3); relief only recesses; collision, occupancy, nav, light and shadows from the flat surface | `voxel-streamer.test.ts`, `chunk-batch.test.ts` (patches alone leave bodies as they are), `voxel-ground-pool.test.ts` (other cameras draw the whole surface) | served |
| R111 wetness beyond darkening | 46d.4d `voxel-surface-wetness.ts` (`wetLook`: darker, smoother, flatter normals, water in the low parts by height); 46d.6a pieces wear their cell's wetness | `voxel-surface-wetness.test.ts` (levels 0–7 ordered), `voxel-piece-batches.test.ts` (wetness rider, no mesh) | served; seen (acc46d `wet0…7`); water reads dark, not mirror-like, until 46e's environment light |
| R112 no trim sheet for terrain/construction voxels; wall/floor/ceiling arrays, triplanar | 46d.4a `voxel-surface-textures.ts`, `voxel-surface-sets.ts` (floor y > 0.95, ceiling < −0.95, wall else; terrain its wall set triplanar), Play/export `closure-voxel-maps.ts`, the page's material pool `voxel-material-pool.ts` | `voxel-surface-textures.test.ts`, `voxel-surface.test.ts`, `tests/voxel-material-pool.test.ts`, integration export (`voxelMaterialMaps` block) | served; trim layout only for kit sheets |
| R27, R28 material id space and the material record | 46d.3a `voxel-materials.ts` (`voxel.id` 1–4,095 on the material record, `voxel_id_taken`) | `voxel-materials.test.ts`, `material-profile-ops.test.ts`, integration voxel-world | served |
| R64 textures inside the memory budget | 46d.4b `voxelTexelDensity` slot size; 49h.2a the material pool within the tier's `voxelMaterials` memory (slots capped by the device's layers), streamed by distance | `tests/voxel-material-pool.test.ts`, `voxel-material-residency.test.ts` | served: 24 / 96 / 96–384 MiB by tier (46d.8a) |
| Owner 2026-11-06: near-ring denser mesh for displacement, measured first | 46d.1a, 46d.1b; replaced 2026-12-27 by faces split on the GPU (§3) | as R88 | on trial |
| Owner 2026-11-04 (6): far field, no draw cut-off, mountains from several km, cheap stand-ins | 46d.7a far tree + far cache (`far-tree.ts`, workspace `voxel-far-cache.ts`, derived 31), 46d.7b meshes (`far-field.ts`, `far-mesh.ts`, `voxel-far-mesh.ts`), 46d.7c bricks (`far-bricks.ts`, `voxel-far-bricks.ts`) | `far-tree.test.ts`, `tools/voxel-bench/far-world.test.ts`, `far-bricks*.test.ts`, `far-looks.test.ts`, `voxel-far-view.test.ts`, `voxel-world.e2e.ts` (bricks on the slice page, the mesh fallback, bricks past the near field in Play both renderers and the export with the backend stopped) | served (D463, D516, D555, D556, D558, D569, D577 fixed); open D550, D551, D553, D557, D573, D574 |
| Owner 2026-11-08: build both far modes behind a switch, the owner picks | `voxelFarField` `bricks` \| `mesh` \| `off`, runtime switch; owner 2026-11-09: the brick way | as above | bricks v3 the default everywhere, meshes the fallback (46d.13c-1, after the 46d.13b bake-off); default chosen, owner to confirm |
| Owner 2026-11-04: construction tile 4 × 4 m, grid-anchored | `voxel-surface-projection.ts` (grid U/V in metres), `tileMetres` | `voxel-surface.test.ts`, `voxel-material-looks.test.ts` | served; seen (courses line up round corners, 46d.4a) |
| Owner B1: author 4096² at 1024 px/m; resident mip by tier and budget | 46d.4b residency; 46d.4c D532 (4096² in UASTC stripes, `ktx2-striped.ts`); D535 (import bound 65.3 MiB) | `tests/voxel-material-pool.test.ts`, `ktx2-striped.test.ts`, `folder-import.test.ts` | served |
| Owner 2026-11-02: tileable arrays wall/floor/ceiling, terrain triplanar 2 m | as R112 | as R112 | served |
| Owner B8: per-material height depth in metres, blend in metres | `voxel.heightDepth` (46d.3a), `heightBlend` (46d.4d), relief depth | `voxel-surface-wetness.test.ts`, `voxel-material-looks.test.ts` | served; seen (grass/rock seam) |
| Owner B5: one texture set per kit | kit check (46c); 46d.4c pieces draw the kit's GLB material (`voxel-kit-look.ts`), debug set only under `?trimDebug=1` | `voxel-kit-look.test.ts`, `voxel-world.e2e.ts` (sheet pixels on page, Play, export) | served |
| Owner R111 | as R111 | as R111 | served |
| Owner B3: dirt/moss = decals + material swaps, no overlay | decals on voxel surfaces (46c.16f), now over real sets; the 9 reserved bits unused | `voxel-decals.test.ts`, `voxel-world.e2e.ts` | served; decals over real sets seen in acc46d |
| Owner 2026-11-06: L1 door/window "legs" to the far-field work | derived 31: openings narrower than two of a level's cells close in the wall's material (`voxel-mips.ts`) | `far-tree.test.ts`, `far-world.test.ts` (1,000+ opening cells) | served; seen (46d.7a) |
| Owner A5: detail-piece ring = level-0 ring, unchanged | not changed; relief has its own distance | `world-host.test.ts` | held |
| Owner 2026-11-05: every distance per scene, runtime, quality-scaled | `levels.relief` (scaled by `RELIEF_RING_SCALES`), `setRings`; the far field has no distance (screen error `voxelFarError` per level) | `world-host.test.ts`, `voxel-world.test.ts`, project-model level tests | served |
| §1c one material record, families, variants, profiles, badges | 46d.3a/3b (`MaterialDef` parts, `material-profiles.ts`, `materialFamilyOf`, `materialBadges`, Inspector voxel section) | `voxel-materials.test.ts`, `material-profile-ops.test.ts`, `voxel-material-looks.test.ts`, `voxel-world.e2e.ts` | served; texture sets and physics in the Inspector not built (API only) |
| Iris Xe floor, measured at the cap | 46d.8a | staging scripts (`work/46d.8a`) | measured; misses with causes D550, D551, D555 |
