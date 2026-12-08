# 51.1 — fog's format entries

Plan `docs/plan-phase-51.md` (§3 the entries as you approved them on 2026-12-07, §6/§7 your answers, §9 "### 51.0"
the measurements). This page is 51.1's owner stop: the exact text of F1–F5 as they would be built. **Nothing is
built until you answer** (or let the defaults stand); then 51.1 builds exactly this text, and 51.2 starts after it.
Formats have no before/after pictures: each entry ends with one line of what you would notice in a game instead.
Where I had to choose a name, a range, a default or a byte width it is marked **(chosen)**.

**Decided 2026-12-07.** The owner delegated these questions to an independent reviewer and its verdict stands
(section "The verdict" at the end overrides the entries' text where they differ): F1 changed (`scatter` → `lit`,
absent = lit), F2's drawing rule added, F3–F5 approved, F6 (a fog body's patchiness) added at the owner's request,
and the fog brush paints through the noise mask.

## What changed
- Nothing is built: no schema, no code, no tests. This page holds the five entries' text only.
- F1 five optional fields on a gas material; F2 a gas channel in the far cache (format 4 → 5, every far cache built again once); F3 a nibble of density a gas cell in the gas part (derived 41 → 42, never stored).
- F4 a `fog` row in the quality tier table (engine settings, nothing stored); F5 a fog volume's `color` and `density` written by a script through the existing `ctx.entity(id).set` path.
- No voxel record, region file, edit command or project schema version moves; `MAX_FOG_VOLUMES` (16) is unchanged, not grown or copied.

## The entries

### F1 — a gas material's lighting and simulation fields

**Where:** `voxel.gas` of a material record (project-model `voxel-materials.ts`, `VoxelGasLook`), beside `color` and
`density`; limits in `VOXEL_MATERIAL_LIMITS`, defined there once.

| Field | Type, range, unit | Absent reads as |
|---|---|---|
| `scatter` (chosen name) | number 0–1: the share of the gas's colour drawn by the light that reaches it (the sun's colour by the sun field's shade, plus ambient: the light volume's at medium and high, flat at low); the rest is drawn flat in its colour, as today. 0 flat, 1 wholly lit (dark at night) | **0 (chosen): today's flat, unlit colour** (§3: "absent reads today's look") |
| `glow` | number 0–4 (chosen range): light the gas gives off in its own colour, as a multiple of the colour (linear, before exposure); fog thick enough to hide what is behind it shows `glow` × its colour, thinner fog less. It lights nothing else | 0: no glow |
| `noiseMetres` (chosen name, the project's `…Metres` form) | number 0.5–64 m (chosen range): the size of the detail noise that breaks up the density (its strength is the engine's, one constant) | no noise: today's smooth density |
| `interactive` | boolean: a subject's passage thins the fog (51.5's presence field) | false: nothing moves the fog |
| `regrowSeconds` (chosen name) | number 0.5–600 s (chosen range): how long a cleared spot takes to fill back; read only while `interactive` is true, kept when it is off (chosen) | 4 s (chosen) |

- **Version:** add-only within project schema 8, as G3 (`voxel.gas` itself) was; no upgrade step, no document
  rewritten. A project without the fields is unchanged byte for byte and draws as today.
- **Canonical form:** the canonicalizer rebuilds `gas` field by field in the order `color`, `density`, `scatter`,
  `glow`, `noiseMetres`, `interactive`, `regrowSeconds`; an empty block is left out. Instances merge it field by field
  (as today).
- **Refused:** an unknown field (`field_unexpected`, as today); a value out of range or of the wrong type
  (`field_value`, at `…/voxel/gas/<field>`, e.g. "a gas's scatter is 0-1"); the block on a material whose use is not
  gas (as today). An older build refuses a project holding the new fields (`field_unexpected`).
- **Commands:** `setMaterial` (as today); the editor's Material card gains the five rows on a gas material.
- **Exporter:** ships them with the material record, as it ships `color` and `density` today; nothing new is listed.
- **Spec text:** render spec §1 (the `voxel.gas` field list), `format-versions.md`'s schema-8 row, the materials manual
  page.
- **In a game:** a fog type can be lit by the sun (golden at dusk, dark at night), glow (swamp gas, smoke over lava),
  look wispy instead of smooth, and part round a walking player and close behind; a fog nobody sets looks as today.

### F2 — a gas channel on far-cache nodes

**Where:** voxel `far-gas.ts` (chosen file, the twin of `far-liquid.ts`); `FAR_CACHE_FORMAT` 4 → **5** and
`FAR_CACHE_FORMATS_READ` `[1, 2, 3, 4, 5]` (voxel `far-tree.ts`); workspace `voxel-far-cache.ts` (manifest, reader,
the files an export ships) and `voxel-far-gas-build.ts` (chosen file, the twin of `voxel-far-liquid-build.ts`).

- **Manifest:** `far.json` gains a `gas` record, `{ version, levels: [{ level, regions, nodes, bytes }] }`, naming
  region files of the far layout in `G<level>/` (chosen folder letter; `L`, `B` and `Q` are taken). Every kept level is
  listed once written, so a level without gas reads as built.
- **A node's entry** (its channel blob, zstd-packed where smaller, as the liquid's): u8 version 1
  (`FAR_GAS_CHANNEL_VERSION`); u8 palette length n (≤ 255); n voxel material ids (u16 LE); then the node's
  edge × edge columns, rows of z then x, **4 bytes a column (chosen widths)**:
  - u8 **bottom**: the run's bottom in eighths of the node's cell above the node's bottom (0–255);
  - u8 **top**: its top, the same way (a top on the node's top face reads 255, as the liquid's does);
  - u8 **mean density**: the mean of the run's cells' densities as a share of the material's full density, × 255
    rounded (255 = 15 everywhere);
  - u8 **palette index** (0: no gas in the column; the other three bytes are then 0).
  A node with no gas stores nothing. 32 × 32 columns: 4,096 bytes a node plus the palette before packing (the
  liquid's is 2,048).
- **What it holds (chosen rules):** built from **level-0 cells** (51.0 e: the 2 m level keeps 53 % of the bench
  bank's columns), with the cache's nodes, from the chunks the far build reads anyway. A 2 m column's run spans the
  highest gas run of each of its 4 × 4 cell columns: bottom the lowest of their bottoms, top the highest of their
  tops, density the amount-weighted mean, the material holding most of the amount (a tie: the lower id). It lands in
  the node holding the run's top cell; a run reaching below that node's bottom is clipped to it. A coarser level's
  column takes the 2 × 2 columns under it over both child rows the same way (heights halved: bottom rounded down,
  top up).
- **Reading an older cache:** a format-4 cache reads as format 5 with no `gas` record; a cache without it is stale
  ("no gas channel: built again with it"), so **every world's far cache is built again once** on first open with the
  new engine (your q2), as format 4 did for the liquid.
- **After a gas-only edit:** only the gas channels of the node columns over the changed chunks are built again (nodes,
  bricks and the liquid channel untouched) and the manifest moves to the world's revision (D782's gas half, built in
  51.6; the liquid-only switch in `voxel-worlds.ts` learns gas-only).
- **Refused:** a blob of another version, a length that disagrees with its edge and palette, a palette index past
  the palette (an error naming it; the cache is built again). Derived data: never edited, never committed.
- **Exporter:** ships the `G<level>/` files the manifest lists with the cache, as it ships `Q<level>/` today.
- **Spec text:** format spec, a §3.11 "Fog: F1–F5" (as W1–W7 have §3.10) and its versions table row;
  `format-versions.md`'s far-cache row.
- **In a game:** a fog bank stays visible from 300 m and kilometres away instead of vanishing at the detail ring;
  every world's first open after the update rebuilds its far cache once (minutes on a large world).

### F3 — the gas part's density data

**Where:** voxel `derived-gas.ts` (`GasPart`); `DERIVED_FORMAT_VERSION` 41 → **42** (voxel `derived-data.ts`).

- **The data:** `GasPart` gains `densities: Uint8Array`: **a nibble a gas cell (chosen: 51.0 g's smallest form)**,
  the cells in the runs' order (run 0's cells bottom up, then run 1's, …), two cells a byte, the first in the low
  nibble, an odd count's last high nibble 0. A cell's density is 1–15, so the nibble holds it exactly. `joinGas`
  packs a chunk's in the joined runs' order. The runs' sum stays as it is.
- **What it serves:** 51.3's density window fills its texels from these (a 0.5 m cell as is at medium and high, the
  mean of 2 × 2 × 2 at low's 1 m), with each run's material beside it.
- **Size:** on the bench fog's real chunks +2,186 bytes on 7,024 (+31 %); a byte a cell would be +62 %, a dense grid
  3.3–5.7× (51.0 g).
- **Version:** a derived-version step: never stored, saved, shipped or cached in the far cache; every derive
  computes it. The other parts' layouts stay v41's.
- **Refused:** a part whose `densities` length is not its runs' cells halved, rounded up (an error in the join and
  the unpack; a unit test).
- **Exporter:** nothing (derived at run time). **Spec text:** `format-versions.md`'s derived row, the design page's
  §3 *Gas*.
- **In a game:** nothing by itself; it is what lets the march draw a bank that thins toward its edges (D841).

### F4 — a fog row in the quality tier table

**Where:** project-model `quality-levels.ts`: `LightingTierSettings` gains `fog: FogTierSettings` (chosen type
name), defined once in a `FOG_BY_TIER` table beside `FLUID_BY_TIER`; `levelLighting` passes it through.

| Field (chosen names) | Meaning | low | medium | high |
|---|---|---|---|---|
| `marchScale` | the march's resolution, a fraction of the render size a side | 0.5 | 0.5 | 1 |
| `marchSteps` | steps a pixel takes through the fog | 32 | 48 | 64 |
| `sunSamples` | density samples toward the sun a step (the shafts); 0 none | 0 | 2 | 4 |
| `windowCellM` | the density window's cell (m) | 1 | 0.5 | 0.5 |
| `windowCells` | the window's cells [x, y, z] | 64 × 32 × 64 | 128 × 64 × 128 | 256 × 64 × 256 |
| `interactive` | the interactive ground fog runs | off (until 51.5 measures it) | on | on |

- **From 51.0's numbers:** half resolution a side at low read 0.31 ms at 32 steps and 0.46 ms at 64 over the whole
  view (a bank over a quarter of the view below resolution); the windows are 128 KiB, 1 MiB and 4 MiB at a byte a
  texel. Low follows your q3: lit fog at reduced resolution, no shafts, no froxels, interactive only if its measured
  cost fits (51.5 turns it on there, reported, if it does). Medium's 48 steps, high's full resolution and every
  `sunSamples` cost are unmeasured; medium and high are unverified on target hardware.
- **Version:** add-only: engine settings in code, as `fluid`; nothing stored, so no level field and no schema change.
  A level takes its tier's row.
- **Beside it, not part of F4** (allowed as defaults chosen): a `MEMORY_BUDGET_BY_TIER` entry for the window made from
  the row (as the ripple field's is), and a GPU pass category `fog` (render).
- **Refused:** nothing (no stored value); a unit test holds each row (window bytes within its memory entry).
- **Exporter:** nothing (code in the runtime bundle).
- **In a game:** fog is drawn at half resolution with fewer steps at low (softer, a little grainy up close, smoothed
  by the upscaler), with light shafts only at medium and high; a player's wake through ground fog shows at medium and
  high, and at low only if it fits the frame.

### F5 — a fog volume's colour and density written by a script (G15)

**Where:** the existing component-write path, no new call: **`ctx.entity(id).set('fogVolume', { color?, density? })`**
(the graph's "Set component" node). project-model `descriptors.ts`' `SCRIPT_WRITABLE` gains
`fogVolume: ['color', 'density']`; runtime `entity-access.ts` keeps the written values as it keeps a light's.

- **Fields:** `color` "#rrggbb" and `density` 0–1, the component's own ranges (`materials.ts` `fogVolume`); `size`,
  `falloff` and `heightFalloff` stay fixed while the game runs.
- **When it shows:** applied at the end of the step in script order (as every write); the draw reads the written
  value that frame (fog volumes are read every frame). `.get('fogVolume')` answers the written value. A new run puts
  the authored values back.
- **Saved:** as any written component field: the save document's components section `fields` gains, per object,
  `fogVolume: { color?, density? }` (only the written fields), add-only within game save format 2 as `voxelPortal`
  was; a restore checks it against the descriptors. No project format change.
- **Refused:** `field_not_writable` (`size`, `falloff`, `heightFalloff`), `field_value` (out of range),
  `component_missing` (no fog volume on the object), `field_unknown`; a save writing the fog volume of an object
  without one is refused on restore.
- **Not changed:** `MAX_FOG_VOLUMES` (16), the component's stored shape, environment presets (they still blend `fog`
  and `heightFog` only).
- **Exporter:** nothing new (the component already ships; the writable list is runtime code); the generated script
  reference lists the two fields.
- **In a game:** a script can thicken a room's smoke, turn a valley's mist red at sunset or clear it when a quest ends,
  and a saved game brings it back as it was.

## What is wrong
- **F1's absent `scatter` is today's flat colour** (§3's "absent reads today's look" taken literally): fog already in a project stays unlit after 51.2 until its material sets `scatter`; the bench's fog material sets it for L23/L24. The other reading (absent = lit) would change every project's fog without a word.
- **A fog volume has no `scatter`** (F5 adds only colour and density): 51.2 lights every volume by the engine's fixed lit term (your q4), so existing volumes change look (darker at night) with no field to keep them flat.
- **F4's `sunSamples` is not in §3's words** ("the march's resolution and steps, the window's size, interactive fog on or off"); I read sun samples as part of the march's steps because §4's 51.4 takes the shafts from the tier. If you read it as widening, the shafts would be a fixed engine count at medium and high instead.
- **F2 keeps one run a column:** a bank under another in the same column (cellar fog under street fog) is not in the far channel, and a run reaching below its node is clipped there; D922 (far liquid lost under the level-1 ring) is inherited by a channel built the same way. A node with gas costs 4 KiB before packing, twice a liquid channel; no world's total is measured. The one rebuild of every world's far cache takes minutes on a large world.
- **F3 carries a material only a run:** the window knows which gas a texel holds only if 51.3 keeps a material byte beside each density (doubling its bytes to 256 KiB, 2 MiB, 8 MiB): a run-time choice of 51.3, no format change. F5 adds a key to the game save's `fields` record (add-only, as `voxelPortal` did): §3's "no stored format change" holds for the project, not strictly for saves.

## Numbers
- From 51.0 (nothing measured for this page): march at half resolution 0.31 / 0.46 ms (32 / 64 steps, whole view, low); density window 128 KiB / 1 MiB / 4 MiB; gas part +31 % with a nibble a cell (+2,186 bytes on 7,024); the 2 m level keeps 53 % of a deep bank's columns.

## Questions
1. **F1 as written**: `scatter`, `glow`, `noiseMetres`, `interactive`, `regrowSeconds` with the ranges above, absent `scatter` = today's flat colour. In a game: a fog type can be sun-lit, glow, look wispy and part round a player; untouched fog looks as today. Default: approve as written.
2. **F2's layout and the one-time rebuild**: 4 bytes a 2 m column (bottom, top, mean density, gas), built from level-0 cells, format 5, every world's far cache built again once. In a game: fog banks stay visible far away; the first open after the update rebuilds each world's far cache. Default: approve as written.
3. **F4's per-tier values**: low half resolution, 32 steps, no shafts, 1 m window over 64 × 32 × 64 m, interactive off until measured; medium half, 48 steps, 2 sun samples, 0.5 m over 64 × 32 × 64 m; high full, 64 steps, 4 sun samples, 0.5 m over 128 × 32 × 128 m. In a game: softer, grainier fog and no shafts at low. Default: approve as written.
4. **F5's call**: no new API: `ctx.entity(id).set('fogVolume', { color, density })` (the "Set component" node), saved with the game's other written fields. In a game: a script changes a fog box's colour and thickness and a save keeps it. Default: approve as written.
5. **F3's per-cell density form**: a nibble a gas cell in the runs' order (+31 % of the gas part, derived 42, never stored). In a game: nothing by itself; it is what lets fog thin toward its edges. Default: approve as written.

## The verdict (the owner's delegate, 2026-12-07; overrides the text above where they differ)

- **F1: CHANGED.** `scatter` is renamed **`lit`**: number 0–1, the share of the gas's colour drawn by the light that
  reaches it (the sun's colour by the sun field's shade, plus ambient: the light volume's at medium and high, flat at
  low); the rest is drawn flat in its colour. 0 flat (the look before phase 51), 1 wholly lit (dark at night).
  **Absent reads as 1: lit** (`VOXEL_MATERIAL_LIMITS.gasLitDefault`); an absent `lit` stays absent in the document.
  Canonical order `color`, `density`, `lit`, `glow`, `noiseMetres`, `interactive`, `regrowSeconds`. A project without
  the fields is unchanged byte for byte; its fog draws lit (it was flat before 51); `lit: 0` keeps the flat look.
  Refusal text "a gas's lit is 0-1". The rest of F1 as written. Editor rows: "Lit", "Glow", "Wisp size"
  (`noiseMetres`), "Interactive", "Regrow time".
- **F2: APPROVED**, with one added rule under "What it holds": **Where it is drawn:** from the density window's edge
  outward (hidden inside the window), never from the detail ring's edge, so no distance is left without fog whatever
  the world's `level0` or the tier's window.
- **F3: APPROVED.** 51.3's window keeps a material slot byte beside each density, read nearest (256 KiB / 2 MiB /
  8 MiB): a run-time default, not a format.
- **F4: APPROVED** (values are code constants; 51.4 may move them on measurement and reports it), with F2's rule.
- **F5: APPROVED.** Fog volumes are lit with no opt-out (no field added).
- **F6 (new, at the owner's request: patches of different fog):** a fog body's patchiness.
  **Where:** the `fogBody` component (project-model `fog-body.ts`, `FOG_BODY_FIELDS`), after `fade`; the fill in
  voxel `fog/body.ts`; the noise is `@thirdlight/shared` `valueNoise01` (no new noise).

  | Field | Type, range, unit | Absent reads as |
  |---|---|---|
  | `patchiness` | number 0–1: how far the density falls in the thin places. A cell's density is round(density × fade term × (1 − `patchiness` × (1 − n))), n the 0–1 noise at the cell's middle; a cell that rounds to none is air | 0: today's even fill |
  | `patchMetres` | number 1–256 m: the size of a patch (the noise's cell); read only while `patchiness` is above 0, kept when it is 0 | 8 m |

  Pattern anchored to the world's grid, no stored seed (two bodies side by side agree; a cell's value follows from the
  bodies and that cell alone, so the chunk-at-a-time rewrite is unchanged). Add-only within project schema 8, no
  upgrade step; both fields left out of the canonical form when absent. Refused: out of range or wrong type
  (`field_value` at `…/fogBody/patchiness`, `…/patchMetres`). `setComponent` as today; the Inspector's fog body card
  gains "Patchiness" and "Patch size"; changing either rewrites the body's gas in the same undo step, as `density` and
  `fade` do. Exporter: nothing (the record is authoring data; the gas voxels ship). Built in 51.1 (schema and fill,
  unit tests); its look judged in 51.4's pictures.
- **The fog brush through the noise mask (no format entry):** the `fog` stroke takes the brush kit's noise mask as
  `paint` does (`voxel-brush-tool.ts`, `voxel-brush.ts` `maskedColumns`: one-cell columns in one command); the `gas`
  command is unchanged. Built in 51.1.
- **F6's rule CORRECTED (the reviewer, 2026-12-08, after 51.4's pictures showed a patchy body looking as an even
  one; overrides F6's formula above; fields, ranges and defaults unchanged).** `patchiness` is the share of the body's
  ground area left clear of fog (absent or 0: today's even fill, byte for byte, the rule skipped whole). For p > 0, per
  cell column: (1) n = `valueNoise01(x / patchMetres, z / patchMetres, 0)` at the column's middle in metres on the
  world grid (2D: a hole runs the bank's whole height); (2) t = clamp((n − 0.02) / 0.96, 0, 1), u = t²(3 − 2t);
  (3) b = min(p, 0.25), w = clamp((u − p) / b, 0, 1); (4) w = 0: the column holds no gas; else its top is
  T = minY + (maxY − minY) × (0.4 + 0.6 w), a cell whose middle is at or above T is air; (5) a cell's density is
  round(density × f × w), f the fade term with its distance to the top measured to T. A cell that rounds to none is
  air. The manual and the Inspector hint say a body shows patches only when it is several patches wide, and patches
  under 2 m blur at low's 1 m texels. At p 0.3 a whole bank with a lumpy top and gaps; 0.6 separate banks with clear
  lanes; 0.9 scattered low tufts.
