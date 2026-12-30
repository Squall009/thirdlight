# Voxel world formats — spec v1

Status: **v1 — APPROVED by the owner on 2026-11-02**, as revised after the owner's review (45.10a: value v2, masks, overlay, climate; 45.10b: mesh format v2, shader data, blending in the shader; 45.10c: derive sections and atomic swaps, R107–R110; R111–R112). Later changes are add-only versions through the upgrade registries.

Phase 45 drafted this spec ([plan](../plan-phase-45.md) §3). It describes the code on branch `phase-45`
(`packages/voxel/src`, `@thirdlight/voxel`) as it stands, byte for byte where something is a byte format. The
numbers come from the plan's results subsections (45.1 to 45.9). Anything the plan calls unverified is unverified
here too. Where this file and the code disagree, the code is what runs, and the disagreement is listed in §7.
The requirement list lives in [voxel-format-requirements.md](voxel-format-requirements.md); R-, O- and Q-ids
refer to it.

---

## 1. Summary for the owner

### What is stored

The world is a grid of 0.5 m voxels. Each voxel is **one 32-bit value** (owner 2026-11-02, §2.2):

- a **material** (12 bits, 4,096 a world; 0 means air);
- a **role** (4 bits): air, terrain, liquid, wall, floor, roof, foundation, stair, pillar, opening, gas (G1, 2026-11-26) or prop (P1, 2026-11-29);
- a **shape**: 16 fill levels (4 bits), inside the value for every voxel;
- a **wetness** (3 bits), which only changes shading;
- 9 **reserved** bits (0; the shoreline liquid level, O15, is the first candidate).

There is no orientation. Beams, banisters, posts and the other architectural details are **not stored**. They are
worked out from how the voxels sit next to each other, every time the world is rebuilt (§3.7). Water is ordinary
voxels with the liquid role. Temperature and humidity are a coarse climate field per region, not in the voxel (§2.4).

- **Chunks.** Voxels are grouped into cubes of 32 × 32 × 32 (16 m), called chunks.
- **One value per voxel, one palette per chunk.** A chunk keeps a palette of the values it uses; a partly full
  cell is an entry of its own.
- **Simple chunks cost almost nothing.** A chunk that is all air is not stored at all. A chunk that is one value
  everywhere (deep rock, a solid wall) costs 12 bytes on disk.
- **Region files.** On disk, chunks are grouped into region files of 256 m stacked cubes (owner). A world grows
  tile by tile.
- **Authored base, runtime overlay.** Shipped files hold the full value; a running game keeps its changes in an
  overlay of the same values (§2.3). **Saves hold only player changes**, of the fields the game marks saved (default:
  all but wetness), each chunk compared against the shipped world. A building's hand edits are kept apart from the
  voxels it generates, as overrides.
- **Which outputs a change touches.** Shape and role drive meshes, collision, navigation and light; material and
  wetness only the shader data (§2.2), so rain or a repaint re-derives nothing but that: meshes carry no material,
  and the surface shader blends the materials it reads from the shader data (§3.7, 45.10b).
- **Never stored.** Meshes, collision, the walk-graph input, light occupancy, shader data, the low-detail far-field
  levels (mips) and prop light coverage are always rebuilt and never stored.

### How big

All test worlds are synthetic, engine-owned and swept whole (value v2, 45.10a; the v1 draft's numbers in brackets).
The "on disk" column is the zstd chunk bodies.

| Test world | On disk | In memory, if all loaded | Notes |
|---|---|---|---|
| plain ground, 256 m | 2.3 MB/km² (4.5) | 1.6 MB (2.1) | ground 64 m deep |
| hilly, 2 × 2 km | 6.0 MB/km² (6.9) | 172 MB = 43 MB/km² (163) | 77 % of chunks uniform |
| town, 256 m (+11 rotated houses) | 2.2 MB/km² (2.3) | 2.0 MB (2.0) | walls, floors, roofs, banisters, beams |
| caves, 256 m | 50 MB/km² (58) | 13.5 MB (15.4) | 3D overhangs, tunnels and caverns |
| vertical, 256 m × 2 km tall | 157 MB/km² (192) | 45.5 MB (55.1) | a mountain, deep caverns and a 300 m tower |

- **Memory.** 0.04–0.24 bytes a voxel. The plan's target was about 4 bytes.
- **Folding the shape into the value** grows the palettes (plain 3.0 → 7.5 entries a mixed chunk, hilly 4.1 →
  13.6, caves 3.9 → 20.4) and drops the density bytes: zstd bytes fall 2–48 %; memory falls 2–24 % except on hilly
  ground (+6 %: wider brick ids where the slope meets air). Wetness and 3-bit shapes: plan **45.10a value v2**.
- **A whole 10 × 10 km world** of plain to hilly ground projected (v1) to **430–580 MB** in 1,600 tiles; v2 bodies
  are 13 % smaller on hilly ground. Mountains, caves and dense towns raise that. No 10 km world was built.
- **Git.** A scripted hour of heavy editing (1,200 strokes) grows the packed history by 0.13–0.22 MB (v1), because
  git stores each new file version as a small delta. **No Git LFS is needed.**

### How fast

The measurements ran on this host (i5-12600H, Iris Xe), in Node or headless Chrome. Most were taken on the v1 draft; the value v2 re-run of
the storage harness (plan **45.10a value v2**) decodes a chunk 11–21 % faster in Node (74–330 µs), encodes 3–6 %
faster, and keeps random `voxelAt` at 33–121 ns and stroke costs within ±12 %. The low-tier budget is the
budget the streaming core uses for the Iris Xe floor.

**Reading a voxel**
- `voxelAt` at a random spot: 35–111 ns.
- Reading along a column: 13–22 ns a voxel.

**Editing**
- One voxel: 2.7–5.6 µs as a command.
- A 4 m brush dab: 68–102 µs.
- A 16 m box fill: about 5–5.7 ms.
- Undo memory: 22 bytes for one voxel, 1.5 KB for a 4 m dab, 45–60 KB for a 16 m fill. Undo history is limited
  by a 64 MiB memory budget, not by a step count, and spills to disk beyond it.
- Saves stay small: **303–497 KB** after 1,000 heavy strokes, the cells each entry changed included. Writing one
  takes 8–11 ms, reading one 14–19 ms.

**Decoding a stored chunk in a browser worker**
- zstd: 4–53 µs (fzstd).
- Palette decode: 46–190 µs.
- In the streaming page the whole job took 75 µs of zstd plus 290–315 µs of decode (median).

**Streaming** (Chrome, Iris Xe, 720p at the 60 Hz cap, both renderers, the hilly world over HTTP range requests on
localhost)
- Frame time p95 16.67 ms.
- At most one missed frame in 3,600: the first draw.
- No chunk was missing within 96 m at 40 and 80 m/s.
- The loaded ring used 9–10 MB of the 256 MiB low-tier budget.
- **D432 (fixed in 46a):** with 40 ms of added network latency the near ring emptied. Fewer, wider reads (whole
  columns and their row neighbours, a 16 KB gap, 8 reads) and prefetching 1 s along the motion keep it full at
  80 m/s on both renderers, at 1.4× the localhost bytes.

**Rebuilding derived data**
- 0.5–3.4 ms a chunk (median, Node, reference mesher).
- The shared assembly step is about 0.2 ms of that.
- **Per section (45.10c, owner 2026-11-02):** the derive unit is a 16³ section of a 32³ chunk (§3.6); one edit's
  sections swap in together, meshes and colliders in the same frame. In the slice page (Iris Xe, 720p at the cap):
  a local 1–4 m blast on terrain shows the next frame, 8 m the frame after; the reference mesher takes 0.1–0.2 ms a
  section (p50; p95 0.6–0.8). Big blasts in the town take 3–5 frames, the page's per-section objects and bodies
  (D440).

### What was rejected, and why

| Option | Why it lost (measured) |
|---|---|
| Plain bit-packed palette in memory | 1.7–3.1× the memory of 4³ bricks |
| Bricks as the on-disk body | zstd output 3–36 % larger than the packed body |
| Vertical run-length per column | Memory: +4–62 % on plain, hilly and caves (−13–19 % in town and vertical). Strokes: 1.4–3.7× slower. On disk: 2–47 % larger after zstd and 2–28 % larger after lz4 |
| One palette per field | 1.2–1.6× the memory, 1.1–1.7× the zstd bytes |
| 16³ chunks | 7.5× the chunk count and 1.2–3.2× the bytes on disk. Its one win: 3–5× fewer cells re-meshed per edit |
| lz4 | 1.2–1.8× the bytes, to save 3–31 µs a chunk |
| Per-chunk deflate in the browser | 160–190 µs a chunk just to start the stream |
| zstd dictionary | Saves at most 2.4 %, and the browser decoder cannot use one |
| One zstd stream per region file | Saves only 1.8–2.3 % on hilly ground, and loses reading single chunks |
| 512 m tiles | A save rewrites 4× as much (1.45 MB instead of 363 KB for one voxel); loose git growth is 3× |
| Git LFS | Stores every version whole, with no deltas: 7–22 MB an hour, kept forever |

### Plan decisions that did not pan out (replacements accepted by the owner, 2026-11-02)

Under the plan's rule, these were **not dropped**: each kept its goal through a replacement, and the owner
accepted all four on 2026-11-02 (D432 stays open for 46a's tuning).

1. **R18, vertical run-length per column → bit-packing plus a general compressor (zstd).**
   - *Goal kept:* plain ground costs about what a height map costs. It is 4.3 MB/km² either way.
   - *Why the change:* runs cost as much memory or more and make strokes slower (table above).
   - *Cost of the replacement:* none measured. Runs stay possible only where no compressor runs, and they lose
     there too.
   - **Accepted (owner 2026-11-02).**
2. **R50, full-height region columns → stacked 256 m cubes.**
   - *Goal kept:* no height limit, and small commits.
   - *Why the change:* on the 2 km tall world a column file is 12.3 MB, and a one-voxel save rewrites all of it.
     With stacked cubes it rewrites 1.47 MB, and files stay under 2.7 MB.
   - *Cost of the replacement:* twice the files where ground crosses a stack boundary (hilly world: 64 → 128
     files), and +0.1 % bytes.
   - Both layouts are in the format; the code uses stacked.
   - **Accepted (owner 2026-11-02).**
3. **R79, one shared occupancy bitmask for every system → one assembly evaluation, then a separate output per
   consumer.**
   - *Goal kept:* cheap, exact grid queries per chunk.
   - *Why the change:* a beam or a rail must block movement but not light or sight, and must not be stood on. One
     bitmask cannot say that.
   - *The replacement:* separate outputs for rendering, light, navigation and collision.
   - *Cost:* 0.5–4.3 KB of light, 0.8–3.7 KB of navigation and 0.6–2.6 KB of occupancy a chunk, instead of one 4 KB
     mask, plus about 0.5 ms a chunk.
   - **Accepted (owner 2026-11-02).**
4. **R66, streaming exports by HTTP range with the default read settings → batched, wider reads with prefetching
   along the motion** (D432).
   - *Goal kept:* exports stream on demand.
   - *Why the change:* 4 reads in flight with a 4 KB gap empty the near ring at 40 ms latency. A 64 KB gap fills it,
     but fetches 9× the bytes.
   - *The replacement:* not a format change; the region table already allows any range. Built in 46a (D432 fixed:
     0 near-ring holes at +40 ms, 1.4× the bytes).
   - **Accepted (owner 2026-11-02).**

**Not failures, for completeness.** §7a revised these by direction, not because a measurement failed:
- R12 and R13 (per-cell roles, rules only in the tools) became inferred architecture;
- R11's "role" became a stored coarse category, and in v2 (owner 2026-11-02) a stored role again (§2.2);
- R83 (an edit rebuilds only its own chunk) became a dependency radius;
- R86, R87 and R88 are kit and mesh topics for 46b/46c.

The brick ray-marched far field was moved to 46c by the owner (2026-10-28; 46d since the renumbering of 2026-11-02); it was not tried in 45.

### What the owner decided (2026-11-02), and what is still open

**Decided:** the four replacements above; the value v2 (§2.2) with the role set, no orientation and 12-bit
materials; one value everywhere with an authored base and a runtime overlay, the feeds mask and the game's
saved-fields mask (§2.3); material blending in the shader (45.10b), fed by the derived shader data (§3.7); climate as
a coarse per-region field (§2.4); the game decides how a re-exported base affects saves (H1/H2 as built); the world
layout and scale, the editing rules (including `world_changed` refuse-after-reload) and the remaining §5 defaults.

**Decided 2026-11-02 for the phases after 45 (R107–R110):** remesh within a frame (derive sections, atomic swap,
reads at once; built in 45.10c), a terrain mesher sub-phase before kits (46b), dynamic LOD over voxel mips (46b),
lighting chosen performance first (46e).

**Open, and not part of v1 yet:**
- dependencies across grids (M7): closed in 47a without a format change (§3.6 "Across grids, as built": keys by
  grid and chunk, no cross-grid apron; grids meet through the stamp, the links, the far resample and the ray walk);
- shoreline cells that are both ground and water (O15): the first candidate for the reserved bits;
- a sparse GPU form of the shader data (§3.7: 3–6× smaller than the dense grids, one more read per corner),
  measured but not built.

---

## 2. Coordinates, bounds and the voxel record

### 2.1 Coordinates (`coords.ts`)

- **Voxel size.** `VOXEL_SIZE_M = 0.5` m, the same in the world grid and in every structure grid. It is defined
  once.
- **Integer cells.** Every address is an integer cell, never metres.
  - x and z: −32,768 … 32,767 (±16.4 km).
  - y: −8,192 … 8,191 (±4.1 km).
  - A 10 km world fits centred or cornered. A 2 km tall world fits anywhere around y = 0 with as much headroom
    again.
- **No world base or height in the format.** A world's extent is simply the chunks it has; empty sky and depth
  cost nothing.
- **Chunks.** The chunk edge is 32 cells (16 m). The code also takes 16, used only for measurement.
  - A cell's chunk is `cell >> 5`; its place inside the chunk is `cell & 31`, which rounds towards −∞.
  - **Local index:** `(lx · E + lz) · E + ly`. y is fastest, so a vertical column is contiguous in memory.
- **Chunk key.** `((cx − minX) · spanXZ + (cz − minZ)) · spanY + (cy − minY)`, an exact integer below 2^35. Keys
  sort by x, then z, then y.
- **Regions.** A region is 512 cells (256 m) a side. The code also takes 1,024 for comparison.
  - Column layout: index (rx, rz).
  - Stacked layout: index (rx, ry, rz), with 16 chunks (256 m) a stack, aligned at y = 0.
- **Structure grids.** Each structure has its own grid with a numeric grid id (≥ 1; the world grid is 0). It uses
  the same cell bounds and the same chunk and region math in its own local frame. The transform (position and yaw)
  is not stored in voxel files; it belongs to the structure record (47a). Its cell (0, 0, 0) is the minimum corner
  of its footprint's box at the ground floor's top (the anchor rule, F2), and the world manifest lists its region
  files (§3.2, format 3).
- **Floating origin (§3.6).** Authoritative positions stay integer cells and 64-bit metres. Only 32-bit consumers
  (the GPU, physics) work relative to a moving origin.

### 2.2 The voxel value, v2 (owner 2026-11-02; `record.ts`)

Every voxel is **one 32-bit value**. Palettes, aprons, cell deltas, region uniform entries, saves, overrides and the
runtime overlay all hold whole values, so reading or writing a voxel is one 32-bit load or store.

| Bits | Field | Values | Notes |
|---|---|---|---|
| 0–11 | material | 0 = air, 1–4,095 (`MATERIAL_ID_MAX`) | 4,096 ids a world: a format width, not a count cap on anything else (O12, owner). The id refers to the material record (46d) |
| 12–15 | role | see the role table; 13 assigned (10 until G1, 2026-11-26; 11 until P1, 2026-11-29; 12 until W1, 2026-12-12), 16 at most | Unassigned values are refused by every writer and reader (`VOXEL_ROLE_COUNT`) |
| 16–19 | shape | 0 empty … 15 full (`SHAPE_FULL`) | 16 levels, stored for every voxel inside the value: the fill for terrain, the fill level for liquid, the **integrity** for construction roles (wall, floor, roof, foundation, stair, pillar: 15 intact, lower a damage stage, air broken; owner 2026-11-04, no new bits; §3.7 *Kits*), the **density** for gas (0 none, 15 its material's full density; G1), the **coverage** for prop (1–14 the share of the cell an object covers, 15 whole; P1). Derived consumers read it on a 0–255 scale (`shapeDensity` = shape × 17) |
| 20–22 | wetness | 0 dry … 7 (`WETNESS_MAX`); 0 for a gas (G1) and a prop (P1) | Feeds the shader data only. Authored in base files, set at runtime in the overlay. The shader darkens albedo, lowers roughness and fills in normals as it rises (R111; the 45.10b slice shader only darkens) |
| 23–31 | reserved | must be 0 | 9 bits. A value with any set is refused everywhere raw values are read. O15 (shoreline / liquid level in a ground cell) is the first candidate |

**Roles** (`VOXEL_ROLE`; what a stored voxel is for):

| Value | Role | Placeholder rules (§3.7) |
|---|---|---|
| 0 | air | open, empty |
| 1 | terrain | ground |
| 2 | liquid | open, liquid |
| 3 | wall | built |
| 4 | floor | built |
| 5 | roof | wall class |
| 6 | foundation | built |
| 7 | stair | built |
| 8 | pillar | built |
| 9 | opening | open, empty (the door or window is a kit piece) |
| 10 | gas | open, empty (G1; its own part draws it) |
| 11 | prop | a class of its own, `prop` (P1): no surface near; a collision box and a walk block where whole |

Beams, banisters, posts, soffits and mouldings are **not roles**: the assembly rules infer them from the
arrangement, every time (§3.7). The role set is what the stored value says about intent (Q-a, owner); what each role
means to a case is 46c's catalogue.

**Orientation is not stored** (O8 closed). A structure's grid carries its rotation (§1e, 47a); a stamp is rotated
before it is voxelized (its command carries yaw and scale, §3.3); everything finer comes from the arrangement.

- **Air is one value.** Material 0 means air, and the whole value is then 0. Writers clear the other fields (the
  store's `setVoxel`, the cell delta, the commands, `valueOf`), and every reader refuses a material-0 value with any
  other bit set.
- **Every field is checked** before it is packed (`checkVoxel`, the codec's `checkField`) and every raw value after
  it is read (`checkRecordValue`): a role past the assigned set, a reserved bit, air that is not 0, or a gas or a
  prop with wetness (G1, P1) is refused. A refused region table refuses the file, so its chunks are reported damaged.
- **Role `gas`, value 10 (G1, approved by the owner 2026-11-26 with plan 47b §4; built 47b.2; add-only).** One more
  value of the 4 role bits (16 values, 10 used before it): no bit is added to the value, record value form 2 and
  every stored format's version stand, and a world written before it is read as before (it holds no value 10).
  `VOXEL_ROLE_COUNT` is 11; values 11–15 are refused as before. A gas cell is **non-solid**: open space to every
  consumer but the gas's own derived part (below, G6), by its row of the role traits table (`role-traits.ts`:
  medium `gas`, not a body, stops no light, blocks no walker, collides with nothing). Its **shape is its density**
  in 16 levels: 0 none (such a cell is written as air), 15 its material's full density (the material's `gas.density`,
  [render spec](voxel-render-spec.md) §1, G3). Its **wetness and reserved bits are 0**: a gas with wetness is refused
  wherever a value is checked (`checkVoxel`, `checkRecordValue`, the edit command's voxel), a writer that keeps a
  cell's role and sets its wetness leaves a gas dry (`heldWetness`: the runtime's paint), and a save's field mask
  never gives a kept gas a base cell's wetness (`savedValue`). **A cell is solid, liquid or gas, never two**: one
  value a cell, one role a value; fog over a lake is gas cells above liquid cells, and the level fill passes through
  gas as through air and takes its cells (`fillPasses`). An older build refuses a world that holds a gas cell
  (unassigned role 10), which is what a reader that cannot draw it should do.
- **Role `prop`, value 11 (P1, approved by the owner 2026-11-29 with plan 47p §4; built 47p.1–47p.2; add-only).**
  One more value of the 4 role bits (five were free): no bit is added, record value form 2 and every stored format's
  version stand, and a world written before it holds no value 11 and reads and derives as before (the 694 derived
  digests of the test worlds 47p.1 took are equal but for the derived version's number); an older build refuses a
  world that holds one (unassigned role 11). `VOXEL_ROLE_COUNT` is 12; values 12–15 are refused. A prop cell is a
  stamped object's cell (a rock, a tree). Its **shape is its coverage** in 16 levels: 15 a whole cell (it collides,
  blocks walkers and stops light), 1–14 a partly covered cell (light passes it by 1 − coverage, as the walk's `trans`
  already passes a partly covered cell; it collides with nothing and blocks no walker); a cell of coverage 0 is
  written as air. Its **material** is a voxel material id: what the cell shows far off, as terrain's does. Its
  **wetness and reserved bits are 0**, refused as a gas's are (`isDryRole`: a gas or a cover row, read by
  `heldWetness`, `checkVoxel`, `checkRecordValue` and the edit command's voxel). Its row of the role traits table
  (`role-rows.ts`): not drawn near (`nearBody` false: the object's own model is drawn there), drawn far (`farBody`),
  stops light, blocks walkers and collides where `whole`, closes no region (open regions, rooms, sky columns and sun
  heights read it as open, as they read props today), shape `cover`, held in coarser cells by the mip kind `far` at
  rank 10, after terrain (§3.7 *Voxel mips*). What the derive makes of it: §3.7 *Derived data 35 → 36*. Where its
  cells live: the prop overlay (§3.2 *World manifest*). A stroke's voxel may still name it (the format refuses no
  role a command names); nothing but the backend's overlay writer is meant to write it.
- **Role `barrier`, value 12 (W1, fix batch 3; owner 2026-12-12; add-only).** One more value of the role bits: no bit
  is added, record value form 2 and every stored version stand; a world written before it holds no value 12, and an
  older build refuses one that does. `VOXEL_ROLE_COUNT` is 13; values 13–15 are refused. Its row is a cover row
  drawn nowhere: not near, not far, kept in no coarser level (`mip` never), stopping no light, open to the regions;
  it blocks walkers and collides at any shape (`blocksWalkers`, `collides` true: a coverage of 1 blocks as 15 does).
  Its material is any id (never drawn), its wetness 0 (`isDryRole`, as a prop's). A cell holds one value, so the
  level fill, the sea and fog do not enter it. Written in bulk by a fill's `mask` (edit command v9). The derived
  version is not raised: no world before it holds the value, so no derived result changes.
- **Record value form 2** (`RECORD_VALUE_FORM`, `checkValueForm`). Every format that stores raw values outside the
  chunk codec names the form it holds: the region file (header byte 10), the undo record (byte 7), the save (byte 8)
  and the structure overrides (byte 6). Form 2 is the u32 above. Form 1 (the draft 23/4/5 value with the shape beside
  it) was never approved and is refused. A later per-voxel field takes reserved bits inside form 2's u32 and is read
  through the format versions that write it; a new form is needed only if the value outgrows 32 bits. Forms that only
  cross threads inside one build (the chunk wire, aprons, job messages) are never persisted and carry no form.
- **What it costs.** Before → after on all five test worlds: plan **45.10a value v2** (memory, bytes per voxel,
  palette sizes, zstd size, encode/decode and edit costs; 3 vs 4 shape bits; wetness none / authored patches / a
  rain pattern) and §1.
- **Q-a contract (owner).** The stored intent the derived-data pipeline needs is role plus material plus shape. The
  placeholder rules read only the role; the geometry consumers add the shape; only the shader data reads material
  (and wetness), and the surface shader blends from it (45.10b). A house written by its generator and the same voxels written as runtime `fill` or `set`
  commands derive to identical bytes (`derived.test.ts`, `voxel-world.e2e.ts`).

#### The feeds mask: which derived outputs a field drives (`FIELD_FEEDS`, `DERIVED_PART`)

| Field | Feeds | So a change of only this field … |
|---|---|---|
| shape | mesh, collision, nav, light occupancy | rebuilds every result within the rules' radius (§3.7 dependency) |
| role | mesh, collision, nav, light occupancy, shader data (derived v17: the construction bit) | the same |
| material | shader data | rebuilds the shader data of the chunks within the shader border (1 cell) of the changed cells, and nothing else |
| wetness | shader data | the same |
| *a cell changing only between air and liquid, or a liquid's fill level or material* (F7, owner 2026-11-20) | the **liquid part** alone | rebuilds the liquid part of the derive sections within one cell (`LIQUID_REACH_CELLS`) of the changed cells, and nothing else: no mesh, collision, nav, light, shader data, coarser level or fine far brick |
| *a cell changing only between air and gas, or a gas cell's density or material* (G6, owner 2026-11-26) | the **gas part** alone | feeds nothing else: no mesh, collision, nav, light, shader data, liquid part, coarser level or fine far brick |
| *a cell changing only between open space (air, a liquid, a gas) and a prop cell, or a prop cell's role or coverage* (P1; built 47p.1) | collision, nav, light (`COVER_FEEDS`), and a medium's part where one comes or goes | the coarser levels through them (they draw it); never the mesh or the near shader data, which read a prop cell as the air it stands in. A prop cell's material alone feeds the shader data (the coarser levels wear it) |

- **The liquid rule (F7, approved by the owner 2026-11-20, built 47a.9).** The table's rows are what a field drives
  when nothing else is known of the change (`FIELD_FEEDS`, `fieldsFeed`: since 47a.9 a role or shape change also
  feeds the liquid part, since ground dug beside water bares its side, and a material change may be a liquid's).
  An edit decides every changed cell on its own (`changeFeeds(before, after)`, record.ts) and reports the union
  (`EditOutcome.parts`; the worker's `edit` job, a structure regenerate and the backend's structure writes the
  same): a change whose both values are air or liquid (role 2) feeds the liquid part alone; any other change feeds
  what its fields feed, a material or wetness change of a cell that is neither the shader data alone. So a stroke
  of water alone (add, place, set with a fill level, a paint of another liquid, a dig of water) feeds the liquid
  part alone, and a mixed stroke (a dig through ground beside water) feeds what it fed before plus the liquid part.
  Every other output reads a liquid cell as the air it stands in: proved byte for byte on 1.34 M liquid cells of
  the hilly world's two lakes and the caves world's pools (`tools/voxel-bench/liquid.test.ts`); the shader data
  held a liquid's material until derived data 33 (now air) and the roof words read it apart from air (now plain
  air).

- **The gas rule (G6, approved by the owner 2026-11-26, built 47b.2: F7's rule extended).** `changeFeeds` reads
  each value's medium from the role traits table: a change whose both values are air or a medium feeds the part of
  each medium in it and nothing else, so air ↔ gas, a gas cell's density or its material feed the **gas part** alone
  (`DERIVED_PART.gas` = 64), air ↔ liquid the liquid part alone as before, and one medium written over the other
  (water filling a hollow of fog) both parts. Any other change feeds what its fields feed; a role or shape change
  also feeds the gas part (ground dug beside fog bares its side), a material or wetness change of a cell that is no
  medium the shader data alone. Every other output reads a gas cell as the air it stands in, the liquid part too (a
  liquid's face toward a gas cell is its face toward air): proved on the town and the hard-case row with gas written
  into 224,000 of their open cells (`tools/voxel-bench/gas.test.ts`). The gas part itself (a derive section's gas
  faces and runs, §3.7 *Derived data 34 → 35*) is built since 47b.7 (`ALL_DERIVED_PARTS` 127): a change that feeds
  it alone derives that part of the sections within its one-cell reach and nothing else (no mesh, collision,
  navigation, light, shader data or liquid part; every coarser node and far brick stays as it is). The gas part
  reads a liquid cell as the air it stands in, as every output but the liquid's own does, so a change only between
  air and liquid still feeds the liquid part alone.

- Every applied edit reports the fields that changed in any cell (`EditOutcome.fields`, a `PLANE_BIT` mask; the
  worker's `edit` job too) and the derived parts its changes feed (`EditOutcome.parts`, by the liquid rule above;
  before 47a.9 `fieldsFeed(fields)`); the command route answers them (`parts`, an undo the parts of the edit it
  takes back), and `VoxelStreamer.refresh(chunks,
  box, parts)` / its own edits derive only those: for a shader-only change the shader data of every chunk within
  `SHADER_BORDER_CELLS` (1) of the cell box, the changed chunks and the neighbours whose border holds a changed
  cell (`derive` job with `parts: shader`, an apron 1 deep). `fieldsFeed(fields)` is the whole rule: no output but
  the shader data holds a material (45.10b: vertices, detail instances and collision boxes carry none), so the
  build derives exactly what the table says.
- **Kits (46c.6b, owner to confirm):** with voxel kits bound to materials, wetness and a material paint within one
  kit stay shader data alone; a material paint moving cells to another kit's pieces also derives whole the sections
  holding the painted cells ([kit page](voxel-kit-format.md) *Pieces*, `EditOutcome.materialSwaps`). Kits are per material type (§1), so
  that geometry change is by design: the one exception to this table.
- Tested in real workers on region files on disk (`stream.test.ts`): a wetness-only paint over 4 chunks and a
  material-only paint of one cell on two chunk faces (one chunk changed, 4 shader derives, 3 of them neighbours
  with no changed cell): 0 full derives (no mesh, collision, nav or light), every result equal to a fresh full
  derive, the neighbour's border holding the painted cell. In Node (`derived.test.ts`): a material and wetness
  paint of a wall and of ground leaves every derived byte but the shader data equal, and changes shader data only
  within the border. On the command route (`voxel-world.test.ts`): material-only and wetness-only answers and their
  undos name the shader data alone. In the slice page on both renderers (`voxel-world.e2e.ts`): a material paint
  and a wetness paint of the wall change the picture with 0 meshes built and only shader derives.

### 2.3 Base plus runtime overlay, and the saved-fields mask (owner 2026-11-02; `voxel-overlay.ts`, `save-file.ts`)

**One value everywhere.** Authored base files (region files, §3.2) hold the full value: an author can paint
wetness into the world. At runtime the base is never written:

- **The overlay** (`VoxelOverlay`) holds every runtime change as the cell's new value over the base store, per chunk
  as two sorted arrays (u16 cells, u32 values: 6 bytes a changed cell). Reads look in the overlay, then the base;
  writing a cell back to its base value removes its override. It takes stroke commands like any store
  (`applyEdit`), so the one mutation path is unchanged. Reads and writes are one value each.
- **On quit** the overlay is dropped (`clear`). What survives is what the game saves.
- **The saved-fields mask** (`DEFAULT_SAVED_FIELDS`, chosen by the game): which fields of a runtime change a save
  keeps. Default: material, role and shape; **wetness is not saved** (weather sets it again). A save keeps, per cell,
  the saved fields of the overlay's value merged onto the base value (`savedValue`; air is whole: a dug cell stays air
  when material is saved). A chunk whose kept values equal the base gives no entry: rain alone saves nothing.
- **Through the save format** (`VoxelOverlay.saveChunks`, `saveChunkOf(…, saved)`, §3.5): the merged chunk becomes an
  ordinary save entry, so the changed-cell masks (H1) and the base hashes (H2) work as before: on a re-exported base
  only the player's cells land, every other cell is the new base's (tested: a dig over rain keeps the 27 dug cells
  and no rain; on a re-export two cells higher the hole stays and the new ground stands around it;
  `voxel-overlay.test.ts`).
- **The editor's authoring path** writes base files as before (`editVoxels` on the command route rewrites region
  files); it does not use the overlay.
- **The streamer reads through it** (`VoxelStreamer.overlay`; plan 46a.3): base chunks land in the store, which no
  runtime edit writes; `edit`/`editInWorker` write the overlay; `voxelAt`, derive payloads (`stream-overlay.ts`: the
  base's arrays copied, the overridden cells written) and aprons read overlay-then-base. Overrides outlive their
  chunk's unload (an edited chunk is not dirty and unloads like any other), count in the stream budget (`bytes.overlay`,
  never evicted), and `VoxelStreamer.saveChunks(saved)` writes the entries above, reading the base of a chunk that
  left from the world's files again; `clearOverlay` drops them (quit). A game's save is restored into the overlay
  too (`VoxelStreamer.restoreSave`, plan 46a.8): the overlay is cleared, a loaded chunk's entry is laid over it at
  once (only the player's cells become overrides), any other waits (counted in the overlay's bytes, and written
  again as it was by a save made meanwhile) and lands with its chunk before the chunk is resident; a base mismatch
  is decided by the game's choice (`save` / `base`) and reported. The base store is never written, so a later
  save's base hashes are of the shipped chunks. Scripts reach it as `ctx.voxels.setSavedFields`, `save()` (save
  file v2 bytes, uncompressed, answered at a later step) and `restore(bytes, onMismatch)`. Tested in real workers
  on region files (`stream.test.ts`, `world-host.test.ts`). Not built yet: an overlay kept in shared memory for
  workers.

### 2.4 Climate field (owner 2026-11-02; specified, not built)

Temperature and humidity are **not in the voxel value**. They are a coarse field per region, interpolated, authored,
and overridable at runtime by the same base plus overlay rules as the voxels.

- **Grid.** One sample every 8 m (16 cells) on x, y and z, aligned at cell 0, so a 256 m stacked region cube (§3.2)
  holds 32 × 32 × 32 samples. A sample stands at the corner of its 16-cell block; values between are trilinear.
  The sample spacing is a format constant (16 cells; defined once in `record.ts` when built) so no per-voxel memory is spent and a whole
  region's field is 32 KB per channel at a byte a sample.
- **Channels.** Two u8 channels per sample: temperature (0–255 mapped linearly to −40 … +60 °C, 0.39 °C a step) and
  humidity (0–255 = 0–100 %). A world names the mapping in its manifest (`climate: { temperature: [min, max] }`) so
  another range needs no format change.
- **Storage.** A region's field is an optional section of its stacked region file, after the chunk data, named in the
  header's reserved u32 at offset 56 (its byte offset; 0 = no climate section, the region uses the world's default
  values from the manifest). Section: u8 version (1), u8 channels (2), u16 reserved (0), u32 CRC-32 of the samples,
  then the samples channel by channel, x, z, y order (y fastest), zstd-compressed as one frame. A uniform channel is
  stored as one sample with a flag (bit 0 of the reserved u16 per channel). Column region files have no climate
  section (stacked cubes are the owner's layout).
- **Association.** A sample belongs to the region cube containing its cell; samples on a region's upper faces are
  read from the neighbouring region (as voxel aprons are), so interpolation across a region face needs the
  neighbour's first slab, which the streamer already has resident.
- **Runtime override.** The overlay model of §2.3 applies per sample: a runtime change is held as the sample's new
  value over the base; a game's saved-fields choice applies per channel (default: climate overrides are not saved;
  a game that runs seasons saves them). Saves store changed samples as (sample index u16, value u8) per region and
  channel, with the base region's climate CRC as the base hash.
- **Derived use.** The shader and weather systems read the interpolated field; nothing in the voxel derive chain
  reads it, so a climate change re-derives nothing of the voxels (its own feeds entry: shader data only).
- Not built: writer, reader, interpolation, overrides and saves. Its numbers are estimates (32 KB a region per
  channel raw, far less after zstd for smooth fields), not measured.

---

## 3. The spec, by area

### 3.1 Chunk store

**Memory form** (`palette-store.ts`, `palette-chunk.ts`, `brick-layout.ts`, `chunk-index.ts`). This is not a file format; it is the measured pick, a DRAFT.

**Chunk index.** An open-addressing table keyed by (column, y): `ChunkIndex`, about 15–20 ns a lookup. A chunk in
the index is one of three things:
- **absent:** all air;
- **one value:** the chunk is that voxel everywhere (any fill level: a chunk of half-full cells is one value too).
  It costs 8 B;
- **a palette chunk:** a value palette and sparse bricks, as described below.

**Value palette.** Each palette entry is one whole voxel value (§2.2), shape and wetness included: a partly full
cell is an entry of its own, so there is no separate density list.
- Entries are reference-counted.
- Entry ids are packed at 0, 1, 2, 4, 8 or 16 bits (`packedWidth`), so no id ever straddles two 32-bit words.
- The palette is narrowed only when its live entries fit half the width and fill a quarter of it, or when one entry
  is left. This hysteresis is about memory only and never shows in the bytes.

**Sparse 4³ bricks.** A 32³ chunk is 8³ bricks of 64 cells each.
- A brick whose cells all use one entry is just that id (u16).
- A mixed brick keeps its 64 ids, bit-packed at the palette width, in a slot pool.
- One mask bit per brick says which of the two it is.
- An edit that makes a brick uniform again folds it back.
- Brick b holds the cells of `brickOrder`: bricks numbered x, z, y, and cells inside a brick x, z, y, with y
  fastest.

**Reading.** `voxelAt(x, y, z)` is the one read path (R21):
- an absent chunk reads as air;
- a uniform chunk is answered from its index entry;
- otherwise one packed read and one palette lookup.

**On the wire** (`chunk-wire.ts`). A chunk crosses threads as its own arrays, transferred, never copied:
- the palette values and their cell counts;
- the brick, mask, pool and free-slot arrays.

The payload form is `air`, `uniform` (a value) or `stored` (edge plus arrays). It has no version of its own, since
both ends run the same build; the job message is versioned instead. It is checked on adoption: a damaged payload is
refused and the store is left unchanged.

#### Chunk codec v2 — bytes at rest (`palette-codec.ts`)

Little-endian. "Planes held" is a bit mask: 1 material, 2 role, 4 shape, 8 wetness.

| Offset | Bytes | Field |
|---|---|---|
| 0 | 2 | magic `VC` (0x56 0x43) |
| 2 | 1 | codec version = 2 (an older one is lifted through `CHUNK_CODEC_UPGRADES`, a newer one refused; the draft version 1 has no step and is refused) |
| 3 | 1 | flags: bits 0–3 planes held · bit 4 edge 32 (else 16) · bits 5–6 body (0 uniform, 1 bit-packed; 2 column runs and 3 bricks are measurement bodies) · bit 7 one palette per field (measurement only; else one record palette) |
| 4 | 4 | CRC-32 of every byte from offset 8 to the end |
| 8 | … | body |

**World data has one encoding.** All planes held, one record palette, a uniform or a packed body, at the grid's
chunk edge. Its flags are:
- `0x1F` for a uniform body (`0x0F` at edge 16);
- `0x3F` for a packed body (`0x2F` at edge 16).

Every world reader (`decodePaletteImage`, `readPaletteHeader`, the world store, region files, saves, undo
records) refuses any other flags as "a measurement encoding". The measurement options of 45.2 (column runs,
bricks at rest, one palette per field, dropped planes) share the header and are written and read only by the bench
entry (`palette-codec-measure.ts`: `encodeMeasuredImage`, `decodeMeasuredImage`), which writes world bytes byte for
byte as the world codec does (tested), so the harness can measure them again.

**Uniform body (5 bytes; 13 bytes with the header).** u16 material, u8 role, u8 shape, u8 wetness. Any fill
level: a chunk of one partly full value is a uniform body.

**Packed body, value palette:**
1. u16 entry count − 1.
2. The material of every entry (u16 each), then the role of every entry (u8 each), then the shape (u8 each), then
   the wetness (u8 each). Each field is its own plane, so the compressor sees runs of like values (R20). Reserved
   bits are not stored; they are 0 in every value.
3. The cells' entry ids in local-index order, at width w = `packedWidth(count)`:
   - w = 0: nothing;
   - w = 1, 2 or 4: 8 / w cells a byte, least significant first;
   - w = 8: u8 per cell;
   - w = 16: u16 per cell.

**Canonical bytes (R51).** The encoder always produces these, and the decoder refuses anything else:
- entries are numbered by first appearance in cell order;
- no entry is unused or repeated;
- a chunk of one entry is a uniform body, never a packed one;
- air is one value: an entry or a uniform voxel of material 0 has every other field 0;
- every field holds a value within its width, and the role an assigned one (0–9);
- no bytes follow the body;
- no padding or flag bits are set past the end.

So one chunk's content has exactly one byte string, whatever edits led to it, and every byte string the world
decoder accepts is the one its content encodes to (crafted bytes tested, `format-rules.test.ts`). The bench entry
also refuses a mixed brick holding a single id (body 3).

**Versions (R3).** `CHUNK_CODEC_UPGRADES` holds the codec's upgrade steps, keyed by the version each lifts from and
only ever added to; v2 has none (the registry is frozen and empty; the draft v1 is not lifted: the owner replaced
its record, nothing was ever shipped in it, and the one v1 world, the staging slice, was written again). A step takes a whole chunk's bytes of its version
and returns the same content's bytes of the next version, header and CRC included. Every world reader lifts older
bytes through the steps before reading them (`liftChunkBytes`), so a codec v2 keeps reading every v1 file without a
rewrite; a version with no step, or newer than this build's, is refused, and a step that does not land on the next
version is refused. The mechanism is tested with a test-only older version and its step.

**General compressor.** **zstd level 3 per chunk** when a stored chunk goes into a region file (zstd 19 is proposed
for exports, which are derived). Browser workers decode it with **fzstd 0.1.1**, a pinned dev dependency that
passes the export scan.

#### Measured (value v2, 45.10a; 32³, bricks in memory, packed + zstd 3 at rest)

| World | Memory | zstd body MB/km² | voxelAt random / coherent ns | Single edit µs | Node encode / decode µs a chunk |
|---|---|---|---|---|---|
| plain | 1.6 MB (2.1) | 2.33 (4.48) | 35 (39) | 0.09 (0.09) | 84 / 147 (89 / 167) |
| hilly | 172 MB (163) | 5.98 (6.91) | 33 (31) | 0.11 (0.11) | 60 / 74 (64 / 92) |
| town | 2.0 MB (2.0) | 2.24 (2.28) | 36 (36) | 0.11 (0.10) | 106 / 147 (111 / 181) |
| caves | 13.5 MB (15.4) | 50.2 (57.6) | 121 (144) | 0.18 (0.14) | 265 / 330 (275 / 417) |
| vertical | 45.5 MB (55.1) | 157 (192) | 61 (80) | 0.13 (0.17) | 155 / 193 (162 / 239) |

In brackets: the v1 draft (u24 material, density bytes beside the palette) measured the same hour by the same
harness (plan **45.10a value v2**, which also has 3-bit shapes and wetness patterns).

Every sweep compared every chunk, a 1-in-37 sample of `voxelAt` reads, every fourth decode, and 200 k edits plus
1,500 strokes against the dense oracle, at both chunk edges on every world. All were equal.

### 3.2 Region file v2 (`region-file.ts`; magic `TLVR`)

One region file holds one tile of one grid of one world: a 256 m column or a 256 m stacked cube. The file is pure
bytes; the compressor is passed in. Little-endian.

| Offset | Bytes | Field |
|---|---|---|
| 0 | 4 | magic `TLVR` |
| 4 | 1 | region format version = 2 (an older one is lifted through `REGION_UPGRADES`, a newer one refused; the draft version 1 is refused) |
| 5 | 1 | layout: 0 full-height column, 1 stacked cube |
| 6 | 1 | chunk edge in cells (16 or 32) |
| 7 | 1 | chunk codec version the file was written with (up to this build's; chunks of an older version are lifted on read) |
| 8 | 1 | compressor of stored chunks: 0 none, 1 zstd |
| 9 | 1 | side: chunks along each side of the region (16 for 256 m at 32³) |
| 10 | 1 | record value form of the uniform entries (§2.2; 2) |
| 11 | 1 | reserved, 0 |
| 12 | 16 | world id |
| 28 | 4 | grid id (u32; 0 = world grid) |
| 32 | 4 × 3 | rx, ry, rz (i32; ry = 0 in a column) |
| 44 | 4 | entry count |
| 48 | 4 | data bytes (stored chunks back to back) |
| 52 | 4 | CRC-32 of the table |
| 56 | 4 | reserved, 0 |
| 60 | 4 | CRC-32 of bytes 0–59 |
| 64 | 12 × n | table |
| … | data bytes | stored chunks in table order |

**Table entry (12 bytes):**
- u16 column word:
  - bits 0–13: lx · side + lz;
  - bit 14: stored raw, without the compressor;
  - bit 15: uniform.
- i16 chunk y (the grid's chunk index).
- Two u32:
  - a uniform chunk: its voxel value (§2.2), then 0;
  - a stored chunk: its byte length, then the CRC-32 of the stored bytes.

**Rules:**
- **Absent and uniform chunks.** All-air chunks are absent. A uniform chunk lives only in its table entry, so it
  takes 12 bytes. Inside its own zstd frame it would grow from 14 bytes to 23.
- **Raw chunks.** A chunk is stored raw only when zstd does not make it smaller. That is a pure function of the
  bytes, so files stay canonical.
- **Offsets.** A stored chunk's offset is the sum of the lengths before it, so it is never stored twice.
- **Canonical files.**
  - entries sorted by column, then y;
  - no duplicate entry and no air entry;
  - no gap and no trailing byte;
  - reserved fields zero;
  - no time stored anywhere.

  Equal content gives equal bytes whatever the edit order (tested).
  - *Caveat:* a zstd frame depends on the zstd build. The writer re-packs only edited chunks and copies the frames
    of the others, so a zstd upgrade changes only what is edited afterwards.
- **What the reader refuses.** Any of these refuses the whole file (`RegionFileError`):
  - bad magic, a newer or unliftable version, an unknown layout or compressor, a chunk codec version newer than
    this build's;
  - a file of another tile than the reader expects (R5): every reader passes what it expects (`RegionExpect`:
    world id, grid id, layout, chunk edge, footprint and the region index its file name gives; `expect` is a
    required argument of `RegionIndex.parse`, `openRegion` and `damagedRegionChunks`), and a mismatch names the
    field, what the file holds and what was expected. `RegionChunkSource`, the backend's world and the shipped
    world a save is made against all check every file they open; a file copied into the wrong world or folder is
    never read as this one's voxels;
  - a record value form newer than this build's, or a uniform entry whose value the format does not hold (§2.2);
  - an edge other than 16 or 32, or a footprint other than 512 or 1,024 cells;
  - a stack index in a column file;
  - set reserved bytes, or a damaged header or table CRC;
  - entries out of order or repeated, or an entry outside its stack;
  - lengths that do not add up.
- **Damage (R4).** A stored chunk whose CRC fails, or whose bytes are missing, comes back as
  `{kind: 'damaged', cx, cy, cz, reason}`, never as air. `damagedRegionChunks` scans a whole file. A file the reader
  refuses (another tile, a damaged header) reports every chunk asked of it as damaged with the reason.
- **Versions (R3).** `REGION_UPGRADES` holds the region file's upgrade steps, keyed by the version each lifts from
  and only ever added to; v2 has none. A step lifts a file's header and table to the next version and says where its
  version's table ends (`indexEnd`, from the first 64 bytes); the stored chunks are not touched and keep their own
  codec version. Readers lift the index (`liftRegionIndex`) and read chunks by range from the file as it is, from
  where its table ends (`RegionIndex.dataStart`). Tested with a test-only older version of 16-byte entries.
- **World-scoped key (R5).** World id plus grid id plus chunk coordinates, held once per file.
- **Partial reads (R52).** `openRegion` reads the header and the table in one 32 KB request when they fit (tables
  up to about 2,700 entries), otherwise in two. `readRegionChunks` then reads:
  - absent chunks as air;
  - uniform chunks from the table;
  - stored chunks by range requests, coalesced across gaps up to 4 KB by default.
- **File names.** `r.<x>.<z>.vxr` for a column, `r.<x>.<y>.<z>.vxr` for a stack (`regionFileName`,
  `parseRegionFileName`). The world grid's files sit in one folder, each structure grid's in a folder named by its
  grid id.
- **Writes.** A file is replaced atomically through the workspace's durable write: a temporary file, fsync, rename,
  fsync of the folder, a read-back, and a refusal if the file is not what this process last saw.

#### World manifest, format 3 (`world.json`; `voxel-worlds.ts`)

A world is a folder holding `world.json` and its grids' folders (`grid-0/` for the world grid, `grid-<id>/` for
each structure grid). The manifest is
JSON with two-space indents and a closing newline, in this field order: `format` (3), `worldId` (32 hex digits, the id its region files carry), `edge`
(16 or 32), `layout` (`stacked` or `column`), `footprint` (512 or 1,024 cells), `regions` (the world grid's region
file names, sorted, each once), `props` (optional, P3), `grids` and `revision` (moves by one with every applied change). Unknown fields are refused.

- **Structure grids (format 3; entry F2, owner 2026-11-20: "Everything as proposed is fine").** `grids` is a list
  of `{ "id": 7, "regions": ["r.0.0.0.vxr"] }`, sorted by id, each id once, 1 … 2³² − 1 (0 is the world grid and
  is never listed here), exactly those two fields; a grid's regions are listed as the world grid's are (sorted
  names, each once), and its region files lie in `grid-<id>/`, their headers carrying that grid id (a file of
  another grid is refused, its chunks damaged). A grid's listed region that is missing, unreadable or of another
  tile is damage, never air (R4), exactly as the world grid's: `region_damaged` (409) on its range route
  (`…/voxels/<world>/grids/<id>/regions/<file>`), `etag: null` in the world's file list (`grids[].files`).
- **Where a grid stands is not stored here.** A structure grid's transform (its position and its yaw about the
  vertical axis; floors stay level, never a tilt or a scale) is its structure object's place in the scene (§2.1),
  so moving a structure rewrites no voxel and no manifest. Built (47a.4): the object carries a `voxelStructure`
  component (F1) naming its world and grid; its transform is refused when it tilts or scales; the backend answers each
  listed grid's place in the world's route (`grids[].place`), which Play reads when the world opens. Since 51b.3 (S1)
  the place carries the structure's `box` (`{ minX, minY, minZ, maxX, maxY, maxZ }`, its generator's cells, inclusive,
  in the grid's own cells; a definition the generator refuses has no place), required wherever a place is carried.
- **The anchor rule.** A structure's cell (0, 0, 0) is the minimum corner of its footprint's box at the ground
  floor's top, so a building under 256 m is one region file. As built (47a.3, 47a.4): applied once when a structure is
  made; x and z from all it writes (eaves included), y = 0 the ground floor's row, so its foundation lies in negative
  rows: in a stacked world that is the region below, two files for one house (D753), one in a column world.
- **Exports** ship each grid's region files and a list of grids with their transforms in the runtime manifest
  (R39: never resampled into the world grid). Built (47a.4): the catalog's world row gains `grids` (add-only, absent
  when none), `[{ id, position: [x, y, z], yawRad, box: { minX, minY, minZ, maxX, maxY, maxZ }, files: [{ name, digest, byteLength }] }]`
  sorted by id, every file shipped whole by digest as the world grid's; the scenes ship without `voxelStructure` and no
  `overrides.tlvo` is read. The runtime manifest's version does not move (an optional field, as `far` was). `box`
  (51b.3, S1: the structure's cells, where world fog gives way to the grid's) is required in a row: a catalog made
  before it is refused where it is read (exported again; no step).
- **Not in the format:** a tilt or a scale of a grid; two structures sharing one grid.
- **The prop overlay (P3, approved by the owner 2026-11-29 with plan 47p §4, a grid's own overlay the owner's change of
  that day; listing and files built 47p.2; add-only inside format 3).** A stamped object's cells are a generated
  layer, never authored voxels: per lattice, region files (region file v2, in that lattice's own cells, the header's
  grid id the lattice's: 0 for the world grid) holding **only prop values** (air or a value of a cover row; refused
  when written and when read, `checkPropOverlayStore`), the world grid's in `props/`, a structure grid's in
  `grid-<id>/props/`. Listed as `"props": { "regions": [...] }` (sorted names, each once, exactly that field): the
  world grid's after `regions`, a structure grid's in its entry after its `regions` (`{ "id", "regions", "props" }`).
  Absent, the lattice has no overlay: a world written before reads as one without, and its manifest is written byte
  for byte as before. A listed overlay file that is missing, unreadable or of another tile or lattice is a damaged
  region, never air, as any listed region. Read and written by the store layer only (workspace `voxel-world-props.ts`:
  `openPropOverlay`, `writePropOverlay`); a stroke's save writes the base and the grids' regions and keeps the
  overlay's listing as it was; the overlay's own write lists a lattice's overlay by its files (none left: no listing,
  and a structure grid's entry may hold an overlay alone). **Composition** (`composePropValue`, `@thirdlight/voxel` `prop-overlay.ts`, the one
  function every reader uses): a prop value takes a cell whose base value is air, a liquid or a gas; a body or an
  opening keeps its cell; two prop values in a cell (`strongerProp`): a whole one first, else the higher coverage,
  then the lower material id, in either order. **Which lattice** (47p.4): a stamped object (P5) whose middle (its
  stamp's box placed at its whole world transform) lies in a structure grid's box (its generator's cells, placed by
  its structure object) is resampled into that grid's overlay, its transform taken relative to the structure
  object's (a grid's place: position and yaw, unit scale), else into the world grid's; the lower grid id where boxes
  overlap. **Written** by the backend only (workspace `voxel-props.ts`, `prop-commands.ts`), never by a stroke, as a
  function of the records: after every project command and every undo or redo of one, and after a model's re-import
  by any path, each world's placements before and after are compared (lattice, place, the model file's digest, the
  two materials) and exactly the chunks a changed placement left or reaches are made again from every placement
  there (the resampler, the stronger prop of two) and written where they differ, in one staged write with the next
  manifest; no undo record is kept (nothing is held between steps). So a grid's overlay moves and turns with its
  structure object unwritten, an object crossing a grid's edge moves between overlays, and a structure deleted
  leaves its overlay empty (its props fall to the world's lattice). **Read composed** by one function over chunk
  reads (`composedChunkCodec`, `ComposedChunkSource`, `@thirdlight/voxel` `prop-source.ts`): the Scene view's worker
  and Play (`…/voxels/<world>/props/<file>`, a grid's `…/grids/<id>/props/<file>`, beside its `regions/`, on the
  editor's route and a play's locator), the far build and its follow-up (`FarWorldSource`: the world's cells and
  each placed grid's composed before the grid is resampled, its content key reading the composed bytes). **An export
  ships it flattened**: each region of a lattice the overlay holds cells in is written again composed (in the
  project's `cache/voxel-flat/`), shipped under the region's own name by digest, and no `props/` file ships.
- **The prop stamp, an import product (P2, approved by the owner 2026-11-29 with plan 47p §4; built 47p.3;
  `PROP_STAMP_VERSION` 1).** What an overlay's cells are made from: made once per model file after its import (on the
  backend's import threads, beside its distance bricks), kept in the project's import cache keyed by the file's digest,
  importer `prop-stamp` and the version (workspace `prop-stamps.ts`: `propStampKey`, `ensurePropStamp`: made again
  where the cache lacks it), **never in the project's files and never shipped** (an export carries the overlay's
  cells, flattened). Bytes (`encodePropStamp`, `@thirdlight/voxel` `prop-stamp.ts`): magic `TLPS`, u16 version, u16 0,
  the box's corner as three i32 in stamp cells of the model's frame, its three sides as u32, then a byte a cell,
  index `(x · size z + z) · size y + y`; another version, a reserved header bit or cell bit, or a box over
  `PROP_STAMP_CELLS_MAX` (2²⁴) cells is refused (a larger model is not stamped and the import says why). A cell is
  `PROP_STAMP_CELL_M` = 0.125 m (a world cell's sample spacing). Its byte: **cover** 0–15 (bits 0–3), **solid**
  (bit 4), **part** (bit 5: 0 the object's solid material, 1 its cover material), bits 6–7 zero. Made from the file
  (project-model `prop-stamp-build.ts`, `buildPropStamp`): cover from the render geometry at LOD0 (no `_COL` or `_OCC`
  node): a closed part (every edge of the primitive shared by exactly two of its triangles, vertices welded by place)
  by the share of the cell's 4³ sub-points inside it, an open surface by its triangles' area inside the cell over the
  cell's face, each times its material's mean alpha (opaque 1; a cut-out the share of its base colour texels kept at
  its cutoff, × its factor; a blend the mean of factor × alpha; a texture not decoded: the factor's), summed, held to
  1, in 15 steps. **Solid**: with `_COL` parts, every cell a `_COL` triangle crosses or a closed part's sub-point lies
  in (conservative: a part 5 mm into a cell makes it solid); without, where the closed render parts fill half the
  cell's sub-points or more (an open surface never). **Part**: 1 where open surfaces give the cell more cover than
  closed parts. **The one resampler** (`resamplePropStampInto`, `propStampBox`) writes one stamp into a lattice
  chunk's cells (the world grid or a structure grid, 0.5 m) for one placement: position, unit quaternion and a
  non-zero scale per axis, the model point m at `position + R · (scale ⊙ m)`; one resample per placement, never a
  scale bucket. A cell is **whole** (shape 15) where any solid stamp cell, as its turned and scaled box, overlaps it
  (separating axes; a touch under 10⁻⁷ of a cell is none), else its **coverage** is the mean cover of its 4³ sample
  points (each the cover of the stamp cell it falls in), rounded, at most 14 (0: nothing written); its **material** is
  the solid or cover id (inputs) by the majority part bit of what made it: the overlapping solid cells of a whole cell,
  the samples in non-empty stamp cells of a partial one, a tie the solid. A chunk keeps the stronger of what it holds
  and what the stamp gives (`strongerProp`), so placements and chunks are written in any order to the same bytes. The
  `stamp` edit kind (0.5 m `StampShape`, nearest sample) is a different, unchanged thing.

- **Stamp materials on a model asset (P4, approved by the owner 2026-11-29 with plan 47p §4; built 47p.4).** Add-only
  on a model asset's record (project content, captured into the runtime manifest's asset row where set):
  `"voxelStamp": { "solid"?: id, "cover"?: id }`, the voxel material ids its solid cells and its cover cells carry
  (one alone stands for both); validated as voxel material ids (1-4095), refused on any other asset kind, rebuilt
  field by field (`canonicalVoxelStamp`, project-model `model-stamp.ts`); set by `setAssetOptions` (`voxelStamp`,
  null clears it). Absent, the first stamp of the model in a project (a stamped object of it whose file has a stamp)
  makes both: one `setMaterial` each, plain `terrain` materials named `<model> solid` and `<model> cover`
  (`mat-<name>`, numbered when taken), each the mean albedo of the model's closed or open render parts (base colour
  factor × the texture's mean texel, weighed by triangles; a model of one kind gives both its colour), at the next
  free voxel ids (`freeVoxelId`), then `setAssetOptions` naming them, run after the command and grouped with it into
  one undo step.
- **Which objects are stamped (P5, approved by the owner 2026-11-29 with plan 47p §4; built 47p.4).** An object
  marked Static with a `model` component, unless the component says `"stamp": false` (add-only, a boolean, absent or
  true: stamped; carried by `setComponent` and the canonical field order), never a `voxelPortal` object (a portal's
  leaf), stamped into its scene's one voxel world (a scene naming none or several stamps nothing), at its whole world
  transform (every parent's applied: position, rotation, scale per axis), where its model's file has a stamp and the
  model has stamp materials (`isStampedObject`, `stampedObjects`, project-model `model-stamp.ts`). That such an
  object leaves the prop light channel and the cover keep-clear list (its cells do both) is the running world's,
  47p.5.
- **Stamped cells that do not collide (H4, approved by the owner 2026-12-05 as D-F; built 49h.10; add-only).** The
  model component's `"stampNoCollide": true` (a boolean; absent or false: the cells collide as before; carried by
  `setComponent`, `null` clears it; its name chosen by 49h.10, owner to confirm). Such a stamped object is stamped
  exactly as any other (the overlay's bytes do not depend on the field: light, walk graph, far colour, cover), and
  the running world's collision derive leaves out the whole prop cells whose middle lies in its model's recorded
  bounds at its world transform, grown by half a cell along each of the box's axes (`stampCellsPass`, runtime
  `collision-passes.ts`, `@thirdlight/voxel` `collision-pass.ts`), in the world grid and every structure grid; its
  own `collider` is what bodies meet. Nothing else is stored or shipped: the boxes are run-time state made from the
  shipped scene and the model rows' bounds. Not in it: an exact per-object cell list (another stamped object's cells
  inside those bounds pass too); a piece of a model file (no recorded bounds: its cells collide, with a warning).
- **The large-plant set and its overrides (P6, approved by the owner 2026-11-29 with plan 47p §4; built 47p.6;
  `PLANTS_FORMAT` 1).** No new record: the dressings' `large` species on the world's ground, a generated set with
  overrides, never scene objects. Per voxel world, `voxels/<world>/plants/`:
  - **A generated list a 256 m tile** (`PLANT_TILE_M`; world metres [tx · 256, (tx + 1) · 256) by the same along z),
    `tile_<tx>_<tz>.json`: `{ "plantsFormat": 1, "tile": [tx, tz], "plants": [{ "dressing", "species", "key":
    [ix, iz], "at": [x, y, z], "yaw", "scale" }] }`, exactly those fields, plants by dressing (id order), species
    (its place in the dressing's list), then candidate (z, then x); no file where the tile holds no plant. Stored
    and rebuildable (as the far cache): made again tile by tile (below), a tile whose list comes out the same not
    written, a list that does not read made again by its tile's next generation. Made by the scatter core
    (`bakeScatterCell`) as it places any stored rule: the species is the core's rule (`dressingSpeciesRule`), one
    candidate a cell of `1 / density` m² at its jittered point, kept where the species grows on the column's
    highest surface (the voxel source's answer read point by point, `voxelPointScatterSurface`: the material names
    the species' dressing, no whole prop cell stands on it, the share of its eleven conditions picked by the
    candidate's own point and floor; the surface fields' per-point form, `gatherSurfaceCells`) and no wanted
    neighbour within the spacing ranks higher; `key` the candidate cell; `at` its point on the surface; `scale` and
    `yaw` (degrees) from the species' ranges by the candidate's own hash (`scatterCandidateTurn`); a plant stands
    upright (the species' `align` is not read). A plant belongs to the tile its point lies in; a tile is the same
    made alone, in any order and on any thread. **What it reads**: the world's region files and its structure grids
    where their objects stand (as the far build composes them), never a prop overlay (so the set never reads its
    own plants), with the hand-placed props' whole cells in the world lattice laid in (a plant keeps off a rock's
    foot); made on the far cache worker threads (`plants` jobs; in the calling thread from source).
  - **Overrides** (`overrides.json`, authoring data): `{ "plantsFormat": 1, "erased": [key], "moved": { key: { "at",
    "yaw", "scale" } }, "added": [{ "dressing", "species", "at", "yaw", "scale" }] }`, exactly those fields, keys
    ascending, `added` in the order made; no file where none. A **key** is the core's candidate key, text
    `<dressing>:<species>:<ix>,<iz>`; an added plant is named `+<n>` by its place in `added` (a name, not stored).
    Applied over the lists (`effectivePlants`): an erased key has no plant, a moved key's plant stands where given, the
    added ones stand as given. **An override whose candidate no list holds is a misfit**: kept, reported (the
    answer's `plants[].misfits`), applied again when its candidate comes back.
  - **Commands** (voxel world ops on the project's one undo line, a step each; they write `overrides.json` in the
    world's staged write, its bytes before and after in the step's record): `plantsErase` (a key: erased, its move
    dropped; `+<n>`: gone), `plantsMove` (`at`, `yaw` 0–360, `scale` the dressing's bounds), `plantsAdd` (`dressing`,
    `species` and a pose; or many: `plants`, a list of them, or `file`, that list as JSON in the game folder; one that
    is no plant, or whose species no material grows, refuses them all), `plantsRestore` (a key's erase or move taken back). A key the lists do not hold is
    refused `plant_not_found`, a step that changes nothing `no_change`.
  - **Made again** (workspace `plant-commands.ts`, after the voxels a step writes and before the overlays), in the
    step of what caused it, forward or by undo and redo: every tile of every world when the large species the
    worlds' materials grow change (`largePlantTable`: a dressing's large species, a material's dressing); the
    tiles an `area` box that came or went meets, grown by the reach, when a large species' boxes alone changed
    (`changedLargeAreaBoxes`, H3, 49h.9); else the tiles a step's world cells meet once grown by the reach (`plantReachM`: the largest large spacing, the fields'
    8 m and a cell more): a stroke's box, the structures it wrote, moved or deleted, the splines', water's and fog's
    writes, a hand-placed stamped object made, moved or gone. An override changes no list.
  - **Stamped** as a hand-placed prop is: each plant a placement of the overlay writer (the lattice rule, its
    species' model's stamp and stamp materials, made by the model's first stamp as an object's are), at its own
    place, turn about up and uniform size (`at`, `yaw`, `scale`), written from the records with the objects.
  - **Shipped** (built 47p.7): the lists with the overrides applied, as the catalog world row's `plants` (add-only
    inside runtime manifest 5, after `far` and `grids`; absent where the world holds none): `[{ "dressing",
    "species", "at": [x, y, z], "yaw", "scale" }]`, exactly those fields (a dressing id, a place ≥ 0 in its list,
    world metres, 0–360 degrees, a size > 0), the plants of each tile by the tile each stands in now (z, then x),
    in the order `effectivePlants` gives; no candidate key, no name. The overrides file is authoring data and never
    read by an export; the species' models ship with the dressings that name them (the build's dependencies).
    Their cells ship flattened with the overlay. A page draws them from this block (an export), from the plants
    route as the files are when the world opens (Play), or from the route and the change feed (the Scene view):
    `GET …/voxels/<world>/plants[?tiles=tx,tz;…]` answers `{ ok, world, tiles: [{ tile, plants }] }` by the same
    rule, a tile asked with none an empty list, and a step whose overlay write changes the plants of some tiles
    names them in its answer and on the feed (`plantTiles`). Nothing of this is stored.
- **Which regions exist (R4).** A region the manifest does not list is all air. A listed region that is missing,
  unreadable or of another tile is damaged: the backend reports it (`region_damaged`, 409, on the range route;
  `etag: null` in the world's file list), the chunk source reports its chunks damaged, edits into it are refused
  (`chunk_not_loaded`), and the shipped world a game save is made against (`openShippedWorld`, which reads the
  manifest) throws for its chunks, so no save entry is made or checked against air standing in for it. It stays
  listed until it is repaired, so a lost tile never passes as empty sky. A stray file the manifest does not list is
  never read: every world reader takes the manifest's list (`RegionWorld.open`, `ShippedWorld`).
- **Write order.** A command's dirty region files and the next manifest are one staged write: each file's new
  bytes are written and flushed to a temp file beside it (same folder, same disk), then every target is checked
  to hold what the backend last saw there, and only then are the temp files renamed over them, the manifest last.
  A failed write replaces nothing, and the backend puts memory and undo history back (an edit is taken back, a
  failed undo is re-applied as an edit and stays undoable): `write_failed`. A rename failing midway is reported
  as `write_partial`, naming the files that hold the change and those that do not; memory keeps the change and the
  next save that succeeds writes the rest. A region that became all air is deleted only after the manifest no
  longer lists it. A crash between the renames leaves either an unlisted new file (read as air, the revision not
  advanced) or nothing listed that is missing.
- **Files changed by someone else (R53; a git checkout or pull, a restore).** The backend keeps the stamp (inode,
  size, change times) of the manifest and of every listed region file as it last read or wrote them, checks them
  before every command and before serving the manifest or a region file, and reads the world again when one's
  bytes changed (a moved stamp with the same bytes is no change). Its undo history, which describes the old files,
  is dropped. A command meeting the change, found by the stamps or by the staged write's check, is refused
  (`world_changed`, 409, "changed on disk, reloaded") after the reload, never applied blind: the client reads what
  changed, then sends the edit again (default chosen, owner to confirm). A released, taken-over or unregistered
  project's worlds are closed and read again on next use.
- **Versions.** A newer format is refused. Format 1 (45.7a) had no `regions`; its upgrade step lists the world
  grid's region files found in the folder when it is lifted, the most an old world can say. Format 2 had no
  `grids`; its step (add-only) reads it as a world without structure grids, and nothing is rewritten until the
  world's next applied change writes its manifest in format 3.
- **A new world by command (C1, approved by the owner 2026-11-29 with plan 47c §4; built 47c.1; add-only: nothing
  new is stored).** `createVoxelWorld {world, start?}` is a voxel world op on the one command route (no
  `expectedRevision`: a new world has none). `world` is a new folder name (`VOXEL_WORLD_NAME_RE`); refused
  `world_exists` (409) when a folder of that name is there, with or without a manifest. The grid is the storage pick,
  not the caller's choice: edge 32, layout `stacked`, footprint 512 (workspace `NEW_WORLD_STORAGE`); the world id is
  16 random bytes. `start` absent or `{kind: 'empty'}` writes a manifest of format 3 at revision 0 with no regions;
  `{kind: 'flat', height, material, min [x, z], max [x, z]}` (metres, each a whole number of 0.5 m cells; min below max
  on both axes) writes ground of `material` (role terrain, shape full, wetness 0) over x and z in [min, max) with its
  surface at `height`: the cells below `height` from the floor of the chunk the surface lies in less two chunks
  (`FLAT_START_CHUNKS_BELOW`), so the ground is 32 m (plus the cut chunk's part) to 48 m deep. `material` is a voxel
  material id of the project whose use is terrain (refused `material_not_terrain`; `material_not_found` when no
  material has that id); a rectangle or height past the world's cells is refused `invalid_request`. The files are
  today's formats: region file v2 in `grid-0/`, every chunk wholly in the ground a uniform table entry (12 bytes, no
  stored bytes), a chunk the surface or the rectangle's edges cut stored as the codec stores it (the same cut encoded
  once and its bytes reused); written a region tile column at a time, then the manifest last (a folder without one
  holds no world; a failed write removes the folder). The far cache is built after it, as after any change. One undo
  step on the project's line: its undo removes the folder it wrote (refused `world_in_use` while the world holds an
  edit made after it, which comes first; skipped and named when the folder no longer holds the world it wrote), its
  redo writes the same bytes (the same world id and start; skipped when a folder of that name is there by then). A
  request id sent again answers as the first time. Measured (47c.1): a 4 × 4 km flat start at height 0 is 256 region
  files, 2,266,384 bytes and a 5,551-byte manifest, written in 634 ms.
- **A world deleted or renamed by command (X3, approved by the owner 2026-12-02 with plan 49f §3; built 49f.4;
  add-only: nothing new is stored).** `deleteVoxelWorld {world}` and `renameVoxelWorld {world, to}` are voxel world ops
  on the one command route (no `expectedRevision`), each one step on the project's undo line. **Delete** is refused
  `world_in_use` (409) while any scene's object names the world (its `voxelWorld`, a `voxelStructure`, a `waterBody` or
  a `fogBody`: project-model `WORLD_NAMING_COMPONENTS`), the error's `named` listing each (scene, object, component);
  otherwise `voxels/<world>/` and its far cache are moved aside into the project's cache (`cache/voxel-trash/<process>/`,
  derived data, never shipped), so the undo puts the very files back; the redo moves them aside again. **Rename** is
  refused `world_exists` when a folder holds `to` or objects name it; it moves `voxels/<world>/` and its far cache to
  `to` and points every object naming the world at `to` by one `setComponent` a scene and component, run with it on the
  project's pipeline (no voxel is written); undo takes those commands back and moves the folders back, redo again. A
  world's other caches by name (its undo spill, an export's flattened grids) are dropped and made again. Both close
  the world in the backend first: its queued commands are waited for, a far cache build or a fine bake in flight is
  cancelled (it lands nowhere; a later build into the same folder waits for it to end), a far rebuild after a change is
  waited for when it holds fewer than `FAR_FOLLOW_BATCH_COLUMNS` chunk columns and else stopped at its next node (the
  cache then names no revision and is built again whole), and its strokes still on the undo line are skipped and named
  at the next step. A name that holds no world is refused `world_not_found`.
- **A world made from a heightmap, and a heightmap imported (X8, approved by the owner 2026-12-02 with plan 49f §3;
  built 49f.11; add-only: nothing new is stored).** As worded: "`createVoxelWorld` gains a `heightmap` start and a new
  `importHeightmap` command over a box of an existing world (one undo step): an image asset (any greyscale the importer
  can read: PNG 8/16-bit, TIFF and GeoTIFF integer or float, JPEG, WebP, BMP, PGM/PFM, raw 16-bit `.r16`/`.raw` with
  its size, EXR), **metres per pixel**, the height mapping (black and white in metres, or metres per unit with an
  offset), the origin in the world, a no-data value, and the terrain material. Written region by region (never the
  whole world in memory), the far cache built after." Built: `start: {kind: 'heightmap', image, metresPerPixel,
  heights: {black, white} | {metresPerUnit, offset?}, origin? [x, z], noData?, material, size? [w, h]}` and
  `importHeightmap {world, …the same fields}` (an optional `expectedRevision`, the world's). `image` is a file of the
  project's folder by its path; the format is told by its first bytes (a raw image by its `.r16` / `.raw` name and
  `size`, little-endian unsigned 16-bit); anything else is refused `heightmap_unreadable`, its format named. A sample
  is a pixel's first channel; black is 0 and white the format's largest sample (255, 65 535, a PGM's maximum; 1.0 of a
  float format). Pixel (i, j)'s centre lies at origin + ((i + ½)·m, (j + ½)·m), columns along +x, rows (top first)
  along +z; a cell column takes the bilinear mix of the four samples round its centre (those holding data; none when
  its nearest sample is the no-data value, default the file's own GDAL tag, `null` none), the height snapped to
  1/4096 m. In every column with a height: terrain (role terrain, wetness 0) from the bottom (the chunk under the
  lowest surface less two chunks, as a flat start) up to the surface, the surface's cell filled to its share
  (`fillShapeAt`, the fill rule of water), the cells above it cleared to air; columns without one and cells under the
  bottom keep what they held. Written a region tile column at a time (tile rows top to bottom), holding only the
  image rows one tile row samples (256 m of rows and one each side) and one region file (on several threads: those of
  the tiles in hand, written in the same order, the same bytes); a chunk wholly in the ground is a uniform entry, one
  wholly over it air. An import is one step on the project's undo line: the world is closed
  first (its earlier strokes skipped and named at the next step, as after a rename), each region file it replaces is
  kept aside in the project's cache (`cache/voxel-import-undo/<process>/`, derived, never shipped), the manifest
  written last at the next revision; undo and redo swap the files (exact, byte for byte) and write the manifest at the
  next revision again. Water and fog bodies are not regenerated by it. Answers carry `heightmap: {format, rows,
  regions, tiles, built, uniform}` (what the write held at most and wrote). `queryVoxels {heightmap}` reads an image
  as the import does (its size and format; with `metresPerPixel` the extent, with `heights` the height range).
- **Finished blocks imported from a file (add-only: nothing new is stored).** `importVoxels {world, file, layer?}` lays
  a file's boxes of cells over a world as `importHeightmap` lays its ground: the world closed, its files read, written
  and kept aside the same way, one undo step. Into a layered world's sculpt layer (`layer`, else the one a stroke lands
  on) in place of the grid; the compile follows. The file, rows of 20 bytes, little-endian: a header (`TLVOXELBOXES`,
  u32 version 1, u32 boxes), then per box ten 16-bit numbers: the lowest cell x, y, z and the highest x, y, z
  (inclusive, signed), then material, role, shape and wetness (all 0: air); a later box over an earlier. Workspace
  `voxel-boxes.ts` (`encodeVoxelBoxes`, `decodeVoxelBoxes`). Water and fog bodies are not made again by it.

**Measured (45.3)**
- **Size:** hilly 4 km² is 64 column files (128 stacked), 23.1 MB; header plus table are 5.8 % of it.
- **Read times** (disk / HTTP on loopback):
  - one chunk with its table cached: 0.018 ms / 0.41 ms;
  - a 3 × 3 × 3 neighbourhood: 3 coalesced requests, 0.08 ms / 0.54 ms.
- **One-voxel save:** rewrites 363 KB (256 m column) or 351 KB (stacked). On the 2 km tall world: 12.3 MB as a
  column, 1.47 MB stacked.

### 3.3 Edits: stroke command v2 (`edit-command.ts`, `edit-apply.ts`)

**One command is one stroke**, in plain JSON. It rides the existing command envelope as an op's arguments (R6, R56).

**Canonical form.** `canonicalEditCommand` rebuilds the command field by field and refuses:
- an unknown field;
- an unknown version (`v` must be 2, or 3 since G4: *Stroke command v3* below; the draft v1 with category and orientation is refused);
- an out-of-range value;
- −0 (normalised to 0).

Common fields: `v: 2`, `grid` (u32; 0 is the world grid), `kind`. (Versions 3 and 4 add to it: below.)

| kind | Fields |
|---|---|
| `brush` | `shape` (sphere / box / cylinder) · `size` [x, y, z] half extents in cells (a sphere's are all filled in from x; a cylinder's x and z from x) · `points` (flat x y z dab centres in cells, at least one) · `mode` · `voxel` (absent for dig) · `smooth` |
| `fill` | `min`, `max` (integer cells, both inclusive) · `mode` · `voxel` |
| `stamp` | `stamp` {`id`, `hash` (64 hex digits)} · `origin` [x, y, z] · `yaw` [cos, sin] (cos² + sin² = 1 within 1e−9) · `scale` > 0 · `mode` · `voxel` · `smooth` |
| `set` | `cells` (flat integer x y z; canonical order below) · `voxel` {material, role, shape, wetness} (material 0 means air, all other fields 0; otherwise shape 1–15) |
| `dig` | `cells` (canonical order below) |

- **Cell lists.** `canonicalEditCommand` sorts a `set` or `dig` cell list by x, then z, then y (the order chunk keys
  and cells inside a chunk use) and keeps each cell once, so the same cells give one payload whatever order or
  repeats they were sent with (tested).

- **Modes.**
  - `place`: write the voxel whatever was there.
  - `add`: write only into air, liquid or gas (a medium, by the role traits table; gas since G1); a smooth add also grows the shape of a cell of the same material.
  - `dig`: remove; a smooth dig lowers the shape, and an empty cell becomes air.
  - `paint`: change material, role and wetness of non-air cells and keep their shape (a paint of only a new wetness
    changes the wetness field alone: its answer's parts are the shader data, §2.2).
- **Smooth.** Only `add` and `dig` may be smooth.
- **Edit voxel** (`brush`, `fill`, `stamp`): {material 1–4,095, role 0–9, wetness 0–7} (§2.2); the shape comes
  from the stroke.
- **Coverage.**
  - A brush cell is covered by the depth of its centre inside the dab shape, plus half a cell, clamped to 0–1.
    With several dabs, the largest coverage wins.
  - A hard stroke takes a cell at coverage ≥ 0.5.
  - A smooth stroke writes shape = `max(1, round(cov · 15))` at the rim.
  - A stamp samples its shape's nearest cell under the cell centre, mapped back through scale and yaw; its coverage
    bytes stay 0–255 (the stamp's own resolution) and become a fill level on write.
- **Determinism.** A cell's new voxel depends only on its old voxel and the command. The arithmetic uses only +, −,
  ×, ÷, √, floor and round, which IEEE-754 defines exactly. Tested in Node across the store and the dense oracle;
  another JavaScript engine is unverified.
- **All or nothing.** These refusals happen before the first write: `grid_unknown`, `chunk_not_loaded`,
  `stamp_unknown`, `stamp_changed`, `outside_world`, `over_budget`.
- **Work bound (`over_budget`).** One command's worst-case undo record must fit the undo budget (§3.4): the chunks
  it can touch × the worst case of one chunk (`chunkWorstUndoBytes`: 15 + cells × 6 bytes, 196,623 B at 32³)
  ≤ `UNDO_MEMORY_BUDGET_BYTES`, so at most 341 chunks of 32³ (2,729 of 16³) at 64 MiB. The chunks are counted from
  the command alone before any cell is visited: a box's chunks for a fill or stamp, listed cells' chunks for set
  and dig, and for a brush the union of its dabs' chunks (a long thin drag counts the chunks it reaches, not its
  bounding box). A world-sized fill or a 2 km sphere is refused at once; the memory and time of one command are
  bounded with it. A budget, not a count: the same bytes fit more chunks of a smaller edge.
- **No change.** A command that changes nothing reports 0 cells; the command layer refuses it as `no_change`.
- **Answers.** The backend answers an applied command with the changed chunks, its cell box (`box`: the cells
  the command can change, from `editBounds`) and the derived parts it makes stale (`parts`, from the fields that
  changed, §2.2). An undo answers the box and parts of the edit it takes back. A client derives again only those
  parts: the results within the rules' radius of the box, or only the changed chunks' shader data (Q-c).
- **Stamp shape.** A stamp is a box of 0.5 m cells with one coverage byte each, indexed `(x · sz + z) · sy + y`.
  Its hash is the SHA-256 (hex) of the three sizes (u16 LE each) followed by the coverage bytes.
- **Size bound.** A long drag must fit the command pipeline's 64 KB request bound, about 2,000 dabs. Thinning the
  dabs to a spacing is the tool's job (proposal for 47b).

#### Stroke command v3 (G4, owner 2026-11-26; `edit-command.ts`, `edit-surface.ts`, `water/level-fill.ts`)

An add-only step: `v: 3` reads everything above unchanged and adds a kind, two brush modes and one freedom of
`paint`. **A `v: 2` command is read exactly as before and stays `v: 2`** (it is refused the additions: the kind
`flood`, the modes `smooth` and `flatten`, the field `height`, a voxel without a role). A build writes 3
(`VOXEL_EDIT_VERSION`) and reads 2 and 3 (`VOXEL_EDIT_VERSIONS`); nothing stored holds a command (an undo record is
voxels), so there is no upgrade step. The undo record, its budget and the answers are v2's.

| kind | Fields |
|---|---|
| `flood` | `seed` [x, y, z] (an integer cell) · `level` (the surface's height in cells, any number) · `value` {`material`, `role`} · `reach` (cells, ≥ 0) · `fade` (optional; metres, > 0; a gas only) |
| `brush` | as v2, and: `mode` may be `smooth` or `flatten` · `height` (the plane's height in cells; `flatten` only, and required there) |

- **`flood`** is the level fill water bodies regenerate with (one function, `levelFill`, its role and fade
  parameters; the `waterBody` component's bodies, F6 in `format-versions.md`, are unchanged by it). From the seed's cell it walks the open cells joined face
  to face whose bottom lies under the level, and writes its value into each.
  - **The value** is a medium: a material and a role the role traits table calls a medium (liquid, gas). Any other
    role is refused (`invalid_args`). `{material: 0, role: 0}` is air: a drain.
  - **What it passes and what bounds it.** A liquid passes air, any gas (it takes the cell: a cell holds one) and
    liquid of its own material. A gas passes air and gas of its own material; a liquid bounds it (fog lies on
    water), and so does another gas. A drain passes air and every medium, and each medium cell it reaches becomes
    air: the same seed and level take a flood back. Everything else bounds all three: ground, built cells, an
    opening, another liquid.
  - **Shapes.** A liquid: full under the level's row, the level's own row filled to the level (rounded to the 16
    levels; a share that rounds to none is not filled and not entered), as a water body's. A gas without `fade`:
    full density (15) in every cell a liquid would fill. A gas with `fade`: **the density is full `fade` metres or
    more under the level and falls in a straight line to none at the level**, read at each cell's centre: with
    d = level − (y + 0.5) cells and f = `fade` ÷ 0.5 m, shape = 15 for d ≥ f, else round(15 · d ÷ f); a cell whose
    density rounds to none is not filled and not entered (so the fill's top row lies under the level by
    f ÷ 30 cells or more). Wetness is 0.
  - **The seed.** A seed above the fill's top row starts from that row in its column (as a water body's marker).
    A start cell the fill does not pass (ground, a built cell, another medium), or outside the world, refuses the
    command: `flood_blocked`.
  - **The reach bounds the fill in every direction it runs**: between column centres from the seed's column
    (a circle, as a water body's reach), and in rows under the cell it starts from (⌈reach⌉ rows). So the cells a
    flood can touch are known from the command alone, like every stroke's: `editBounds` is the reach's square with
    one cell round it, from the row under that floor to the fill's top row, cut to the world's bounds; the chunks
    of it must be loaded, and count against the work bound (`over_budget`: at 32³ chunks a reach of about 120
    cells, 60 m).
  - **Refused, naming where it leaked** (`flood_leaks`, nothing written): when the walk would enter an open cell
    past the reach (sideways or under its floor) or past the world's edge (the world's cell bounds, §2.1). The walk
    goes on everywhere else, so every leak is found, not the first. The refusal carries `leaks`, the form a
    water body's report uses (`fillLeaks`): a place per 16 m of ground, each `{at: [x, y, z], kind: "reach" |
    "world", cells}`, `at` the mean of the cells just past the bound there. In `EditRefused.leaks` the positions
    are cell centres of the command's grid; the backend's error answers them in metres (cells × 0.5: the scene's
    metres for the world grid, the grid's own frame for a structure's), as a water body's leaks. The message
    names the first four.
  - **It follows nothing.** A flood is a stroke: its cells are ordinary voxels afterwards, and a later edit of
    the ground does not move them (a lake that follows the ground is a water body, F6; fog that follows it, of
    any width, a fog body, G8). A stroke inside a water body's reach is followed by that body as any stroke is:
    a drain of a body's water is written again by the body in the same stroke; a stroke inside a fog body's box
    likewise by the fog body.
  - **Feeds.** Each cell's change is decided on its own (§2.2): a gas flood answers the gas part alone, a liquid
    flood the liquid part, a drain the parts of the media it took.
- **`smooth` and `flatten`** are brush modes: the brush's shapes, dabs and coverage as above. They move what is
  there and write no voxel of their own. `smooth: true` (the soft rim) weights a column or cell by its coverage
  (0–1); `smooth: false` gives every cell covered half or more the full weight and the others none.
  - **The ground's surface, a column at a time** (`flatten`, and `smooth` without a `voxel`). In each column the
    brush covers, the surface is looked for from the top row of the brush's cell box downward through open cells
    (air, a liquid, a gas): the first other cell is the surface if it is ground (a role whose shape is a fill:
    terrain), its height h = its row + shape ÷ 15. The column's weight w is the most the brush covers of any of
    its cells. The target t is the plane's `height` (`flatten`), or the mean height of the nine columns round it,
    the column among them (`smooth`; a column with no ground in the box counts as the box's bottom, a built one as
    the column itself). The new height is h + w · (t − h), held inside the box's rows. Rising, the cells from the
    old height to the new take fill max(old, f) where f = round(15 · clamp(h′ − y, 0, 1)): ground keeps its own
    material, an open cell (a liquid or gas among them) takes the surface cell's material, role and wetness.
    Falling, ground cells from the old surface down to the new height take fill min(old, f), 0 being air; cells
    that are not ground are left. So flat ground is a fixed point of `smooth`, and the ground's volume is kept to
    the fill's rounding.
  - **Cells that are not ground are never written, and never become ground.** A column whose first cell under
    the open ones is built (a wall, a floor, a roof, a foundation, a stair, a pillar) or an opening is left whole,
    the ground under it too, and pulls no neighbour. A column with no ground in the box is left (there is no
    material to raise it with).
  - **A gas's density** (`smooth` with a `voxel`, which must name a gas: its material and role; wetness 0). In
    air and in that gas only, each covered cell's density d moves to round(d + w · (m − d)), m the mean of the
    cell and its six neighbours (air 0, that gas its density, anything else, another gas included, the cell's
    own d); 0 is air, a cell that gains density is that gas. Ground, built cells, liquids and other gases are
    not written. Its answer's parts are the gas part alone.
  - `flatten` takes no `voxel`; `height` on any other mode is refused. A `fill` or a `stamp` has neither mode.
- **A `paint` that keeps each cell's role** (D762): in v3 a `paint`'s `voxel` may leave `role` out
  (`{material, wetness}`; `brush`, `fill` and `stamp` alike). Each non-air cell then takes the material and the
  wetness and keeps its role and its shape; a cell whose role holds no wetness (a gas) stays dry. With a `role` a
  paint is v2's. No other mode may leave the role out.
- **Determinism.** A flood, a smooth and a flatten read cells beside the ones they write. Each is computed whole
  from the voxels before the stroke (every read before the first write), with the arithmetic above, so the
  result does not depend on the order cells or chunks are visited in; the cells read lie inside `editBounds`
  (a smoothing brush's box is one cell wider than its dabs' on every side), which is why every chunk of it must
  be loaded. Their undo records are cell deltas a chunk (§3.4, unchanged).
- **Refusals added:** `flood_leaks`, `flood_blocked` (both before the first write).

#### The gas brush (G7, owner 2026-11-27; `edit-command.ts`, `edit-apply.ts`)

An add-only part of v3: two brush modes and one brush field. A v3 command written before it reads exactly as
before; a `v: 2` command is refused both modes and the field. No version step: nothing stored holds a command.

| kind | Fields |
|---|---|
| `brush` | as v3, and: `mode` may be `gas` or `degas` · `density` (an integer 1–15; `gas` and `degas` only, and required there) |

- **`gas`** names a `voxel` whose role is a gas (its material and role; wetness 0). It writes into **open cells
  only**: air, and cells of that same gas (material and role). Each covered cell's density is
  d = round(`density` · c), c its coverage: the soft rim's (`smooth: true`, the brush coverage above), or 1 for
  every cell covered half or more (`smooth: false`). A cell whose d is 0 is left; **a cell already as dense or
  denser keeps its value** (never lowered); an air cell becomes the gas at d. Ground, built cells, openings,
  liquids and another gas are never written.
- **`degas`** names no `voxel`. In every gas cell under the brush, whatever its material, the density falls by
  round(`density` · c); a cell lowered to 0 or under becomes air (material 0, role 0). Nothing else is written: a
  hard `degas` at 15 empties every gas cell it covers.
- **Over a stroke's dabs** a cell takes the most coverage any dab gives it (as every brush), never a sum.
- **Feeds.** Every change is between air and a gas or of a gas's density, so the answer's parts are the gas part
  alone (§2.2, G6).
- Neither mode takes `height`; no other mode takes `density`; a `fill` or a `stamp` has neither mode.

#### Stroke command v4: the `copy` kind (C2, owner 2026-11-29 with plan 47c §4; `edit-command.ts`, `edit-copy.ts`, `edit-apply.ts`)

An add-only step: `v: 4` reads every kind of v3 unchanged and adds one kind. **A `v: 2` or `v: 3` command is read
exactly as before and stays what it is** (both are refused `copy`). A build writes 4 (`VOXEL_EDIT_VERSION`) and reads
2, 3 and 4 (`VOXEL_EDIT_VERSIONS`); nothing stored holds a command (an undo record is voxels), so there is no upgrade
step. The undo record, its budget and the answers are v2's.

| kind | Fields |
|---|---|
| `copy` | `min`, `max` (the source cells, integer, both inclusive) · `to` [x, y, z] (the integer cell the turned box's min corner lands on) · `turn` (optional; 0–3 quarter turns about the vertical) · `mirror` (optional; `x` or `z`) · `move` (optional; `true`: the source cells left as air after the copy) · `skipAir` (optional; `true`: air in the source writes nothing) |

- **One grid.** Source and destination are cells of the one grid the command names (`grid`: the world's, or a
  structure's own). A copy between grids, worlds or sessions is not a command: nothing is stored for one (no
  clipboard; the editor holds the box, an agent sends it).
- **Canonical form.** The defaults (`turn` 0, no `mirror`, `move` and `skipAir` false) are left out, so one copy has
  one payload. Refused (`invalid_args`): a box whose max is below its min, a source or a destination past the world's
  cell bounds (§2.1), a turn outside 0–3, a mirror other than `x` or `z`, an unknown field.
- **Index arithmetic, deterministic.** A quarter turn is counter-clockwise seen from above (+y up; the sense of a
  positive yaw, and block layers' copy): a source cell at offset (x, z) of a box W cells along x lands at (z, W − 1 − x),
  and the box's x and z extents swap; `turn` applies it that many times. The mirror is then taken in the turned box,
  across its middle on x (x → W′ − 1 − x) or on z. Rows are never turned: y stays y. `to` plus the turned box's
  extents is the destination box. A cell's voxel is copied whole (the value has no orientation, §2.2). Only integer
  +, − and × are used.
- **Read before write.** Every source cell is read before the first write, so boxes that overlap (a move by a few
  cells) are exact. Each destination cell takes its source cell's value; with `skipAir` a source air cell writes
  nothing; with `move` every source cell the destination does not write is left air (a destination cell over the
  source whose source is air and skipped is left air too, as block layers' move clears first).
- **Authored cells only.** The copy reads and writes the grid's own cells. The prop overlay (P3) is a function of the
  stamped objects' records and is neither copied nor written; large plants (P6) are their dressing's. A water or fog
  body whose box or reach the copy's written cells meet follows it in the same step, as for any stroke.
- **Work bound.** The chunks counted (§3.3, `over_budget`) and that must be loaded are the union of the source box's
  chunks and the destination box's, not the box round both: a copy 4 km away touches two sets of chunks. Each set is
  bounded by the box's own chunk count.
- **Answers.** `box` (`editBounds`) is the cells it can change: the destination's, and with `move` the box round the
  destination and the source. A moving copy also answers `boxes`, the two apart (`editBoxes`; not stored), which the
  bodies' and the plants' follow-ups read instead of the box round them.
- **Undo** is per chunk as every stroke (§3.4): each changed chunk's delta or before-image, whichever is smaller.

#### Stroke command v5: the water table's preview (W3b, owner 2026-11-30 with plan 49 §4; `edit-command.ts`)

An add-only step: `v: 5` reads every kind of v4 unchanged and adds one optional field to the strokes that can open
ground. **A `v: 2`, `3` or `4` command is read exactly as before and stays what it is** (each refuses the field as an
unknown one). A build writes 5 (`VOXEL_EDIT_VERSION`) and reads 2–5; nothing stored holds a command, so there is no
upgrade step.

| kind | Field added |
|---|---|
| `brush`, `fill`, `stamp`, `dig`, `copy` | `waterTable` (optional; `true`: the stroke was made with the world's water-table preview on, so ground it opens below the table's level fills from it, W3b; `false` and absent mean off and are left out canonically) |

- Refused (`invalid_args`): on a `set` or a `flood` (neither opens ground as a stroke), a value that is not a boolean,
  and on any version before 5.
- No behaviour yet: a stroke carrying it is applied exactly as the same stroke without it; the seep that fills what it
  opens is the settle's (49a.4). Undo, budget and answers are v4's.

#### Stroke command v6: a smooth's and a flatten's strength (X4, owner 2026-12-02 with plan 49f §3; `edit-command.ts`)

An add-only step: `v: 6` reads every kind of v5 unchanged and adds one optional field to two brush modes. **A `v: 2` to
`5` command is read exactly as before and stays what it is** (each refuses the field as an unknown one). A build writes
6 (`VOXEL_EDIT_VERSION`) and reads 2–6; nothing stored holds a command, so there is no upgrade step.

| kind | Field added |
|---|---|
| `brush` with `mode` `smooth` or `flatten` | `strength` (optional, 0 … 1; absent: 1, the stroke as before): each column's (a gas smooth: each cell's) weight is the brush's weight there times the strength, so the surface moves that share of the way to its target. A strength of 1 is left out canonically, so such a stroke is the v5 stroke, cell for cell |

- Refused (`invalid_args`): on any other mode, a value outside 0 … 1 or not a number, and on any version before 6.
- A strength of 0 is a valid stroke that moves nothing: refused as every stroke that changes no voxel (`no_change`).
  Undo, budget and answers are v5's.

#### Stroke command v7: a paint leaves liquids and gases (fix batch 1, 2026-12-11; `edit-command.ts`, `edit-apply.ts`)

An add-only step: `v: 7` reads every kind of v6 unchanged, except that a `paint` (a `brush`, `fill` or `stamp` with
`mode` `paint`) leaves every cell whose role is a medium (the role traits table's `isMediumRole`: a liquid or a gas)
as it is, and may name one field. **A `v: 2` to `6` command is read exactly as before and stays what it is** (a paint
there changes every cell that is not air; each refuses the field as an unknown one). A build writes 7 and reads 2–7.

| kind | Field added |
|---|---|
| `brush`, `fill`, `stamp` with `mode` `paint` | `only` (optional, 1 … 64 material ids 1 … 4095, canonically ascending, each once): the paint changes just the cells (not air) whose material is listed, a liquid's or a gas's among them; absent, every cell but a medium's |

- Refused (`invalid_args`): on any other mode, an empty or longer list, an id out of range, and on any version before 7.

#### Stroke command v8: a stroke's layer (L8, owner 2026-12-11 with plan 56 §4; `edit-command.ts`)

Version 8 adds to version 7 and changes nothing of it: an optional `layer`, the u32 id of the world's layer the stroke
lands on (absent: the world's edit layer; §3.12). A structure grid's stroke naming one is refused (`/layer`); a
version 2–7 command naming one is refused as an unknown field. Versions 2–7 are read as before and stay what they are.

### 3.4 Undo record v3 (`undo-store.ts`; magic `TLVU`) and budget

An undo record holds, for every chunk the command changed, what that chunk was before. It holds whichever of two
forms is smaller:
- a **cell delta**: the changed cells' old voxels, at 6 bytes a cell;
- the chunk's whole **before-image**: its canonical codec bytes. An absent chunk costs 0 bytes and a uniform one 13.

An image is encoded only once the delta outgrows the smallest image, which is 4 KB at 32³.

- **Redo** re-applies the command. It is deterministic and works last-in, first-out.
- **The undo step is a new revision** (the command model's inverse), never a rewind.

**Cell delta bytes** (`cell-delta.ts`): n × u16 local cells (ascending), then n × u32 voxel values (0 for air;
value form 2, shape inside). Writing all cells, then all values lets the compressor find runs. The reader refuses a
value the format does not hold (§2.2).

| Offset | Bytes | Field |
|---|---|---|
| 0 | 4 | magic `TLVU` |
| 4 | 1 | version = 3 (2 read as before) |
| 5 | 1 | chunk edge |
| 6 | 1 | chunk codec version |
| 7 | 1 | record value form of its deltas (§2.2; 2) |
| 8 | 4 | chunk count |
| 12 | … | per entry: u32 grid, i16 cx, i16 cy, i16 cz, u8 kind (0 delta, 1 image, 2 absent, 3 column tile), u32 length, payload |
| end − 4 | 4 | CRC-32 of everything before it |

**Kind 3, a column tile (v3, L9):** a layer's column tile as it was before a column stroke: `grid` holds the layer id,
`cx` and `cz` the tile's chunk column, `cy` the layer's grid (0 its channels, 1 its mask), the payload the tile on its
own (`encodeColumnTile`: u8 form 1 uniform or 2 samples, u8 channel count, four type bytes, u8 samples a side, u8 0,
then the values or the samples as `TLVC` stores them; none: the tile was absent). A column stroke's undo is these
tiles, counted by bytes against the budget like any record, with no chunk cap of its own.

- **Budget.** `UNDO_MEMORY_BUDGET_BYTES` = 64 MiB **per open world** (the backend keeps one undo store for each
  world it has open, so a process with several open worlds holds up to 64 MiB for each), a memory budget with no
  step count (R7). Beyond it, the oldest records spill to an `UndoSpill`: files in the backend, IndexedDB in a
  browser. The IndexedDB spill is not built yet. One command's worst-case record must fit it too (§3.3, work bound).
- **Ordering.** Calls run in order, so a put during a spill write cannot spill a record twice.

**Measured (45.4, draft v1 bytes):** 22 B for one voxel, 95–103 B for a 1 m dab, 1.5–1.6 KB for a 4 m dab, 45–60 KB
for a 16 m fill. 64 MiB holds about 43 k 4 m dabs, or 1.1–1.5 k 16 m fills. v2 deltas are 6 bytes a cell instead of
7, so delta records shrink by a seventh; image records by the codec v2 change (plan **45.10a value v2**).

### 3.5 Save file v2 (`save-file.ts`; magic `TLVS`) and structure overrides v2 (`structure-overrides.ts`; magic `TLVO`)

**Save:**
- **Edits only (R59).** A save holds only the chunks that differ from the shipped world. A chunk changed and then
  changed back has no entry.
- **Saved fields (§2.3).** An entry holds the chunk as the game keeps it: the fields the game marks saved (default
  all but wetness) from the runtime value, the rest from the base (`saveChunkOf(…, saved)`, `persistedCells`). A
  change of unsaved fields alone (rain) makes no entry.
- **The player's cells, always.** Every entry records which cells the player changed: a cell delta lists them; a
  whole-chunk entry (the chunk as it is now: an image, one voxel, or all air) carries a **changed-cell mask** beside
  it. The writer keeps whichever payload is smaller (the delta on a tie); the choice never changes what loading
  does.
- **Base hash (R60).** Each entry carries a **base hash**: the first 16 bytes of the SHA-256 of the shipped chunk's
  content in the **base form**. An all-air base hashes as no bytes.
- **The base form is frozen: the chunk codec version 2 canonical bytes of the content** (§3.1, header included),
  whatever codec version the chunk is stored in (`BASE_FORM_CODEC_VERSION` = 2; it moved from 1 with the value v2,
  before any save existed). Bytes already of version 2 are
  hashed as they are (the world decoder accepts only canonical bytes, so they are the one byte string of their
  content); bytes of any other version are decoded and written in the base form first (`baseContentHash`). A later
  codec keeps a version 2 writer for this. So neither recompressing a world nor a codec upgrade looks like a changed
  world. If a later value holds content version 2 cannot write (a field in the reserved bits, §2.2), the base form
  gains an extension then; such content was never the base of an older save, so no older hash can match it wrongly. Tested
  with a frozen hash of a fixed chunk, the same content through a test-only older codec version, and through a
  test-only newer layout read back to its content.

**Header (44 bytes):**

| Offset | Bytes | Field |
|---|---|---|
| 0 | 4 | magic `TLVS` |
| 4 | 1 | save version = 2 (the draft version 1 is refused) |
| 5 | 1 | chunk edge |
| 6 | 1 | chunk codec version (up to this build's; older images are lifted when decoded) |
| 7 | 1 | compressor: 0 none, 1 zstd (the whole body is one stream) |
| 8 | 1 | record value form of its deltas and uniform payloads (§2.2; 2) |
| 9 | 3 | reserved, 0 |
| 12 | 16 | world id |
| 28 | 4 | entry count |
| 32 | 4 | body length as stored |
| 36 | 4 | CRC-32 of the body as stored |
| 40 | 4 | CRC-32 of bytes 0–39 |

**Body entries** (after decompression), sorted by grid id, then chunk key. Each has a 31-byte header:
- u32 grid;
- i16 cx, i16 cy, i16 cz;
- the 16-byte base hash;
- u8 kind: 0 delta, 1 image, 2 uniform, 3 air;
- u32 payload length;

then the payload:
- delta: the cell delta bytes (§3.4), holding the changed cells' values *now*;
- image, uniform, air: first the changed-cell mask, cells per chunk ÷ 8 bytes (4,096 at 32³; cell i is bit i mod 8
  of byte ⌊i / 8⌋; at least one bit set), then:
  - image: canonical codec bytes (a uniform body is refused here);
  - uniform: a u32 voxel value, never 0;
  - air: nothing.

The bytes are canonical: equal saves give equal bytes.

**Save rules:**
- **World (R5).** A save belongs to one world: `readSave` and `applySave` take the world's id and refuse a save made
  for another before anything is written.
- **Versions (R3).** A version newer than this build is refused. An older version is lifted through `SAVE_UPGRADES`:
  append-only steps on the decoded save, from `SAVE_FIRST_VERSION` = 2 (the draft v1 is refused). v2 has no steps;
  the mechanism is tested with a test step.
- **Base mismatch (R60).** When the base hash differs from the shipped chunk's, the mismatch is reported, and the
  game chooses per chunk:
  - `save`: the player's cells land on the new base, cell by cell (a delta's cells, or the masked cells of a
    whole-chunk entry); every cell the player did not change is the new base's. Tested: a player digs a 16-cell
    cube (a whole-chunk entry), the re-export moves a wall into that chunk through the hole's edge; with `save` the
    wall stands where the player did not dig, the hole stays, every other cell is the new base.
  - `base`: the entry is dropped.

  On a matching base a whole-chunk entry is written whole (the same result). The worker job's `apply-save` can also
  `report` without applying anything.

**Measured (45.4, then 45.8a; draft v1 bytes, v2 in plan **45.10a value v2**):** after 1,000 mixed strokes, saves are 497 KB (hilly), 303 KB (town) and
493 KB (caves): +7–18 % over the 452 / 256 / 461 KB of saves without the changed cells (45.7d). With every entry a
delta instead (the other encoding that keeps the changed cells) the same saves are 801 / 682 / 773 KB, so the
smaller of the two stays. Writing takes 8–11 ms, reading 14–19 ms. The base hash costs 61–69 µs a chunk when the
bytes are already in the base form (as every chunk is today; 60–82 µs before) and 309–343 µs through a decode
(what a later codec pays), in plain JavaScript (plan **45.8a review fixes**).

**Structure overrides (entry F3, owner 2026-11-20: "Everything as proposed is fine"; used from 47a.3).** These are a
structure's hand edits over the voxels it generates: a cell, the generated voxel it replaced, the voxel it holds. They
are authoring data kept beside the structure's grid, never in its region files or in exports (R33, R35): the file
`voxels/<world>/grid-<id>/overrides.tlvo`, written in the same staged write as the grid's region files (47a.4). Hand
edits are captured as they are made: after an edit, a touched chunk's overrides are the cells where the grid differs
from what the generator makes there (`captureOverrides`), so an edit that puts a cell back drops its override. The
structure record keeps the generator's version that last wrote the voxels (F1 `generator`; `BUILDING_GENERATOR_VERSION`),
so a newer engine regenerates every older structure in one step (R34, `regenerateAll`).

| Offset | Bytes | Field |
|---|---|---|
| 0 | 4 | magic `TLVO` |
| 4 | 1 | version = 2 (the draft version 1 is refused) |
| 5 | 1 | chunk edge |
| 6 | 1 | record value form of its values (§2.2; 2) |
| 7 | 1 | reserved, 0 |
| 8 | 4 | grid id |
| 12 | 4 | chunk count |
| 16 | … | per chunk, in key order: i16 cx, i16 cy, i16 cz, u32 n, then n × u16 cells (ascending), n × u32 base values, n × u32 values (10 B a cell) |
| end − 4 | 4 | CRC-32 |

**Fit rule after regenerating (R33, R34).** For each override, compare it with what the generator now makes:
- **absorbed:** the generator now makes the override's voxel itself. The override is dropped.
- **kept:** the newly generated voxel is the same kind as the override's base (both air, or both solid with the same
  role). The override is written, and its base becomes the newly generated voxel.
- **misfit:** anything else. It is reported and not written.

First tested on a test room grown from 6 to 8 m; on the building generator (47a.3) in the cases a designer meets
(`structures/fit-rule.test.ts`; what it gives in each, and the cases a designer may call wrong, are in
`plan-phase-47a.md` §8a "47a.3"). The rule is unchanged.

**Overrides versions.** Overrides live as long as the project, so they upgrade like saves: a newer version is
refused, and `OVERRIDE_UPGRADES` holds append-only steps on decoded overrides from `OVERRIDE_FIRST_VERSION` = 2
(empty and frozen at v2; tested with a test-only step). The reader refuses values the format does not hold.

**What a world-grid structure replaced (entry F5, owner 2026-11-20: "Everything as proposed is fine"; used from
47a.11).** A road in the world grid overwrites ground. To move the road and get the ground back, the structure
keeps, for every cell it wrote, the voxel that was there and the voxel it wrote: the same `TLVO` layout as the
overrides above with its two values read as "before" (the base values) and "written" (the values), grid id 0, in
`voxels/<world>/structures/<object id>.tlvo`, written in the same staged write as the world's region files and
absent while the structure writes nothing. Moving the spline puts "before" back wherever the cell still holds what
was written (a cell someone edited since is left alone and reported), then writes the new course. Authoring data:
never exported. Size: 10 bytes a cell written, before compression (a 1 km road 6 m wide and 2 m deep is about 96,000
cells: under 1 MB). This record is what makes a spline a *regenerated* structure and not a one-way stamp. As built
(`structures/world-writer.ts`, workspace `voxel-spline-writes.ts`): a cell that only went between air and liquid
since it was written counts as still written (water is the bodies' and the rivers' to move); a hand edit where the
new course writes again is an override over what was written, kept or reported by the fit rule above
(`reapplyOverrides`, unchanged); a chunk whose record comes out the same is not rewritten. The spline's `voxels`
section (`{ kind: road | path | river, material, bed?: { material, depth }, shoulder?: { width, slope }, clear? }`)
is on the `spline` component (project schema, add-only within 8); the world it writes into is its scene's one voxel
world (nothing more is stored).

### 3.6 Streaming and job contract v1 (`stream-job.ts`, `apron.ts`, `dirty-tracker.ts`, `job-queue.ts`, `worker-pool.ts`, `stream-ring.ts`, `voxel-streamer.ts`, `floating-origin.ts`)

**Messages.**
- A request is `{v: 1, id, kind, input}`.
- A reply is `{v, id, ok: true, output, workerUs}` or `{v, id, ok: false, code, message, workerUs}`.
- Error codes: `version`, `unknown_kind`, `refused`, `failed`.
- A worker refuses any other `v`.
- A reply to an id that is no longer live (cancelled, timed out, its chunk unloaded) is ignored. The tracker refuses
  such a result as `expired`, `superseded` or `unknown_job`.

**Job kinds:**

| Kind | Input → output |
|---|---|
| `load` | stored chunk bytes (`{stored, raw}` or `{uniform}`), optional hash → the chunk payload, its base hash, decompress and decode µs |
| `apply-save` | the base chunk (stored or null), expected hash, save content as its kind and payload bytes (§3.5), `onMismatch` (`save` / `base` / `report`) → the payload now, mismatch, applied, the base hash now |
| `edit` | a canonical command, copies of every chunk it can touch, its stamps (hash recomputed in the worker) → the changed chunks, cell count, the undo record (`TLVU` bytes), the fields that changed (§2.2) |
| `derive` | the chunk payload, radius R, an apron R deep, optional assembly rules {id, version, radius}, optional `parts` (default all), optional `sections` {edge 8 / 16 / 32, ids} → derived data (§3.7), or the exposure placeholder when no rules are named; `parts` = shader alone: the chunk's shader data from the chunk and an apron of the shader border (R = `SHADER_BORDER_CELLS`, 1), no assembly evaluation; with `sections`, one result a named section (`SectionResult`: id, hash, derived data or shader data, evaluate / mesh / consumer µs) |

**Sections (owner 2026-11-02, R107; 45.10c).** 32³ stays the storage chunk; what a derive job builds is a
**section** of 8, 16 or 32 cells inside it (`sectionGrid`, `VoxelStreamerOptions.sectionEdge`; default
`DEFAULT_SECTION_EDGE` **16** with assembly rules whose radius fits a section, else the chunk edge; chosen by the
blast measurements, plan **45.10c**).
- *Ids.* Section id = (sx · n + sz) · n + sy with n = 32 / S (the cells' x, z, y order); section keys and bounds use
  the chunk key math on the section grid (`CellGrid`).
- *Job input.* A job names some sections of one chunk and carries the chunk's payload and the chunk's apron (R
  deep, exactly as for a whole-chunk derive). The worker fills the chunk's neighbourhood once, cuts each section's
  own neighbourhood (its cells and the same pad) out of it and derives that as a cube of edge S. A 32³ section is
  the chunk's derive, byte for byte. An edit touching fewer chunks than there are workers splits each chunk's
  sections over the pool; otherwise, and for loads, one job a chunk.
- *Results* are per section: positions, boxes, instances and nav cells are relative to the section's corner, the
  shader data covers the section plus its 1-cell border (side S + 2). `deriveSectionFromStore` derives a section
  in-thread from `voxelAt` reads alone, the oracle the workers' results are tested against (`stream.test.ts`).
- *Staleness* is per section: each section has an input stamp that moves with any change within R of it (an edit,
  a neighbour landing, a refreshed chunk), and a result is kept only while its section's stamp is the one the job
  was sent with; a change elsewhere in the same chunk no longer throws a result away. Chunk stamps still guard
  loads, edits in workers and saves.

**Atomic swap (R107).** Every section one edit makes stale joins the edit's **group** (`edit()` and `refresh()`
return its id). New results of a group are held; the old results — and so the meshes and colliders built from
them — stay until every section of the group has its new result and every chunk a refresh is reading again has
landed. Then all of them are committed in one task and one `swap` event (`SwapReport`: groups, sections, jobs,
worker µs, main-thread ms, mesher µs per section, ms from the edit) closes the group, so a renderer and a physics
world replace them between the same two frames: no frame shows part of an edit. An edit meeting a group still
open merges into it (both swap together). A section that cannot be derived now (a neighbour chunk unknown) or
whose job is refused leaves the group; a chunk unloaded takes its sections out. **Reads see an edit at once:**
`voxelAt` reads the overlay, which the edit wrote before anything is rebuilt (the local path, §2.3); on the editor's
command path the store changes when the refreshed chunk lands, before the swap. An edit's jobs are sent in the
same call (an edit lane budget of 8 ms main thread, `editDeriveMsPerUpdate`), not at the next update.

**Per-chunk join (D440, `chunk-join.ts`).** Derive work stays per section; what is drawn is per storage chunk. The
`swap` report also names the storage chunks it replaces (`chunks`), and every chunk whose sections took new results
in one task (a swap, or one job's answer while streaming) gets one `chunk` event (`shaderOnly` when only shader data
changed) just before the `swap`. `joinedChunk(cx, cy, cz)` then joins the sections' newest results on the drawing
thread: one ground and one base surface (section buffers concatenated, positions moved to the chunk's corner by whole
cell steps, indices offset; vertices on faces between sections not welded, so the ground's triangles equal a
whole-chunk derive's with 1–6 % more vertices; the base merges faces inside each section only, so its triangles
differ from a whole-chunk derive's while covering the same faces once each with no T-junction, v6), one instance list, and one shader grid of side 34 whose bytes equal the
whole-chunk derive's (`encodeShader`). Nothing is kept: the join is rebuilt from the section results when asked.
Measured (Node, 16³, plan-46a 46a.5a): 0.28–0.31 ms p50 / 0.59–0.69 ms p95 a drawn chunk, nine tenths of it the grid.
The join also says where the surfaces of the chunk's materials lie (`JoinedDraw.boxes`, D2892, `surface-boxes.ts`): of
every material and eighth of the chunk that has one, the box of its cells with an open cell among the 26 round them, 8
bytes each (the material's place in the list, first cell, one past the last). The grid's border cells count as the
chunk's own beside them, for a ground that ends where the next chunk begins is drawn by that one. One pass over the
grid's cells tells the open ones (`openRows`), for the boxes and for the near light's key (`nearLightGridKey`) alike:
about 0.1 ms a chunk for both (4 cores, Node), less than the key alone cost before.

**What a new result changed (D2841, `derived-changes.ts`).** An edit makes every section within the rules' reach of its
cells stale and a stale section is derived whole, but most of what comes out is what was there: rubble that settles
moves a few vertices of the ground beside walls of tens of thousands. So a result is compared with the one it replaces,
array by array (`changedParts`), and the `chunk` event says beside `parts` (what was derived again) what came out
otherwise: `changed` (DERIVED_PART bits, with `MESH_CHANGED`'s for the ground, the base and the pieces), `within` (the
box of cells everything that changed lies in: the edited cells grown by the rules' reach, cut to each section and one
cell beside it) and `surfaces` (the sections whose ground or base is another one). What follows a chunk goes by
`changed`: bodies by the collision, the open regions and the walk graph by the navigation, seams and the draw by the
mesh. A first result, and one wanted for more than cells (other rules, other pieces), counts as changed in every part.

**Lanes.** `edit` before `near` before `far` before `mip` (the chunk tree's nodes, built from level 0, so they never
hold it back); within a lane by distance², then by arrival. The queue is an indexed
heap with back-pressure: `maxQueued`, `room()`, and `queue_full` when full.

**Staleness (R67).** Ids and input stamps come from the `DirtyTracker`, from one counter that never repeats.
- A chunk's input stamp moves when it is edited or (re)loaded; a derive section's own stamp moves when anything
  within R of it changes and the change feeds geometry (a material or wetness change: within the shader border,
  and only the shader data is rebuilt, §2.2).
- A job snapshots the stamps of every chunk it reads. Its result is accepted only while all of them still match and
  the job has not expired.
- **Saves are jobs too:**
  - one live save job per file;
  - a save commits only the versions it snapshotted;
  - an expired job's late commit is refused;
  - a chunk that is dirty or held by a live save is never unloaded or evicted.

**Aprons (R69).** A job sees its chunk's neighbours as 26 thin strips, R cells deep:
- 6 face slabs, 12 edge bars and 8 corner cubes;
- strips ordered by their bands (x, z, y), each band 0 below the chunk, 1 inside, 2 above, skipping the centre.

Each strip is either one voxel value (its neighbour is absent or uniform), or its cells as u32 values (shape
inside), in x, z, y order.
- **R is a parameter of every job,** 0 ≤ R ≤ 32. It is never a constant.
- `dependentChunks(box, R)` names every chunk within R of an edit: 8 at a corner, 27 for a box over a chunk.
- Measured at R = 2 (45.5a, draft v1 with a shape byte beside each value): 13 KB median, 57 KB p95 a job, against
  69 KB for a dense apron. v2 strips are 4 bytes a stored cell instead of 5.

**Residency (R64, R7).**
- **The ring** (`DEFAULT_STREAM_RING`, in cells; a default only, every world sets its own, 46c.16a):
  - load 384 horizontally and 192 above and below (192 m / 96 m);
  - unload past 448 / 256 (224 m / 128 m), which gives hysteresis;
  - the near lane within 192 (96 m; a work-queue split, kept for any ring no wider than its load radius).
- **Rings configurable (owner 2026-11-05; 46c.16a; no stored format change).** Every distance (load, collision,
  level 0 = the detail-piece ring, level 1) is the `voxelWorld` component's (project schema 8, add-only optional
  `quality` map per quality level id: `scale` or own distances, canonicalized field by field), scaled by the quality
  level (`voxelRings`, else its tier's `VOXEL_RING_SCALES`: √(tier budget / medium budget), low 0.71, medium 1, high 1.41),
  with the tier's stream budget; changed at runtime by scripts (`ctx.voxels.setRings`) and by the reported quality
  level, applied without a reload: `VoxelStreamer.setRing` re-plans the load ring and the mip rings (`mipRingsFor`:
  each kept level to the load radius), `StreamLod.setRings` chooses again (one swap), `CollisionRing.setBounds`.
- **One byte budget per tier** (`VOXEL_STREAM_BUDGET_BYTES`): low 256 MiB, medium 512 MiB, high 1 GiB, the world's
  at its quality level's tier (the host's, else low, until the page reports one). It counts:
  - the store's arrays;
  - the runtime overlay's arrays (§2.3; counted, never evicted);
  - 96 B of bookkeeping per resident chunk, air included;
  - every derived part registered per chunk;
  - the chunk tree's nodes (`bytes.mips`: node cells, derived results, 96 B each, the seams, and the page's GPU
    bytes of every node and seam it draws, reported back as one sum after each batch), which leave with their chunks;
  - the open region tables;
  - each chunk body's physics cost (its `collision` part: the physics heap's estimate for its shape plus the
    geometry kept for re-bases, D434).
- **The collision ring** (`DEFAULT_COLLISION_RING`, `collision-ring.ts`): resident chunks have physics bodies only
  while their box is within 96 cells horizontally and 48 vertically of a focus (48 m / 24 m), kept to 16 cells (8 m)
  past that; the stream ring around it is only drawn. Not a format.
- **Over budget:** clean chunks are evicted farthest first (ties: least recently wanted) down to 95 % of the
  budget. Loading stops short of the nearest evicted distance until the total is below 85 %.
- **Main thread:** apron building is capped at 2 ms an update.
- **Workers keep no world state.**
  - Settings: pool size, queue bound and timeouts. The bench used 4 workers, 256 queued, a 5 s timeout, and a hung
    worker replaced after 4 × the timeout.
  - Engine default for the pool size (built in 46a, `defaultVoxelWorkers`; one pool a world wherever it streams):
    `min(4, hardwareConcurrency − 2)`, at least 1.

**Floating origin (R62, R63).**
- **When:** the origin re-bases when the focus is more than 1,000 m from it on any axis.
- **Where to:** the focus, snapped to the grid's chunk edge (`FloatingOrigin` takes the grid; 32 cells, 16 m, at
  32³), so chunk-local data keeps whole offsets at any edge.
- **Who is told:** listeners run inside `update`, before the frame uses any position, and subtract the shift from
  every 32-bit position.

  Measured: < 0.1 mm error at 9.9 km and ±2 km relative to the origin, against 0.49 mm in absolute float32
  positions.

**Export delivery (R66).**
- `RegionChunkSource` reads chunks through any byte source: a file, `fetch` with Range, or the export's content
  closure.
- It keeps a bounded number of open tables and coalesces ranges per region.
- It is given the world id and grid id, and checks every file it opens against them and the tile its name gives
  (§3.2): a file of another world or grid reports its chunks damaged.
- Which files exist is the world's to say (§3.2 manifest): a region the world does not list reads as all air; a
  listed file that is gone or fails to open reports its chunks as damaged.
- As built (46a.11, no format change): an export ships each named world's listed region files whole (about 4–6 MB
  per km² for the test world), as content files checked by digest when read, with no backend and no range reads; an
  export is refused if a named world is missing or has a missing or damaged region file.

**Across grids, as built in 47a (review M7's gap closed without a format change).** A world holds the world grid
and its structure grids (§3.2, manifest format 3); each grid is streamed, derived and collided in its own frame, and
no job reads another grid's cells. What 47a builds, all derived and never stored:
- **Keys:** every job's chunk, the tracker's dirty chunks and input stamps carry the grid id beside the chunk (the
  grids' streamers share their world's pool, job ids and tracker), so two grids' jobs on the same chunk coordinates
  stay apart (tested). The job message's version is unchanged: stream job 1 already named the grid.
- **No cross-grid apron.** A derive reads its own grid's chunk and apron only: a structure never reads the world's
  voxels to derive, the world never reads a structure's; a structure's pieces end where its own cells end (they cap
  against its own air, not against the ground or another grid). The planned read-only occupancy strips of other grids
  were not needed and are not built.
- **Where grids meet** (each made again from the side that changed):
  - *light, sun heights and rooms*: a grid's resident cells are stamped into the world grid's cells where it stands
    (`structure-stamp.ts`, the share rule), held in the world's prop channel beside the props; the world's light stop,
    open regions (rooms, portals, sky heights) and mip stops read the stamp. A grid's chunk arriving, leaving or being
    edited (`ctx.voxels`) reads its stamp again; the world chunks it covered and now covers are recombined, and their
    walk blocks go to the page again (the light volume restarts what they reach);
  - *paths*: each grid keeps a walk graph in its own frame; links join its standable cells to the world's a step
    away (`walk-graph-links.ts`), made again when a chunk on either side is made again; the world's walker is blocked
    by the stamp;
  - *the far field*: the far build reads a world's placed grids resampled into its cells (`grid-resample.ts`); the
    backend builds again the world chunks a structure left and entered when a command moves, makes, changes or
    deletes it;
  - *rays* (`ctx.voxels.raycast`, the editor's pick): the world walked as it is and each grid along the ray walked in
    its own frame (`walkWithGrids`; the grids filed by 16 m tiles, `GridWalkIndex`, so a ray tests the boxes on its
    way); a light ray reads the world's props without the grids' stamps.
- **Invalidation:** an edit in the world grid makes stale what is within R of it in the world grid only (its stamp
  classes, links and the far chunks under it follow from the world's own events); an edit in a grid makes stale what
  is within R of it in that grid, then its stamp and links are made again from its new cells; a structure moved or
  turned (its object's transform: the grid's place) changes no voxel and no derived part of the grid: its draws,
  stamp, links, collision body and far chunks are placed or made again from the same cells. Play and exports read
  the places when the world opens; the editor's Scene view follows them live.
- **Staleness:** a result is accepted only while the stamps of the chunks it read in its own grid still match; a
  stamp, a link or a far chunk is a function of both sides' current cells, made again whenever either side's chunk
  changes, never stored.

**Measured:**
- **Node, 45.5a:** 87–173 stored chunks/s decoded; worker jobs 0.66 ms median.
- **Chrome, 45.5b:** frame p95 16.67 ms at 40 and 80 m/s on both renderers; `update()` p95 2.3–2.4 ms; ring 9–10 MB.
- **The miss:** D432, at +40 ms latency.

### 3.7 Derived data v22 — never committed, never saved (`assembly.ts`, `terrain-rules.ts`, `kit-rules.ts`, `kit-case-catalogue.ts`, `edge-cases.ts`, `case-forms.ts`, `piece-table.ts`, `piece-placement.ts`, `derived-data.ts`, `derive-pieces.ts`, `derived-mesh.ts`, `terrain-mesher.ts`, `roof-mesher.ts`, `base-surface.ts`, `derived-shader.ts`, `derive-assembly.ts`, `voxel-mips.ts`, `mip-derive.ts`, `lod-seam.ts`, `lod-select.ts`, `stream-mips.ts`, `stream-seams.ts`, `stream-lod.ts`, `ground-heightfield.ts`, `prop-coverage.ts`; the surface shader: three-adapter `voxel-surface.ts`, `voxel-surface-projection.ts`)

Everything in this section is rebuilt from the voxels, in workers, by the `derive` job. **None of it goes into a
region file, a save, git or an export (R54, R95).** `encodeDerived` gives canonical bytes, but only to compare and
hash results; they are never stored.

**Assembly evaluation contract (Q-b, R75).**
- A derive job gathers its chunk and its apron into one padded block of side E + 2·pad, where
  pad = rules.radius + `CONSUMER_REACH` (1).
- A pluggable rule set `AssemblyRuleSet {id, version, radius, resolve}` resolves every cell of the chunk, plus a
  one-cell margin, into a class byte:
  - bits 0–3: the class: 0 empty, 1 wall, 2 ground, 3 beam, 4 rail, 5 liquid;
  - bit 4: the feature runs along x;
  - bit 5: the feature runs along z;
  - both bits set: a post.
- Classes live only inside the job.
- A rule set may add a **case pass** (`resolveCases`, optional): the detail case of every cell of the same box, a
  u16 a cell beside the class byte (case index × 8 + fold transform, `NO_CASE` 0xffff for a cell with none;
  `kit-cases.ts`). Cases, like classes, live only inside the job: they are never stored, transferred or encoded,
  and no world format changes for them. `evaluateCases` runs it (a set without one gives no cell a case).
- **Placeholder rules v2** (`placeholder`, version 2, R = 2) read only the role (§2.2): beams, rails and posts are
  read from the built roles (wall, floor, foundation, stair, pillar), roof is a wall, an opening is open and empty,
  everything else built is a wall. Version 1 read the draft category (construction, roof). Since derived 22 every
  consumer draws a beam or rail class as a plain voxel (beams and banisters left the voxel phases, owner
  2026-11-05/06); the classes stay only as the placeholder's output.
- **Radius conformance (every rule set).** A rule set's `radius` is its own claim, and a rule reading further would
  read past the job's apron (air, or another row's cells) with no error. `ruleRadiusMismatches(store, rules,
  chunks)` evaluates each chunk with the job's pad (R + 1) and with 3 cells more and lists every cell the
  consumers read that differs. A test runs it for every registered rule set (`registeredAssemblyRules`) on random
  worlds at both chunk edges (with every detail role dabbed in), comparing each cell's class **and case**; the kit
  rules pass it. A rule (or a case pass) reading 3 cells while declaring 2 is caught (tested), a mismatch naming its
  `part` (`class` or `case`).

**Consumer tables (v11, `case-forms.ts`).** One evaluation feeds every consumer. Each cell the consumers read gets a
**form** in the job (a byte, never stored): its case's declared coarse **shape** and **base** where it has a case
(the catalogue declares them per case, R77: never read from a piece mesh, so a kit cannot change gameplay shapes and
every kit of a material type collides the same), else the form its class stands for (wall, beam, rail → box, a plain
voxel since derived 22; empty, liquid → none). Shapes are one box in 1/16 cell in the case's own orientation (front +z,
run x, up +y), turned by the case's transform: `box` 0–16³; `panel` a thin upright sheet along the run (z 6–10);
`bar` a horizontal member along the run (y, z 3–13); `post` a thin upright bar (x, z 6–10); `none`. Bases: `keep`
(the base surface draws the cell: shape box, or none) and `suppress` (nothing drawn, the cell hides no neighbour's
face: a piece replaces it; a level without pieces draws it as a body). A catalogue pairing them otherwise is refused
(`caseFormProblem`). Every case of the edge catalogue (v2) is keep/box; no case uses `panel`, `bar` or `post` since
the beam and banister cases left it (derived 22). (The superseded draft's `slab` shape and `reshape` base, used only by its
soffit, went with it in the 46c revision R3c; no derived byte of the world's rule set changed.)

| Form | Render solid | Collision | Nav blocks / stands on | Light coverage |
|---|---|---|---|---|
| box (walls, floors, roofs …) | yes | full box (merged) | yes / yes | 255 |
| panel (no case since 22) | no (piece) | its box | yes / no | 64 |
| bar (no case since 22) | no (piece) | its box | yes / no | 100 |
| post (no case since 22) | no (piece) | its box | yes / no | 16 |
| none (air, liquid, openings) | no | none (liquid: 49) | no / no | 0 |
| ground (terrain, by class) | density ≥ 128 | the ground surface: heightfield patches where it is a lattice, else triangles (level 0 only) | density ≥ 128 | its density |

Light coverage is the shape's share of the cell (`LIGHT_COVERAGE`); a cell supports standing when its shape covers
its whole top face. A uniform body region (one class and shape over the chunk and its margin) takes the short path
only when every cell's form is the box once its case is resolved (a margin cell's case may read open cells past the
region).

**Outputs per chunk.** A result records `v` (derived format version 22, `DERIVED_FORMAT_VERSION`), its rules {id, version, radius} and its
edge. Only the shader data reads a voxel's material or wetness; every other output is a function of role and
shape (v3, 45.10b: v2's material table and the material slots of vertices, instances and boxes are gone).
- **occupancy (R82):**
  - a chunk flag: 0 empty, 1 solid, 2 mixed;
  - 2 bits per 4³ brick, four bricks a byte, low bits first, bricks ordered (bx · n + bz) · n + by;
  - a bit a cell (local index) only when the chunk is mixed.
- **light:** one coverage byte when the chunk is uniform. Otherwise:
  - a bit for every fully covering cell;
  - the partial cells as u16 cells plus u8 coverages, in cell order.
- **collision (R105):**
  - boxes as 6 × u16 (min x, y, z, max x, y, z) in 1/16 cell steps from the chunk corner, no material (wall runs
    merge across materials; a physics material, where a game needs one, comes from the cell's shader data entry);
  - full-cell merges first (`fullBoxes` of them), then the partial shapes;
  - the ground surface buffer is the trimesh;
  - `ramps`: the roof planes as a triangle mesh (v15), in place of the plane cells' boxes.
- **nav (R100):**
  - a blocking flag (empty / solid / mixed), and a bit a cell when mixed;
  - the standable cells (free, on a supporting cell) as u16 cells, plus a u8 clearance each: free cells upward up to
    4 (2 m), with bit 0x80 meaning the free run continues into the chunk above.
- **surface buffers:** two per chunk, the projected ground and the modular base (the voxel faces plus the roof
  mesher's planes, v15). The base surface is not emitted under a suppressed base (a damage hole).
- **detail instances:** see below.
- **shader data** (`derived-shader.ts`): the material and wetness grid the surface shader blends from (owner
  2026-11-02: blending in the shader). It covers the chunk and a border of `SHADER_BORDER_CELLS` = 1 cell of its
  neighbours (side 34 at 32³), so a pixel at a chunk face blends with the next chunk's cells from its own grid and
  no seam shows. Cells in grid order `(x · 34 + z) · 34 + y`, grid cell g = chunk cell g − 1. Held as a palette of
  u16 entries `material | wetness << 12 | construction << 15` (air 0; construction: the cell's role is a
  construction role, derived v17) and every cell's entry id packed at the palette's width (0, 1, 2,
  4, 8 or 16 bits, 32 / width ids a u32 word, the last word padded with 0). A grid of one entry stores no ids. It
  reads the chunk and its border only, so a material or wetness change re-derives the shader data within the
  border of the change and nothing else (§2.2 feeds); `encodeShader` (side, width, count, palette, ids) is its
  canonical bytes for hashes.

**Surface vertex, mesh format v2** (stride 12 bytes, `SURFACE_VERTEX_BYTES`; v1 was 20, or 24 past 256 materials a
chunk):

| Offset | Format | Field |
|---|---|---|
| 0 | `uint16x4` | position in 1/1024 cell from one cell below the chunk corner; w: crack strength (low byte, derived v25; since v49 0–253, 254 a broken face of a carved break, 255 a steel bar), owner offset x and z (high byte, 4 bits each; derived v27) |
| 8 | `snorm8x4` | normal; w: 0, or owner offset y (7 bits) over a set bit 0 (derived v27) |

- **Owner offset** (derived v27, owner 2026-11-06 D519: no blend across the wall–roof seam; `derived-mesh.ts`
  `writeSurfaceExtras` / `surfaceOwnerOf`): a face that shows one cell's material alone carries, in quarter cells,
  the offset from each vertex to a point a quarter cell inside that cell (x, z −7 … 7, y −63 … 63); interpolated
  across a triangle it lands every pixel in that cell, so the shader reads it alone (material, wetness) and blends
  nothing. A merged face (derived v28: a roof row, D525) names its row: the offset is 0 along the row, so each pixel
  lands in the row's cell it lies over (pixels exactly on the row's end edges may read the cell past it). The roof
  mesher's polygons name theirs (a plane cell its top, underside and the sides above its underside; a supported
  cell's floor and its sides below its underside the body under it); a body's face whose shader read reaches a plane
  cell (its layer and the one in front, 3 × 3; v27: any face of a body with one among the 26) names the cell a quarter
  cell behind it. Merges never depend on a material. Still no material on a vertex.

- A vertex carries no material and no weight (owner 2026-11-02): the shader finds the materials around each pixel
  in the shader data, so a material or wetness change rebuilds no mesh and a blend is the same on any mesh that
  covers the surface (any later mesh level of detail).
- Indices are u16 below 65,536 vertices, otherwise u32.
- Triangles are counter-clockwise seen from outside.
- **No cracks between chunks.** A boundary vertex is a function of samples within the job's pad, quantised as
  integer steps in world cells, so both chunks (and both sections) compute the same bits. A sample edge belongs to
  the chunk of its lower sample, so no triangle is drawn twice.
- **Ground and base producers:** the terrain mesher and the base surface, below in *Terrain rule set, mesher,
  base surface, levels, seams and LOD selection*.

**Detail instance (12 bytes from v23; 8 bytes v12–v22):**
- u8 x, y, z: the cell inside the chunk;
- u8: bits 0–1 quarter turns about +y, bits 2–3 the placement (`INSTANCE_PLACE`), bits 4–7 flags (0x10
  `replacesBase`, 0x40 `half`: drawn over the half of its run on its case's +x side, `pieceHalfRun`, v19; 0x20
  `shallow` (v24): a roof-edge piece of a 1:2 roof, pitched by the renderer onto the 1:2 plane (`roofPitch`), 0x80
  `high` with it: the plane is its pair's high cell; 0x20 was `low`, drawn at low detail, until v21);
- u16 piece, **kit-local** (`piece-table.ts`, v22): the index of a filled slot of the kit the cell's material names,
  0-based in catalogue case order; no engine default piece, and a material no kit binds lists none;
- u16 variant word: bits 0–14 which of the slot's meshes it draws (v22), bit 15 the mirror (a verge rising toward its
  own −x, v18; mirror first, then the quarter turns);
- u32 dressing word (v23, `dressingWord`): bits 0–4 the cell whose material (so whose kit) draws the piece, as its 3³
  block index round the instance's cell + 14 mod 27 (0: its own cell; edge-cases.ts `slotDressing`: where roles
  meet, the higher of roof > wall > pillar > stair > floor > foundation; winners of two kits leave the slot bare),
  bits 5–10 the cell's faces the piece is cut flush at toward an opening (bit 2a the −a face, 2a + 1 the +a face;
  the renderer cuts the mesh 1/128 cell inside them, `cutFlush`), bits 11–31 written 0. The material is read from the
  shader data (border included). The stride stays a multiple of four, as a GPU instance buffer
  needs. What the hosts draw for each is in *Kits: edges, roofs and damage* ([kit page](voxel-kit-format.md)).

**Shader data on the GPU and the surface shader (45.10b; three-adapter `voxel-surface.ts`).** One renderer path:
the engine's node materials (`MeshStandardNodeMaterial`), the same program on WebGPU and WebGL 2, no feature of one
backend only.
- **Layout (default chosen by measurement, owner to confirm).** Dense: each drawn chunk whose grid holds two or
  more solid entries gets a 34³ region of one GPU-only 3D texture, `rg8unorm`, two bytes a cell (the entry's low
  byte, then its high byte: material low 8 bits, material high 4 bits | wetness << 4), 78,608 B a region. Texel
  (x, y, z) of a region is grid cell (y, z, x), so the grid's memory order is the texture's and a grid uploads as it
  is. A chunk whose grid holds one solid entry (air aside) needs no region: its objects pass the entry instead (a
  surface there blends to that entry wherever it is). A region is uploaded alone (`queue.writeTexture`; WebGL 2
  `texSubImage3D` through three's copy), no CPU copy of the texture is kept, and the texture grows by a quarter
  along its shortest axis by a GPU copy (edge at most 2,048 texels: 216 k regions).
- **Per object:** the region's origin and the one-entry fallback (a vec4), the chunk corner's cell modulo 1,024
  (the texture phase), and the corner in metres modulo 512·√2 m and 512·√5 m (the 45° and the 1:2 slope phase,
  for V up a roof plane; a normal whose vertical part is over 1.5 times its horizontal part reads the 1:2 one, v24):
  uniforms of the object, so a floating-origin shift never moves a texture.
- **Blend.** A pixel moves a quarter of a level-0 cell (`SHADER_READ_DEPTH_CELLS`, 0.125 m at every level) into
  the surface along its normal (a face between a solid and an air cell reads the solid cell), clamps to the grid and reads the 8 cell centres around it. Each corner's weight is,
  per axis, a ramp of the blend distance across the face between two cells (`clamp((f − ½) / d + ½)`, d the
  distance in cells; a setting, default 0.25 m, 0.05–0.5 m seen), air left out. The two heaviest materials are
  kept, looked up in a material table (colour, test pattern) and mixed by their weights; wetness, averaged the same
  way, darkens the colour (× 1 − ½·w/7) and lowers the roughness (0.85 → 0.3). A pixel whose blend weights find
  no solid cell (a roof plane runs up to a cell above each tread of its stair, through air) takes the solid of the
  8 with the largest plain trilinear weight (D503); grey only with no solid among the 8.
- **Projection (derived v17).** An entry's bit 15 (`SHADER_CONSTRUCTION_BIT`) says the cell's role is a
  construction role. Terrain: triplanar in world metres, one repeat `TERRAIN_TILE_METRES` (2 m). Construction:
  mapped from the build grid in metres (`voxel-surface-projection.ts` `gridUv`), one repeat
  `CONSTRUCTION_TILE_METRES` (4 m: owner 2026-11-04, one full-size wall) both ways: on a wall U along it (to the
  right seen from outside), V = world height; on a floor U = x, V = −z (a ceiling x, z); on a sloped face (a roof
  plane) U level along the slope, V the distance up it (the slope phase), so a band is parallel to the eave. So a
  band of a construction texture sits at the same height on every wall and floor, across chunk faces and levels.
  The material table carries both repeats per material (defaults above; each must divide the 512 m phase). The
  slice page's `?bands=1` draws construction with a band test texture (a line every 0.5 m, thick red at 0 m and
  blue at 2 m of the tile, a tick every 1 m, the metre written above each whole-metre line).
- **Reads a pixel (counted in the program three builds, WGSL and GLSL, `voxel-surface.test.ts`):** 18: 8 grid
  texels + 4 material table texels (look and repeats, 2 materials) + 6 pattern samples (2 materials × 3 planes; a
  construction material takes one plane); three's BRDF table adds 1 for the standard material; `?bands=1` adds 2
  band samples and a texture unit. Texture units: 3 (grid, table, pattern array) + 1 (BRDF), leaving the light
  path's 3 within the lit programs' 16.
  Every implicit-derivative sample sits in the program's top-level flow (WGSL refuses one in a branch that varies
  per pixel; tested).
- **Alternatives measured (derive bench, Node, five worlds):** the packed palette form the result keeps is 2.6–6.1
  KB a chunk (7–12 KB a drawn chunk); a dense region is 78.6 KB; a sparse form (a 9³ table of u16 brick entries plus
  128 B for every 4³ brick of two or more entries) would be 12.6–26.8 KB a region (3–6× smaller) for one more
  table read per corner (8 more a pixel). Not built: proposed for when grid memory matters (46a/46d).

**Measured (45.10b).** Derive bench before → after (same hour, `run.mjs derive`, five worlds): vertex 20 → 12 B;
surface buffers (vertices + indices) per chunk −26 % (plain, hilly, caves, vertical) and −33 % (town); derived
bytes per chunk town 38.5 → 30.9 KB, caves 72.0 → 60.0 KB, vertical 33.1 → 28.1 KB, hilly 12.0 → 11.3 KB, plain
15.3 → 15.3 KB (the bordered shader grid grew what the vertices saved); mesh µs per chunk 5–43 % less. Collision
in town 183 → 186 B a chunk (12-byte boxes without a slot, wall runs merged across materials: 13.1 → 15.5 boxes).
Grids needed: 27–56 % of drawn chunks in the five worlds, 518 of 525 in the slice ring (grass over soil within one
cell). The slice on staging, 720p at the 60 Hz cap (plan **45.10b**): frame p95 16.7–16.8 ms, 0 missed of 1,799 on
both renderers; GPU time per frame (timestamps; the page's one pass is the voxel scene) blend / one flat colour
7.1 / 3.1 ms WebGPU, 3.8 / 1.9 ms WebGL 2; grids 519 regions, 50.3 MB of texture (40.8 MB used), 0.1 / 0.2 ms p50 /
p95 to expand and upload one; a material or wetness paint over a chunk corner: 0 meshes built, 20 grids uploaded,
visible in 48–71 ms.

**Dependency and invalidation (Q-c).**
- A job's apron is R + 1 deep: 3 for the placeholder.
- A worker refuses a job naming a rule set, version or radius it does not have.
- The streamer derives with one rule set; a rules upgrade means a new streamer that rebuilds everything, never mixed
  results.
- Tested:
  - a corner edit rebuilds exactly the 8 chunks around it;
  - an edit 3 cells under a chunk boundary changes the chunk above;
  - 16 random edits leave every result in a 32-chunk window equal to a fresh derive.

#### Terrain rule set, mesher, base surface, levels, seams and LOD selection (as built in 46b; derived v3 → v9)

This subsection is the whole terrain and level-of-detail path as built (R108, R109), in the order a world takes it:
the rules classify, the mesher and the base surface build a chunk's surfaces, the downsample builds coarser levels,
the same derive meshes them, seams join two levels, the selection picks what is drawn, and the view draws it.
**No stored format changed in 46b.** Chunk codec, region file, manifest, stroke command, undo record, save and
overrides are as approved in v1; every output here is derived in workers and never stored, so each change of its
meaning stepped `DERIVED_FORMAT_VERSION` (9 at the end of 46b, 10 since 46c.3, 11 since 46c.5, 12 since 46c.6; the history and owner notes are at the end of this subsection),
nothing was upgraded and no world had to be regenerated. The one authored addition is the scene setting
`voxelWorld.levels` (project schema 8, an optional field added canonicalized field by field), not a voxel format.

**Terrain rule set (`terrain-rules.ts`, `rule-registry.ts`).**
- `TERRAIN_RULES` (id `terrain`, version 1) = `withTerrainFeatures(PLACEHOLDER_RULES, 'terrain', 1)`: the
  placeholder construction rules and the ground features in **one** `AssemblyRuleSet`, one evaluation a job,
  radius the larger of the two (`TERRAIN_RULES_RADIUS` = 2), so the job's pad stays 3 and aprons and invalidation
  are unchanged. `WORLD_RULES` was `TERRAIN_RULES` through 46b; from 46c it is the kit rule set ([kit page](voxel-kit-format.md)), which
  resolves the same classes. `PLACEHOLDER_RULES` stays registered for tests; under it the mesher places
  creases as plain nets.
- Every solid (non-open role, fill at or above the surface threshold) ground cell with an exposed face gets a
  feature in the high nibble of its class byte (`TERRAIN_FEATURE_SHIFT` 4; every consumer masks the class, so the
  other outputs' bytes are unchanged): `gentle`, `steep`, `cliff`, `terraceLip`, `overhang`, `caveRoof`, `thin`,
  `spike` (`TERRAIN_FEATURE`; `none` for buried, partly filled and non-ground cells). Order: spike (open both sides
  along two or more axes) → thin (one axis) → open below: overhang if the mass ends within 2 cells with open cells
  above its end, else cave roof → open above and on a side: cliff if the drop over the 5 cells level with the cell
  exceeds 2.5 cells, terrace lip if it is 0.5–2.5 with flat ground behind and in front → else by the rise a cell:
  ≥ 2 cliff, ≥ 0.5 steep, else gentle (`TERRAIN_THRESHOLDS`; terraces are read along x and z only).
- Features are local (radius 2): a ledge wider than that reads as a cave roof underneath except the 2 cells behind
  its front. The mesher treats both as downward faces. Features live only in the job, like every class.
- **Conformance:** `ruleRadiusMismatches` passes for every registered set on random assembly and random terrain
  worlds at 16 and 32 (`derived.test.ts`), and every hard case of the `features` world is classified as named.
- Thresholds stay in cells at every level (a level-2 terrace lip is a step of 0.5–2.5 two-metre cells): the radius,
  apron and conformance stay one contract, and what a level cannot hold leaves through the downsample.
- Cost: evaluation ~92–116 µs a 16³ ground section p50 (Node), against 38–45 for the placeholder rules alone.

**Ground: the terrain mesher (`terrain-mesher.ts`, `terrainSurface`).** It replaced the naive surface nets
(`groundSurface`, v3), which live on in the bench (`tools/voxel-bench/mesher-candidates.ts`, `reference`) as the
goldens' "before"; it was picked over plain nets, column-lattice nets alone, dual contouring alone and marching cubes
by measurement on the hard cases and five worlds (plan-46b 46b.3a).
- **Placement (v4; soft fit derived 40).** Surface nets over the terrain cells' density, one vertex a dual cube. A
  cube whose four sample columns are each a height function over `LATTICE_WINDOW` (2) cells either side takes the
  column lattice point (the cube's centre x/z, a cell corner, at the columns' mean fill height), shared by every
  cube of that column stack, so the quads between them collapse. Any other cube takes the **soft fit**
  (`terrain-soft.ts`): the mean of the crossings, on its 12 edges, of a blurred copy of the fill (1-2-1 along each
  axis, the cells of every other solid body at the level counted whole), else, where the blurred field crosses none,
  of the fill's own crossings. At a level above 0 the fill is read unblurred (the downsample's mean is its blur). The
  derive-time features (cliff, terrace lip, overhang) no longer place or split ground vertices. Non-lattice vertices
  stay one step inside their cube and off its centre planes across (x and z), so only lattice vertices are ever
  shared and a chunk's joined sections are its whole derive, triangle for triangle. **Reach:** the lattice test
  reads voxels `TERRAIN_MESHER_REACH` (3) cells above and below the chunk; the soft fit reads `SOFT_REACH` (2) cells
  past a cube's samples every way; a job's pad (3) covers both, and a narrower pad is refused.
- **Ground normals (v5; soft derived 40).** A column-lattice vertex takes the slope of the column heights round it:
  over the 4 × 4 columns (weights 1, 3, 3, 1 each way) when each is a height function over the two cells either side
  of the cell boundary nearest the vertex's height (a window that follows the vertex, not the cube, so every cube,
  section and chunk gives it the same normal), else over its cube's four. One cell's slope of 4-bit fills rounds by
  up to 1/30 cell a column and banded 1:5 slopes by up to 6°; the wider slope keeps them within 2°. A soft vertex
  takes the same 4 × 4 slope where the ground round it is a heightfield, else the blurred field's gradient
  (central differences at the cube's corners, blended to the vertex), else its cube's sample gradient. **No vertex is
  split:** one position, one normal, on natural ground at every level (the crease split of v5–39 is gone).

**Base surface (v6, `base-surface.ts`).** The exposed faces of wall-class cells, coplanar faces of one direction
merged inside the job's section into rectangles (greedy, row by row a layer), whatever their materials (vertices
carry none). No T-junctions: a rectangle's edge also takes every lattice point where another rectangle of the
section has a corner, and on the section's faces every lattice point (the neighbour merges on its own); merges
never cross a section face. The ground and detail pieces share no edge with the base, so they set no vertex on
it. A rectangle fans from a corner whose two edges have no extra point, else from its centre. Joined sections
and a whole-chunk derive then cover the same faces once each, crack-free, in different triangles (tested on
the town and a closed shell). In 46c the base keeps every flat face (no piece stands on one), the roof mesher's
planes are appended to it (v15) and damage holes draw no faces (v16; v25 by the kit's stages), in the same layout.

**Voxel mips (R84, R85; downsample v9).**
- A level-L node has the chunk's form: 32³ cells of 0.5 m × 2^L (`mipCellMetres`), using the same store, codec and
  mesher input. Mips are derived, never stored.
- Its shape is the share of the node cell that is solid: the rounded mean of the 8 children's fill levels (0–15),
  counting only solid roles (air, liquid, gas and openings add nothing). So a fill means the same at every level and
  the terrain mesher's surface sits where the solid volume is.
- Its role goes by priority, `MIP_ROLE_PRIORITY`: wall, foundation, pillar, floor, stair, roof, terrain. Bodies
  drawn as whole cells (every solid role but terrain) hold the node cell when their cells are at least 4 of the 8,
  or when at least `MIP_SHEET_CELLS` (2) of them lie in a sheet: `MIP_SHEET_NEIGHBOURS` (6) bodies among the
  cell's 26 neighbours (a neighbour outside the node is read as its mirror through the cell). Cells count, not
  their fill (derived 9): a body is drawn whole whatever its fill. So a one-cell wall, floor or 45° roof stays a
  closed shell at every level, thickened to the level's cell, and a line of cells (post, rail, fence) leaves the
  level. The node cell takes the first body role among those cells. Terrain holds it with any fill.
- With no solid role, the cell is liquid when its liquid cells' share rounds to at least 1 (the shape is then that
  share), else air.
- **Gas (G2, approved by the owner 2026-11-26, built 47b.2; derived 34).** Gas adds nothing to a node cell that
  holds a solid. With no solid and no liquid (neither holds the cell by the rules above) and no opening cell
  (which keeps the cell an opening, below), the cell is gas when its share rounds to at least 1: the share is the
  mean of the 8 children's densities, a child that is not gas counting 0, rounded; the shape is that mean, the
  material the gas of the most cells, the wetness 0. So a gas takes a node cell only where the same cells without
  it give air, and nothing a coarser level draws, closes or stands on changes with it (`MIP_OPEN_ROLES`: liquid,
  opening, gas, from the role traits table's ranks). Fog lying on the ground is lost from the 2 m level up (its
  cells share their parents with the ground), as shore water is: no painted fog in the far field until 51. The far
  cache's nodes (levels 2 and up) hold the gas cells this rule keeps, as they hold liquid; nothing reads them.
- **The mip kind `far` (P1b, approved by the owner 2026-11-29 with plan 47p §4; built 47p.1, on the `prop` row since
  47p.2; derived 36).** A role drawn only far (`MIP_FAR_ROLES`: `prop`) holds a node cell as a body after every other
  body by rank: where no body above holds it (ground too thin to round to a level holds nothing), it is the prop's
  when at least half of the 8 cells under it are prop cells of coverage `MIP_FAR_HOLD_SHAPE` (8) or more; the cell is
  whole (15) and takes the material most of its prop cells carry. From level 1 up it is drawn and built as a body
  (the mesh rings' base surface, the far faces and bricks, the fine bake) and is solid to nothing else: the walk's
  coarse levels read it as open (no occupancy, no light stop), so light past the detail ring is as without it. A trunk
  one cell thick is gone from the 1 m level up; a crown holds the 1 m and 2 m levels. The far faces read the finer
  cells themselves, so a prop cell covered by half or more is solid in a brick's field built from faces at any scale,
  a 0.5 m bake's level-0 cells included.
  **Amended by V2 (plan 52 §3, approved 2026-12-09 by the owner's delegate; built 52.7; far cache format 6).** The
  node cell carries the **mean coverage** of the 8 (their prop shapes summed over 8, rounded, at least 1 while any has
  cover) in place of the vote, so a level keeps the coverage of the level-0 cells under it instead of eroding it a
  level at a time. It is drawn, whole, where that coverage is `MIP_FAR_HOLD_SHAPE` (4) or more (`far-hold.ts`:
  the far bricks above level 0, the far floor, the far mesh's looks, the derive of a level that draws prop cells); one under it is drawn
  nowhere and yields to a medium or an opening of the 8 (a fog bank or a lake under a crown keeps the cell). 4 is the
  share that keeps the drawn volume nearest the covered volume over the five test crowns at 2 m and 4 m
  (`far-keep-share.test.ts`). Light, walkers and collision read coarse prop cells as before (open).
  (Derived 31 adds narrow openings closing and wider ones kept as openings, and the far cache keeps levels 2 and
  up of the mips as a derived cache: [voxel-render-spec.md](voxel-render-spec.md) §4.)
- Its material is the one its surface shows (derived 8). Among the counted cells nearest the surface it takes the
  material of the most cells (ties: the larger summed fill, then the lower id). Nearest means, best first: partly
  filled or beside an open cell; beside a partly filled cell; beside the node's side (not read there); buried. So
  grass one cell thick over earth stays grass at every level. A liquid parent takes its dominant liquid. Wetness
  comes from the first such cell of that material.
- `MipStaleSet` marks the ancestors of every changed chunk; they are rebuilt lowest first.
- There is no paint layer (O16 closed by the owner): colour comes from the material and the shader.

**Deriving a node (46b.6a, `mip-derive.ts`).** A level-L node derives through the chunk derive unchanged
(`deriveWithApron`, `deriveSectionsWithApron` with `level`): its cells and an apron of the same level's
neighbouring nodes, the same rule set (`WORLD_RULES`), the same terrain mesher, base surface and consumers. The
rules' thresholds and reach, the mesher's lattice and crease rules and the shader border stay in cells: a node's
terrace lip is a step of 0.5–2.5 of its own cells. Tested: a node's bytes equal a chunk derive of the same cells
except the level.
- The result records `level`. Every position, box, cell index and the 34³ shader grid (the node's cells plus one
  node cell round it, each its downsampled material and wetness) are in the level's cells. A vertex at p steps
  lies at ((n · E − 1) · steps + p) / steps cells of the level, × `mipCellMetres(L)` metres.
- The surface shader's blend distance is set in metres. Per level it is converted with `mipCellMetres`, so a blend
  is equally wide at every level. The converting is done by the chunk view (46b.8b).
- `groundHeightfield` takes the level's cell size, so a node's lattice ground collides or measures as a heightfield
  at every level.
- `MipTree` builds nodes on demand from a level-0 store (benches and tests); the streamer builds them in workers.

**Mips at runtime (46b.6b, `stream-mips.ts`).** With rules, the streamer keeps nodes of the levels in its mip rings
(`DEFAULT_MIP_RINGS`: level 1 and level 2 to 384 cells, horizontal box distance; results kept 16 cells past; level 1 reaches
the load ring to stand in where level-2 nodes are not complete, 46b.8a).
- Cells: a `mip` job downsamples a node from its 8 children (level 1: resident chunks with the overlay laid over the
  base; above: the level below's complete nodes). A child not known counts as air and the node records the octants
  it was built from; it is complete when all 8 were known. Cells of every node over resident chunks are kept.
- Derive: a `derive` job with `level` for a complete node in its ring once the octants of its 26 neighbours that face
  it are known (the apron, R ≤ half a node deep, lies only in those). A node over chunks not all resident is never
  derived or drawn from guessed cells.
- Staleness: a level-0 change marks every ancestor stale (`MipStaleSet`, rebuilt lowest first once the children are
  settled) and moves the derive stamp of the nodes within R of the change at each level (the box scaled by 2^L): a
  dig inside a node re-derives its ancestors only. A chunk leaving drops its ancestors' results at once.
- Edits swap whole: every node an edit (or a refresh, or a restored or cleared overlay) makes stale that is shown
  (drawn, or read by a drawn seam) joins the edit's level-0 group (a shown node meeting another open group merges
  them). Every stale node's jobs go in the `edit` lane (a shown one ahead of the edit's level-0 rebuilds). The new
  results of the shown nodes are held, the old ones drawn, until every one has its new result; they and the seams
  reading them or the edit's chunks go in with the level-0 swap, in its task (`SwapReport.nodes`). Nodes not shown
  join no group and go in as they land, so edits meeting only under nodes nobody draws swap on their own.
- Measured (Node, slice ring, default rings, 4 workers): 330 level-1 and 13 level-2 nodes derived, 6.4 MB of mips
  (1.6 MB cells) against 25.4 MB for level 0; worker µs a node p50/p95 downsample 2,600/7,100, derive 1,600/9,700.
- Measured (Node, hard cases): levels 1 and 2 are closed, and every surface lies within the level's cell of the
  true one. Triangles are 22–25 % of the level below. Features of at least the level's cell stay.

**Seams between levels (`lod-seam.ts`, `buildFaceSeam`; `stream-seams.ts`, `StreamSeams`).** Picked by measurement
over the finer side's stitch strip, skirts and skirts with flaps (plan-46b 46b.7a): the **coarser** side's
transition strip with flaps.
- One coarse node face's seam is built (job kind `seam`, in a worker, pure) from the node's derived surfaces, its 8
  same-level neighbours beside the face and the finer surfaces against the face and beside it (the 4 finer nodes,
  or the level-0 chunks' sections within a cell of the plane), all read in a window of the face ±
  `SEAM_RIM_CELLS` (4 finer cells).
- Every coarse boundary vertex moves to the nearer end of its nearest finer boundary edge, so every seam vertex is
  exactly a vertex of one of the two meshes. The coarse triangles touching a moved vertex (the node's and its
  neighbours') are drawn again by the seam with it moved; the originals stay drawn (a band up to a coarse cell wide
  drawn twice, nearly coplanar, shaded the same). The fill between the moved coarse boundary and the finer one is
  fanned; flaps one coarse cell deep go under coarse edges whose ends land on different boundary chains or the wrong
  way round, and under finer edges no strip reached.
- **Level 0 is never touched:** no level-0 vertex moves, so the drawn level-0 mesh, its heightfield and its collider
  stay one. The coarse node's own mesh is not changed either (a node's mesh never depends on its neighbours' levels).
- Output: pieces, one per finer node against the face, three vertices a triangle, positions in the finer level's
  steps from that node's corner less `SEAM_PIECE_PAD_CELLS` (8) on every axis (a whole face and its rim do not fit
  u16 steps); `seamBytes`. Seams count in `bytes.mips`.
- **When rebuilt (atomic where something is replaced):** a mip node's new result is held until the seams reading it
  are rebuilt from it (its `node` event and their `seams` event in one task); an edit's section group swaps only once
  the seams reading its chunks or its shown nodes are rebuilt from their held results (the nodes' `node` events and
  the `seams` event just before the `swap`); a
  level change builds every face it adds before it goes in (below). Seams whose inputs arrive while streaming in are
  built as their jobs come back (there is no old seam to keep).
- Measured (28 two-level patches: 11 hard cases, hilly, caves, town, at L0|L1 and L1|L2; 2.8 M rays): crack rays
  79,268 without seams → 0 in every patch but one cave saddle (358 rays at one place, **D462**: two cavities that
  level 0 and level 1 connect in a different order; a strip matching boundary chains cannot join them; proposed fix
  a strip meshed from voxel samples). +23–55 triangles a fine node face (caves 76 / 139), worker µs a face p50 62.

**LOD selection and the level rings (`lod-select.ts`, `chooseLevels`; `stream-lod.ts`, `StreamLod`).**
- Per top-level node over the unload bounds, a node of level L ≥ 1 splits while its horizontal box distance from
  the nearest focus is under `radii[L − 1]` (+ the hysteresis once split). Defaults `DEFAULT_LEVEL_RINGS`
  (`stream-ring.ts`): radii 128 / 256 cells (level 0 to 64 m, level 1 to 128 m, level 2 past it), hysteresis 16
  cells (8 m). The foci are the stream focus and every collision focus (characters, passed by the runtime host).
- Only ready nodes are drawn (a node: a result, `null` included; a chunk: every section has had one). A node wanted
  split whose children are not all ready stays whole; a node wanted whole that is not ready is drawn as its
  children, a finer level standing in only to one node of the next level past its own ring. Then 2 : 1: a node
  facing nodes two or more levels finer is split while its children are ready; what cannot be mended is counted
  (`unbalanced`), never hidden. `DrawnLevels` is the `LevelSelection` the seams read (`faceLevels`).
- **A swap:** the streamer chooses again after the focus moved a cell, a node or chunk became ready or left, or the
  rings changed; a choice that differs becomes the seams' selection and goes in only once every face it adds is
  built: one `seams` event, then one `levels` event (`reason: 'swap'`) in the same task, so the old level stays drawn
  until the new one is complete. One swap builds at a time. A drawn node that loses its result leaves at once
  (`reason: 'lost'`).
- **The `levels` setting:** `voxelWorld.levels { level0?, level1? }` in metres (1–100,000, unknown fields refused,
  `level1` below `level0` taken as it), scaled by the quality level (*Residency* above); `worldLevelRings` turns it
  into cells and widens level 0 to the collision radius + its 8 m hysteresis, so a chunk with a collider is always
  drawn at level 0. Level 0 is also the detail-piece ring (pieces are drawn at level 0 only).
- **Mip rings:** `mipRingsFor(ring)` keeps levels 1 and 2 derived to the load ring (`DEFAULT_MIP_RINGS`: 384 cells
  for the default ring; a ring change moves them), results kept
  `MIP_RING_HYSTERESIS_CELLS` (16) past it. A level-2 node is complete only where the chunks round it are
  resident, about 100 m out in the 192 m load ring, so by default level 2 is never drawn and level 1 stands in from
  128 m to where its nodes end (~160 m).
- Measured (Node, slice world, default rings, 160 m flight at ~33 m/s): 72 swaps, 23 level changes, choice → swap
  ms p50 0.5 / p95 4.5 / max 118; streamer update p50 0.78 / p95 2.6 ms. A ±6-cell jitter round a ring flips nothing.

**Drawing the levels (three-adapter `chunk-batch.ts`, `voxel-chunk-view.ts`, `voxel-surface.ts`).** The batcher
sends only what the selection draws; a level swap and its seams leave in one batch and are applied between two
frames (one apply path, `applyChunkDrawBatch`, for the slice page, Play, the Scene view and exports). Of a chunk the
page has, only what came out otherwise goes: its grid, its liquid, its gas, and of its surfaces those of the sections
that are others (a `surface` entry; `joinChangedSurfaces`). A `draw` says for that how much each section brought to its
ground and base (`JoinedDraw.sections`, absent with relief patches, whose bodies lie last); the page keeps a section's
place in the chunk's buffers and writes only there while the new surface fits, else the chunk gets a buffer with room
to spare (`voxel-surface-geometry.ts` `SectionedSurface`). The entry's `within` is where the draw differs, and all that
is told to what keeps something of the place (the shadow maps' squares and tiles). A chunk whose pieces changed is sent
whole. One draw a
node, placed at its corner (level-0 cells × 2^L) and scaled by `mipCellMetres(L)`; seams one object a face, shaded
from the coarse node's grid. **Shader data per level:** each node's 34³ grid is its own (the surface's material,
above); each object passes its grid's cell size (`cellMetres`); the blend distance is a metres setting divided by
the cell in the shader, the read depth `SHADER_READ_DEPTH_CELLS` is a quarter of a level-0 cell (0.125 m) at every
level, and triplanar patterns stay in level-0 cells, so a material and its blend look the same at every level
(columns showing another material than level 0: hills 0 / 0.005 %, hard cases 0.007 / 0.09 % at L1 / L2). Picking
takes level 0 only. Measured on staging (1280 × 720, 60 Hz cap): triangles drawn slice 0.81 → 0.31 M, town 1.96 →
0.80 M; render() CPU slice 1.4–1.5, town 3.0–3.2 ms. Miss, cause not traced: WebGPU GPU time +1.6–1.7 ms in oblique
views with the levels (equal from above and on WebGL 2).

**Pieces per level (46b.9, derived 9; two detail states since derived 21, owner 2026-11-05; `levelDrawsPieces`).**
Only a chunk (level 0, the near ring) lists pieces. Level 1 and coarser list none: their edges are plain square
voxel faces, and the base surface draws the cells the rules call beams and rails as bodies (at every level since
derived 22). Collision, navigation and light read the class, not the level. The renderer draws a piece with its
kit slot's mesh (three-adapter `VoxelPieceMeshes`); an empty slot draws nothing. (Derived 9–20 listed level-1 pieces with a `low` flag drawn by a
kit's low mesh.)

**Collision stays at level 0, ground as heightfield patches (`ground-heightfield.ts`, `groundHeightfieldPatches`;
`derived-collision.ts`, `collisionGeometry`).** Only level-0 chunks inside the collision ring have bodies; a node,
a seam or a stand-in never collides. The column-lattice ground of a chunk is read once: cells within 5 mm of a
lattice heightfield with no riser on an edge and no air under solid (overhang, arch, cave roof stay triangles) are
covered by rectangles (greedy), and a rectangle of at least `MIN_HEIGHTFIELD_PATCH_CELLS` (16) becomes a heightfield
in the chunk's one body, the rest triangles (`'level'` keeps the older level-only rule, `false` none). Sloped
heightfields are on because the physics port sweeps them a cell at a time (`physics-rapier` `sweep3d.ts`; Rapier
0.20's own heightfield cast landed late, D443, fixed). Measured: ground chunks with fields slice / hilly 53 / 54 %,
town 42 %; the slice flight's physics heap 16.4 → 2.4 MiB; a slanted sweep 21 → 86 µs p50.

**Limits as built (open, for the owner).**
- D462: the cave saddle hole at an L0|L1 seam (above).
- D463: the load box is 192 m across but only ±96 m up and down, and coarser levels stand in only one node past
  their ring, so the top and bottom 32 m of the box are drawn only within 96 m: terrain rising more than ~64 m above
  the camera loses its top beyond ~96 m, and level 2 is never drawn in the default ring.
- R107's frame budget: evaluation + mesh 207–307 µs a 16³ ground section p50 (Node; mesh alone ~110, caves ~190)
  against 0.1–0.2 ms: the rules' evaluation (~100 µs) is the cause.

**Measured (Node, hard cases and worlds).** Hard cases at level 0: every case closed, every probe kept, slope mean
error 2.7 → 0.4 cm (1:20), terrace lips within 1/30 cell of the true edge, slope normals within 2°, creases kept
(40–64°). Triangles, naive → as built: slice window 0.66 → 0.59 M (−11 %), town 2.87 M (45.10c) → 1.62 M; levels 1 and 2 each
22–27 % of the level below (slice 1.05 M → 262 k → 66 k; town 1.62 M → 386 k → 106 k with houses kept). Mesher µs a
section: see the limits above.

#### Kits: edges, roofs and damage — moved

The kits section (as built in 46c and its revision; derived v10 → v28: edges, roofs, damage, pieces, the piece
table, drawing and the kit check) moved unchanged to [kit page](voxel-kit-format.md) (46d.2, D496; owner note: a split, no content or
version changed). Rendering and material additions of 46d go to [voxel-render-spec.md](voxel-render-spec.md).

#### Derived version history, chunk-tree flags, prop lighting

**Derived version history (v2 → v22).** Every step: nothing stored, nothing to upgrade, no world regenerated (the
slice and town write construction at 15; the staging project's log and stone kits are imported again after v19 and v22,
`run.mjs kits`); a worker refuses a result of another version (`DERIVED_FORMAT_VERSION` + the rules' id, version
and radius). Every owner note is "default chosen, owner to confirm" unless it names the owner's decision.

| Step | Item | What changed | Layout | Owner note |
|---|---|---|---|---|
| 2 → 3 | 45.10b | no material in vertices, instances and boxes; shader data grid (§7, 45.10b) | 12-byte vertex | owner 2026-11-02 (blending in the shader) |
| 3 → 4 | 46b.3b | the terrain mesher places the ground's vertices | unchanged | below |
| 4 → 5 | 46b.4 | ground normals: lattice slope over 4 × 4 columns; crease vertices split | unchanged (a position may repeat) | below |
| 5 → 6 | 46b.5 | a straight step's crease on the lattice (D461); base faces merged per section | unchanged | below |
| 6 → 7 | 46b.6a | a result records its level; downsample by solid share and role priority | `level` in the canonical bytes | below |
| 7 → 8 | 46b.8c | a mip cell wears the material its surface shows; shader reads 0.125 m deep (D464) | unchanged | below |
| 8 → 9 | 46b.9 | pieces per level (`low` at level 1, none past it); mip bodies hold a cell by cells (D465) | unchanged | below |
| 9 → 10 | 46c.3 | the case pass in the job (`kits` v1); cases never stored | unchanged | cases live only in the job, like classes; outputs equal the terrain rules' where no cell has a case |
| 10 → 11 | 46c.5 | collision, nav and light from each case's declared form | unchanged | a kit cannot change gameplay shapes by its art (R77) |
| 11 → 12 | 46c.6 | piece u16 kit-local, reserved u16 = variant word (hash of cell + kit seed, bit 15 mirror) | still 8 B | variants never reshuffle under edits elsewhere |
| 12 → 13 | 46c.6b | no material in a case (same-material bit only where a rule reads it, D478) | unchanged | a same-kit paint stays shader data |
| 13 → 14 | 46c R1 | construction shape = integrity: every consumer reads a construction cell of any integrity as whole; a construction mip parent is 15; terrain and liquid unchanged | unchanged | **owner 2026-11-04** (damage uses the shape field, no new bits); mip parents intact a default |
| 14 → 15 | 46c R2 | roof mesher: plane cells drawn as planes in the base surface, `collision.ramps`; roof words | ramps in the canonical bytes (vertex count a header flag) | **owner 2026-11-04** (roofs get their own mesher) and **2026-10-27** (slopes collide as ramps); the rules a default |
| 15 → 16 | 46c R3 | pieces on edges, corners, roof edges, beams/banisters and debris only; `WORLD_RULES` = `edges` v3; placement bits | still 8 B | **owner 2026-11-04** (detail only where faces meet; debris from integrity) |
| 16 → 17 | 46c R4 | shader entry bit 15 = the cell's role is construction; role feeds the shader data | entry u16 unchanged | **owner 2026-11-04** (4 × 4 m tile on the build grid); the bit a default |
| 17 → 18 | 46c R5 | a verge before the rise mirrored (D506); `centred` also half a cell down | still 8 B | default |
| 18 → 19 | 46c R6b | coarse levels re-lay sloped roofs (`relayRoofs`, D510/D501); `half` flag on an apex's ridge and hips (D511) | still 8 B | default |
| 19 → 20 | 46c R9b | the re-laid roof takes the coarse cells of bodies it covers (gable end walls, walls under eaves; D513/D514) | still 8 B | default |
| 20 → 21 | 46c.16a | two detail states: level 1 lists no pieces (the `low` flag gone, its bit written 0), its beam and rail cells drawn as bodies; no case past level 0 | still 8 B | **owner 2026-11-05** (pieces in the near ring only, no low meshes) |
| 22 → 23 | 46c.16c | 12-byte instance: the dressing word (dressing cell, flush faces); mixed corners take a corner piece (`MIXED_CORNER`, rules `edges` v5); no piece inside an opening | 12 B | **owner 2026-11-05/06** (A3/F1 role order, F2 two materials bare, A11 mixed corners, B7 flush at openings) |
| 21 → 22 | 46c.16b | kits are slots: piece u16 = a kit's filled-slot index (no default pieces), variant bits 0–14 = the slot's mesh, hashed with the project seed; no beam or banister case, beam and rail cells plain voxels | still 8 B | **owner 2026-11-05/06** (kits are slots, beams/banisters out, no default kit, per-project seed, per-kit jitter) |
| 24 → 25 | 46c.16e | three damage stages a kit (piece table 4, rules `edges` v7, catalogue `edges-draft` v3): stage 1 a cracked body with its edges, the crack strength in position w; stages 2–3 a hole drawing no piece of its own (`debris` cases and `replacesBase` gone) whose neighbour faces carry the stage's damage pieces with a scatter index (dressing bits 11–14); a damaged cell's light coverage its integrity's share | 12 B | **owner 2026-11-05/06** (A9 revised three stages a kit, G1 default split and crack overlay, F4 solid until air but light by integrity, C10 strokes whole) |
| 23 → 24 | 46c.16d | 1:2 roofs drawn as planes (roof words read two cells round, quarter-cell geometry), their roof-edge pieces flagged `shallow` / `high` (0x20 / 0x80) and pitched by the renderer; a roof over a body or over one air cell over a body closes down onto the body (rules `edges` v6: no edge piece round that air cell); coarse levels re-lay 1:2 roofs at 1:2 | 12 B | **owner 2026-11-05/06** (A7 1:2 roofs, A8 ramps, F3 one mesh pitched, C4 parallel underside, wall tops cut, C7 coarse re-lay); one slope a roof a default |
| 25 → 26 | 46c.16h | the roof follows the kit's damage stages: a roof cell drawn whole by its kit (cracked, or an integrity in no stage) stays a plane cell, its planes carrying the crack strength in position w; a cracked body under a roof still carries it (D521) | 12 B | **owner 2026-11-05/06** (G1 stage 1 drawn whole with the overlay, a kit leaving a stage out draws intact, C4 wall tops cut) |
| 26 → 27 | 46c.16j | wall and roof apart (D519): the roof mesher's polygons and the faces of bodies next to a plane cell carry an owner offset (position w high byte, normal w) naming the one cell they show, unmerged across cells; the closing geometry names the wall; the shader reads that cell alone. A roof closes onto the walls only where its kit's `wallTopFill` (piece table 5) asks; else stepped wall tops | 12 B, add-only bits | **owner 2026-11-06** (acc46c-r2 D519/O2: no blend across the seam, the free normal.w byte; follow-up: wall-top fill a roof-kit setting, default off) |
| 27 → 28 | 46c.16k | roof polygons merge across cells again (D525: rows along the level line, supported floors, side pieces; by geometry and crack, never material), a merged polygon's owner offsets 0 along its row; a body's face owned only where its read reaches a plane cell | layout unchanged | **owner 2026-11-06** (performance first; D519 kept: wall and roof never blend) |
| 28 → 29 | 46d.5a | the relief part a derived output: a level-0 section in the relief ring carries its ground and base subdivided n steps a cell with a crease byte a vertex, edges toward plain sections whole; outside the canonical bytes ([render spec §3](voxel-render-spec.md#3-relief-part)) | canonical bytes v28's | default (46d.1b verdict) |
| 29 → 30 | 46d.6c | a body's faces next to a plane cell merge with its other faces by geometry and crack alone (D526): the rectangle holding an owned face is owned whole (each pixel its own body cell, unblended), owned rectangles of a direction share vertices | layout unchanged | default chosen, owner to confirm (D519 kept: no wall face reads a plane cell) |
| 30 → 31 | 46d.7a | the downsample at every level ≥ 1 closes an opening narrower than two parent cells in the body round it, and a parent of opening cells only is an opening (no door/window "legs" at level 1); a new derived store, the far cache (format 1, never committed; [render spec §4](voxel-render-spec.md#4-far-field-data)) | layout unchanged; level-0 results v30's | default chosen, owner to confirm |
| 31 → 32 | 46e.3 | three new derived outputs per level-0 unit, never stored: **region labels** (open cells, i.e. not drawn as a body, labelled 6-connected into components, `opening` cells into portal components apart; each with its cells, the unit faces it reaches, the region–portal contacts), **face connectivity** (R97: the 15 face pairs joined through open cells) and **sky columns** (R98: the highest solid cell + 1 a column); radius 0; stitched across chunks where the world runs (`open-regions.ts`, `open-region-stitch.ts`) | regions after the shader data in the canonical bytes; other outputs v31's | **owner 2026-11-14**: "Yes I approve of the spec change for the proposed testing of lighting voxels in this phase." (these three outputs only) |
| 32 → 33 | 47a.9 | liquid is open space to every output but its own: the shader data holds a liquid cell as air (entry 0), the roof words read it as plain air; a new part, the **liquid part** (F7): a level-0 unit's liquid faces against open space merged into quads with their material, outside the canonical bytes | 16-byte quad (below); canonical bytes v32's, shader data differs where it held liquid | **owner 2026-11-20**: F7 approved as proposed ("Everything as proposed is fine"); the shader data's liquid as air a default chosen, owner to confirm |

| 33 → 34 | 47b.2 | the gas role (G1) is open space to every output; the downsample keeps gas by G2 (above: only where the cells without it give air); three entries join the derived list, never stored (G6): the **surface fields** a column, the **gas part** a derive section, **cover points** a chunk | level-0 results v33's for a world without gas, and for one with gas but for its gas part; nodes differ only where a cell that was air is gas | **owner 2026-11-26**: G1, G2 and G6 approved with plan 47b (§4) |
| 34 → 35 | 47b.7 | the **gas part** of the derived list (G6) is built: a level-0 unit's gas faces against open space merged into quads with their material and the density behind them, and its gas as runs up its columns; outside the canonical bytes | the media's 16-byte quad (its spare byte two densities) and an 8-byte run (below); every other output v34's | **owner 2026-11-26**: G6 approved with plan 47b (§4); the part's layout a default chosen, owner to confirm (plan-47b §8 "47b.7") |
| 35 → 36 | 47p.1–2 | the role `prop` (P1), a cover row: the assembly class `prop` (no surface near, a collision box and a walk block where whole, its coverage of the light with the cells listed in `light.undrawn`), drawn as a body at the coarser levels, held there by the mip kind `far` (P1b) | `light.undrawn` (a bit a cell) in the canonical bytes only where a unit has prop cells; every output v35's for a world without them | **owner 2026-11-29**: P1 and P1b approved with plan 47p (§4); the class's forms a default chosen, owner to confirm (plan-47p §8 "47p.1") |
| 36 → 37 | after the merge (D829) | one roof path: every roof closes down onto the body under it, or under one air cell under it, whatever its material and kit; the kits' `wallTopFill` is withdrawn (piece table 5 → 6, its byte dropped; the kit record reads past the field and never writes it, `kitFormat` stays 1) | surfaces, collision ramps and instances differ from v36's round roofs that were not filled (a stepped wall top under a roof); the layout is v36's | **owner 2026-11-27**: wall-top fill is not an option, the stepped-top choice of 2026-11-06 withdrawn |
| 37 → 38 | 49a.2 | the **liquid part**'s new layout (derived-liquid.ts): tops (at the fill, or at a full cell's top under open space), bottoms only over open space (never over ground under the surface), sides only toward a lower liquid (the step) or where the liquid pours (render spec §1 *The liquid part*); four vertices a quad of 6 bytes (depth to the bed u16 in fill steps, shore distance u8 in sixteenths of a cell, flow x, y, z i8 in eighths of a metre a second: 0 until flow is derived), tops and bottoms merged only where a cell's corners agree; the liquid as runs up its columns (the media's run, its value the top cell's fill); read within the derive's pad (3 cells: depth and shore capped at 1.5 m) | outside the canonical bytes; every other output is v37's | default chosen, owner to confirm (plan-49 §8 49a.2) |

**Derived data 31 → 32 (46e.3; owner 2026-11-14, add-only, these three outputs only).** Per level-0 unit (`OpenRegionsOut`): `labels` (a byte or u16 a cell, 0 solid; none when uniform), `volume`, `flags` (faces reached, portal bit), `links` (region, portal) pairs, `connect` (15 face-pair bits), `sky` (a byte a column, or one value). Rebuilt by the derive workers with every full derive, never stored, saved or exported; no world regenerated. Definitions and numbers: `plan-phase-46e.md` §8a 46e.3.

**Derived data 32 → 33 (47a.9; F7, owner 2026-11-20; never stored).** `liquid` (`LiquidPart`, `derived-liquid.ts`), per level-0 derive unit (a section), built in every full derive and alone by a `derive` job with `parts` of only `shader` and `liquid` (`DERIVED_PART.liquid` = 32, `ALL_DERIVED_PARTS` 63; apron `LIQUID_REACH_CELLS` = 1), cached with the section's other parts and joined per chunk for the draw (`JoinedDraw.liquid`, a chunk batch's `liquid` entry). A liquid cell of fill h (its shape, 1–15) shows: toward open space (air, an opening, ground below the surface iso) its whole face (sides from the cell's floor to h, top at h, bottom at the floor); toward liquid only a side step where the neighbour's fill is lower; toward ground at the surface or any built role nothing; a partly filled cell always its top. Positions are exact, in `LIQUID_STEPS_PER_CELL` (15) steps a cell. Tops and bottoms merge into rectangles of one height and material in a cell layer; sides merge up a column, then along the row where the run and material match; no quad crosses a section. Bytes, 16 a quad, little-endian: x0, y0, z0, x1, y1, z1 (u16, steps from the unit's corner), material (u16), face (u8: +x, −x, +y, −y, +z, −z = 0–5), 0 (u8). A unit with no liquid face has no part (null; no bytes); one with no liquid cell costs a look at its cells. Phase 49 extends this part (column runs, flow, shore distance); nothing of it is stored. The shader data's liquid as air: a surface beside or under water no longer blends toward the water's material (the liquid part draws it in its own), so an air ↔ liquid change leaves the shader data equal (liquid.test.ts). Results differ from v32's only in the shader data of grids holding liquid; no world regenerated.

**Derived data 33 → 34 (47b.2; G1, G2, G6, owner 2026-11-26; never stored).** No output's bytes change for a world that holds no gas. With gas: every level-0 output reads a gas cell as the air it stands in (meshes, kit cases and pieces, collision, navigation and the walk graph, light coverage and occupancy, open regions, face connectivity and sky columns, shader data, the liquid part, structure stamps, the far faces and the far ground), and the downsample keeps it by G2 (§3.7 *Voxel mips*). **The derived list gains three entries (G6), each rebuilt from voxels where the world runs and never stored, saved or exported:**
- **the surface fields, a column** (built 47b.4): per cell column, what stands there (height, slope, material, role, sky, wetness, water top and depth, gas bottom, top and density, distances to another material's edge and to construction);
- **the gas part, a derive section** (built 47b.7; as the liquid part): a level-0 unit's gas faces against air, with their material and density, outside the canonical bytes, fed by the gas rule (§2.2); its layout: *Derived data 34 → 35* below;
- **cover points, a chunk** (built 47b.9): the ground cover's points over a level-0 chunk, made again with its mesh. Their form (47b.8, project-model `voxel-dressing-source.ts`): for each cover species of the dressings the chunk's surface materials name, one point set of the ground-cover path (`cover-points.ts`: 16 bytes a point: its place across the chunk in 12 bits a side, its height, its threshold, turn and size a byte each, its normal in two bytes; sorted by threshold), in the grid's own metres. A point stands on a surface (any floor of its column) whose cell's material names the species' dressing, where the species' conditions (render spec §1 *The dressing asset*) give a share above 0 and no prop keeps it clear; it belongs to the chunk that holds its surface's cell. Made from the chunk's column and the eight columns round it, whole, so neighbouring chunks agree on every point and the same world gives the same bytes whatever order its chunks are made in. **As built (47b.9)**: made a chunk column at a time by the `voxel-cover` job in the world's worker pool, for the rows of the column's chunks drawn at level 0, after their draws (`@thirdlight/voxel` `cover-stream.ts`), and carried by the chunk draw batch (`ChunkDrawBatch.cover`); it is no derive part, no bit of the parts mask and no byte of a derive result, so the derived data version stays 35.
47b.2 writes the list and the feed; each entry's layout is written here by the item that builds it. No world regenerated.

**Derived data 34 → 35 (47b.7; G6, owner 2026-11-26; never stored).** `gas` (`GasPart`, `derived-gas.ts`), per level-0 derive unit (a section), built in every full derive and alone by a `derive` job with `parts` of only `shader`, `liquid` and `gas` (`DERIVED_PART.gas` = 64, `ALL_DERIVED_PARTS` 127; apron `GAS_REACH_CELLS` = 1), cached with the section's other parts and joined per chunk for the draw (`JoinedDraw.gas`, a chunk batch's `gas` entry). **Faces**: a gas cell (density 1–15; density 0 counts as air) shows its whole face toward open space (air, an opening, ground below the surface iso, and a liquid: read as the air it stands in, so the feeds rule holds) and none toward ground at the surface, a built role, or gas of any material or density: the quads are a bank's hull, with nothing inside it and nothing where it lies on the ground. Positions are whole cells (`GAS_STEPS_PER_CELL` 1). Faces of one direction in one cell layer merge into rectangles of one material and one pair of densities; no quad crosses a section. **Bytes**, the media's quad (16, little-endian, shared with the liquid part: `derived-medium.ts`): x0, y0, z0, x1, y1, z1 (u16, steps from the unit's corner), material (u16), face (u8: +x, −x, +y, −y, +z, −z = 0–5), and a byte the part gives its own meaning: the liquid's 0; the gas's two densities, its own cell's in the low four bits and in the high four the density of the cell behind the face (0: not gas), which is what a draw of a hull knows of a density that rises behind the surface (a fill's soft top). **Runs** (`GAS_RUN_BYTES` 8 a run, little-endian): x, z, the first row and the row past the last (u8, cells from the unit's corner), material (u16), the sum of the cells' densities (u16): each column's touching gas cells of one material, so a draw can tell that a point is in gas where the hull has no face (a bank lying in a hollow, mist under a roof). A unit with no gas cell has no part (null; one look at its cells); a unit whose gas shows no face keeps its runs. Joined per chunk, a run that crosses a section's top is two runs. How it is drawn: [render spec §1](voxel-render-spec.md) (the `gas` look) and `voxel-engine.md` §3 *Gas*. No world regenerated.

**Derived data 35 → 36 (47p.1–47p.2; P1, P1b, owner 2026-11-29; never stored).** A prop cell derives to the assembly class `prop` (`ASSEMBLY_CLASS.prop`, 6) under every rule set. At level 0 it has no surface: a form base past the case vocabulary (`FORM_BASE_UNDRAWN`) that hides no neighbour's face and is no hole, so the mesh, kit cases and pieces, render occupancy, the open regions (and with them rooms, face connectivity and sky columns) and the near shader data are the world's without it, byte for byte; where whole (coverage 15) it is a collision box and a walk block (a walker stands on it); its light coverage is its coverage's density (`shapeDensity`), and the unit lists its prop cells in `light.undrawn` (one bit a cell, x-major as the occupancy; absent where the unit has none, so a unit without prop cells keeps its bytes). At a coarser level a held prop cell is a body the base surface draws in its material, with no occupancy, light, collision or walk block. Measured: the 694 digests of 47p.1's one-off file (the town, the hills, the hard cases, four rule sets and sections, the mips to level 3, far bricks from faces at two scales, the value-level answers of roles 0–10) are equal to 47p.1's with the version held at 35; at 36 the 680 that carry the version differ by it alone. The walk's light stop does not read `light.undrawn` yet (47p.5). No world regenerated.

**The surface fields (47b.4; G6; never stored, saved, exported or kept in the far cache).** `SurfaceFieldColumns` (`surface-fields.ts`): one value a cell column of a chunk column's footprint (index `x · edge + z`), the fields of the column's highest surface, made by one function from a box of record values and, where a structure stands, its stamp's stopping cells: `row` (i32, the surface cell's row; −2³¹ with no surface), `height` (f32, metres: the row plus the cell's fill, a block whole), `slope` (f32, degrees, from the four columns beside; a wall standing beside is left out), `material` (u16), `role` (u8), `wetness` (u8), `sky` (u8, 0 or 1: no closed cell over it in the box), `waterTop`, `waterDepth` (f32, metres; NaN and 0 with none) and `waterMaterial` (u16), `gasBottom`, `gasTop` (f32, metres; NaN with none), `gasDensity` (f32, 0 … 1: the mean of the lowest bank's cells) and `gasMaterial` (u16), `materialEdge` and `construction` (f32, metres between column centres, searched and capped at 8 m: 16 cells of 0.5 m, 4 of 2 m; on the surface's own sheet, a row a column of distance). A surface is a cell drawn as a body whose cell above is not closed; the same function answers any one of a column's surfaces (a cave's floor, a storey), which is the per-point form. A footprint reads the columns within the cap round it (a chunk column: the eight beside it). It runs at any level of the chunk tree: level 0 from chunks, the far cache's 2 m nodes from their stored bytes (what a 2 m cell cannot hold is not in its result: plan-47b §9 "47b.4"). **Not a derive part**: nothing is built a chunk and nothing is cached; a `surface-fields` job answers a column when a consumer asks, so it has no bit in the parts mask and the narrowed feeds stand. A consumer that keeps a result drops it when a change's parts are among mesh, shader, liquid and gas (`SURFACE_FIELDS_FED_BY`) in the column or one beside it. No world regenerated.

**Derived data 49 → 50 (owner 2026-12-27; never stored).** `relief` (`ReliefPart`, `relief-patches.ts`), per level-0 derive unit (a section) while its world asks for relief: `patches`, two u32 words a face the unit's bodies draw (cell, direction, still, owned; its edges' and corners' kinds, its crack), and `bodyIndices`, how many of the base surface's last indices draw the same faces. It takes the place of v29's subdivided surfaces with their crease bytes. Outside the canonical bytes; what it is for: [render spec §3](voxel-render-spec.md#3-relief-part).

The owner notes of 3 → 9, as each step recorded them:

**Derived data 3 → 4 (46b.3b, owner note: default chosen, owner to confirm).** The layout is unchanged (12-byte
vertices, u16/u32 indices); the meaning of the ground's vertex positions changed (the terrain mesher's placement,
§3.7, instead of the mean of the crossings), so the version steps and a v3 result is never taken for a v4 one.
Derived data is never stored, so there is nothing to upgrade: everything is derived again. The streamed worlds
(slice page, Play, the Scene view) derive with `WORLD_RULES` = the terrain rules (`terrain` v1, R 2). No stored
format changed.

**Derived data 4 → 5 (46b.4, owner note: default chosen, owner to confirm).** The layout is unchanged; the meaning of
the ground's normals changed (lattice vertices' wider slope, split crease vertices: a position may appear in more
than one vertex, each with its face's normal), so the version steps. Nothing is stored, nothing to upgrade, no world
regenerated.

**Derived data 5 → 6 (46b.5, owner note: default chosen, owner to confirm).** The layout is unchanged; the meaning of
the ground's crease vertices changed: a straight step's edge (a terrace lip, a cliff's top, a step's foot) is
placed on the column lattice at the column's top, where the QEF of the interpolated density put it up to a third of
a cell low and in front of the face (D461); and the base surface's coplanar faces are merged inside a section (a
triangle may span many faces; a whole-chunk derive and its joined sections cover the same faces in different
triangles). Nothing is stored, nothing to upgrade, no world regenerated.

**Derived data 6 → 7 (46b.6a, owner note: default chosen, owner to confirm).** A result records its chunk-tree
level (0: a chunk; L: a mip node, every position and size in the node's cells), and the canonical bytes carry it,
so a node is never taken for a chunk with the same cells. The mip downsample's meaning changed:
- the shape is the share of solid (open roles add nothing);
- the role goes by priority, with whole-cell bodies needing half the node cell;
- the material is dominant among the cells that count.
Before, the shape counted liquid and openings, and the role came from the dominant material's first cell. Mips
are never stored, so there is nothing to upgrade and no world is regenerated.

**Derived data 7 → 8 (46b.8c, owner note: default chosen, owner to confirm).** The layout is unchanged; a mip
node's material changed meaning: the material its surface shows (the cells nearest the surface), not the dominant
one, which let earth under a one-cell grass skin win at levels 1 and 2 (D464). The surface shader reads a fixed
0.125 m into the surface at every level instead of a quarter of the level's cell. Nothing is stored, nothing to
upgrade, no world regenerated.

**Derived data 8 → 9 (46b.9, owner note: default chosen, owner to confirm).** The layout is unchanged; two meanings
changed. A level-1 node's detail instances carry the `low` flag and coarser nodes list none, their beam and rail
cells drawn by the base surface. A mip node's bodies hold a node cell by their cells (half of the 8, or two in a
sheet), not by their fill: before, a one-cell house shell lost its stepped roof at level 1 and its walls at level 2
(D465). Nothing is stored, nothing to upgrade, no world regenerated.

**Chunk-tree flags (R82, `ChunkTreeFlags`).** Every tree node has a solid / empty / mixed flag (`OCCUPANCY`), so
culling, rays and the far field skip whole empty or solid subtrees without reading voxels.
- Level 0 is a chunk: its derived occupancy flag. A chunk never given one (absent: air) is empty.
- A node above is empty when all 8 children are, solid when all 8 are, and mixed otherwise.
- A chunk whose flag changes marks its ancestors stale (the same `MipStaleSet`); a read refreshes stale nodes first,
  lowest level first, so a flag read is never stale. `refresh()` names the nodes whose flag changed.
- Tested against every node recomputed from fresh derives, before and after an edit that digs a cave into a solid
  node and fills it again (only the edit's dependent chunks derived again).

**Prop lighting channel (R93–R96).**
- Per chunk: one coverage byte a cell, or null when no prop covers the chunk.
- Rebuilt from the prop list when a chunk loads or a prop is placed or moved: 4³ sample points per host cell, tested
  inside the prop's frame (inverse yaw and scale).
- Overlaps combine as `255 − round((255 − a)(255 − b) / 255)`, and this channel joins the construction's light
  coverage the same way.
- It is never part of the world voxels and never written to a file.

**Measured (45.6, Node).**
- Derive time: 0.5–3.4 ms a chunk (median); the evaluation is about 0.2 ms of that.
- Derived bytes: 11–69 KB a chunk (mean).
- Light: 0.5–4.3 KB a chunk, against 3.5–19 KB dense.
- Town collision: 183 B a chunk; 19 wall cells a box.
- The estimated ring at 192 m on hilly ground is about 38 MB of derived data. That figure is extrapolated from the
  window, not measured in the streamer.

### 3.8 Versions and upgrades (R3)

| Format | Magic / field | Version | An unknown version | Upgrade path |
|---|---|---|---|---|
| Chunk codec | `VC` | 2 | a newer one refused | `CHUNK_CODEC_UPGRADES`, add-only, keyed by the version lifted from (v2 has none) |
| Region file | `TLVR` | 2 (+ codec version byte) | a newer one refused | `REGION_UPGRADES` (header and table; chunks by the codec's steps), add-only (v2 has none) |
| World manifest | `world.json` `format` | 3 | a newer one refused | step 1 → 2 lists the region files found; 2 → 3 adds `grids: []` (§3.2); `props` added within 3, absent where a lattice has no overlay (P3); `layers` and `nextLayer` added within 3, absent for a base-only world (§3.12 L1) |
| Edit command | `v` | 8 (2 to 7 read as written) | refused | none needed: v3 to v8 are add-only and nothing stores a command (§3.3, *Stroke command v3* to *v8*) |
| Undo record | `TLVU` | 3 (2 read as written) | refused | not needed (session data); v3 adds kind 3, a column tile (§3.12 L9) |
| Column grid | `TLVC` | 1 | refused | none yet (§3.12 L4) |
| Compiled keys, a cache's keys | `compiled.json` / `keys.json` `format` | 1 | refused (a cache's: a miss, rebuilt) | none yet (§3.12 L6, L7) |
| Column stroke | `editLayer` `v` | 1 | refused | none needed: nothing stores a command (§3.12 L8) |
| Save | `TLVS` | 2 | a newer one refused | `SAVE_UPGRADES`, append-only (v2 has none) |
| Structure overrides | `TLVO` | 2 | a newer one refused | `OVERRIDE_UPGRADES`, append-only (v2 has none) |
| Record value form | byte in `TLVR`, `TLVU`, `TLVS`, `TLVO` | 2 | any other refused | new fields take reserved bits (§2.2) |
| Job message | `v` | 1 | refused | not needed (same build both ends) |
| Derived data | `DERIVED_FORMAT_VERSION` + rules ref | 39 | refused | rebuilt, never upgraded |
| Prop stamp (P2; import cache only) | `TLPS`, u16 version | 1 | refused, made again from the model file | none needed: an import product keyed by its version, made again when another is asked |
| Large-plant files (P6; `plants/`) | `plantsFormat` | 1 | refused: a tile's list made again by its next generation; the overrides refused by the plant commands (`plants_unreadable`) and read as none by the writer | none yet |
| Far cache ([render spec §4](voxel-render-spec.md#4-far-field-data)) | `far.json` `format` | 7 (reads 7) | refused, built again | 7 (L11, plan 56 §4; §3.13): the region columns' files in `columns/`, each named with its content key; a format-6 cache has none and is built again once. 6 (V2, plan 52 §3; D1151): the nodes' coarse prop cells carry the mean coverage of the cells under them (the mip kind `far`, §2), nothing listed added; every older cache is refused and built again once. Before it, add-only steps: 2 adds the nodes' baked bricks (`bricks`, `B<level>/`; a format-1 cache reads as one without them, the backend builds it again); 3 adds the fine levels a world bakes (`fine`, `B0/`, `B1/`; a format-2 cache is current for a world baked to 2 m); 4 adds the nodes' liquid channel (`liquid`, `Q<level>/`, W7; a cache without it, format 3 included, is built again); 5 adds the nodes' gas channel (`gas`, `G<level>/`, F2; a format-4 cache reads as format 5 without it and is built again once); rebuilt when its world's revision or its bricks' build differs |
| Sea mask (W3; `sea.bin` beside the far cache) | `TLSM`, u16 version | 1 | refused, built again | none needed: derived from the voxels, carries the world revision it was built at (§3.10) |
| Far liquid channel blob (W7; a node's entry in `Q<level>/`) | first byte | 2 (`FAR_LIQUID_CHANNEL_VERSION`; reads 2) | refused | none needed: derived, built again once (`farCacheStale` checks the manifest's `liquid.version`; §3.10) |
| Far gas channel blob (F2; a node's entry in `G<level>/`) | first byte | 1 (`FAR_GAS_CHANNEL_VERSION`) | refused | none needed: derived, built again (§3.11) |
| Far column file (L11; `columns/c.<rx>.<rz>.far` in the far cache) | `TLFC`, u8 version | 1 (`FAR_COLUMN_FILE_VERSION`) | refused: the column built again | none needed: derived, keyed by content (§3.13) |
| Kit piece table | `PIECE_TABLE_FORMAT` (u16, first in its bytes) | 8 | refused | rebuilt from the kits and materials, never stored |
| Voxel kit record ([kit page](voxel-kit-format.md) §3.9, final) | `kitFormat` | 1 | any other refused whole | add-only fields (v1 has none to lift); a withdrawn field (`wallTopFill`, owner 2026-11-27) is read past and never written, so no step |

**Derived data 3 → 9 (46b), 9 → 28 (46c and its revision) and 28 → 31 (46d):** the steps and their owner notes are in §3.7, *Derived version history* (one table); 46d's owner notes are on the [render spec](voxel-render-spec.md). Kits, edges, roofs and damage changed no stored format.

**Far cache 1 → 2 (46d.18, add-only):** format 2 = format 1 + the nodes' baked bricks (`far.json` `bricks`, folders
`B<level>/`); a format-1 manifest reads as format 2 without them, nothing is rewritten. The owner note (vista step 2
and the edit design, 2026-11-10, quoted) and the layout are in the [render spec](voxel-render-spec.md) §4, *Baked
bricks*. Default chosen, owner to confirm (plan 46d §9). **2 → 3 (46d.26a, add-only):** format 3 = format 2 + the
fine levels a world's bake level asks (`fine`, `B0/`, `B1/`); owner note (2026-11-12, quoted) and layout in the render
spec §4, *Fine levels baked*.

**Value v2 (owner 2026-11-02) moved these versions:** chunk codec 1 → 2, region file 1 → 2, edit command 1 → 2,
undo record 1 → 2, save 1 → 2, overrides 1 → 2, record value form 1 → 2, derived data 1 → 2, placeholder rules
1 → 2. Every v1 was an unapproved draft with nothing shipped in it; v1 bytes are refused, with no upgrade step (§7,
45.10a).

### 3.9 Voxel kit record, format 1 — moved

Moved unchanged to [kit page](voxel-kit-format.md) §3.9 (46d.2, D496).

### 3.10 Fluids: W1–W7 and W3b (owner, approved 2026-11-30 with plan 49 §4; built 49a.1)

Each entry is add-only: a project without the new fields reads, draws and exports as before, and its files are not
rewritten (the canonical forms leave every absent field out). The owner's words: "beautiful drop-in fluids into any
game ... we need to have material tie-in for fluid so we can build lava flows ... every default overridable per
fluid"; and, on the sea (2026-11-30): "split between sea, and water level. Not every game will have a sea but it should
work as described with a separate water level for when dug into the ground beyond a certain level."

- **W1 — the fluid block** (`MaterialDef.voxel.fluid`, project-model `voxel-fluid.ts`): only on a material whose
  resolved voxel use is `liquid` (else `field_value` at `…/voxel/fluid`). Fields and ranges:
  [render spec §1](voxel-render-spec.md#1-material-record). Every group and field optional; the engine's defaults are
  one table (`FLUID_DEFAULTS`), the settle's `flow.flowRate` defaulting to the material's physical flow rate, else the
  water profile's. Inherited along an instance chain group by group, field by field; an empty block or group is left
  out. A `water` shader material's params read as the block's fields (`waterParamsAsFluid`); nothing is rewritten.
- **W2 — the `fluid` graph input**: [render spec §1](voxel-render-spec.md#1-material-record), *The `fluid` graph
  input*.
- **W3 — the sea** (`voxelWorld.sea`, `{ level, material }`, in that order; shipped in `scene.json`): `level` metres,
  finite, within ±16,384 m (the cell bounds, §2.1: `VOXEL_WORLD_WATER_LEVEL_MAX`); `material` a voxel id 1–4,095 that a
  material of the project holds with the use `liquid` (`reference_missing` when none holds it, `field_value` when its
  use is another). The sea is the open water connected to the world's edge below its level; its cells are composed
  where chunks are read, never written as region files. **The sea mask** (`sea.bin` in the world's far cache folder,
  `cache/voxel-far/<world>/`, the derived files' place, listed and shipped with the cache's files; rebuilt from the
  voxels, built by 49a.2): magic `TLSM`; u16 version 1; the world revision it was built at (u32 low, u32 high); the
  box of 2 m columns it covers (x0, z0 as i32, width and depth as u32); then one bit a column, rows of z then x, the
  lowest bit of each byte first (`ceil(width × depth / 8)` bytes). All little-endian. A column outside the box is not
  sea; a mask of another revision is stale. The flood runs over the 0.5 m cells of the sea's surface row (the row
  holding the level), a cell open where it holds air or a gas (a medium is open space): the sea is the open cells reached from the box's edge four ways,
  and a 2 m column is sea where any of its cells is (so a dike one cell thick keeps a polder dry). In a sea column an
  open cell below the level (air, or a gas, whose place the sea takes) is the sea's only where its 0.5 m cell column is
  open from it up to the level (a cave sealed
  under the sea bed stays dry until a dig opens it) and, where the column holds ground in the surface row, its surface
  cell is joined to the sea inside its chunk column (flooded from the chunk's sea columns open throughout; a mixed
  column it does not reach there keeps all its open cells), and not under the world's floor (a stacked world's lowest
  listed stack; a column world has none), the surface cell filled to the level (`@thirdlight/voxel`
  `sea.ts`; the box is the world grid's region files' x and z).
  `@thirdlight/voxel` `far-liquid.ts` (`encodeSeaMask`, `decodeSeaMask`, `seaMaskAt`); workspace `writeSeaMask`,
  `readSeaMask`.
- **W3b — the water table** (`voxelWorld.waterTable`, `{ level, material }`, the same fields and rules as the sea):
  ground the world as shipped holds that a run-time dig opens below the level fills from it (the settle, 49a.4: such
  a cell is a source, full below the table's row and its own row filled to the level, as the level fill fills one);
  the world's own open cells stay dry (water that flows into them from elsewhere is the settle's, as any liquid's).
  In the editor only a stroke made with the table's preview on fills, the same way, in the stroke's own undo step:
  the stroke command's `waterTable` (§3.3, *Stroke command v5*). The sea is a source too: its cells as composed
  refill at run time (a cave a dig opens to it fills to its level), as a `source` body's and a river's do (W5).
- **W4 — flow guides** (`spline.flow`, `{ speed?, width?, falloff? }`, in that order, beside `voxels`): `speed`
  0–100 m/s along the curve, first point to last (absent: `SPLINE_WATER_FLOW_DEFAULT`, 1); `width` metres above 0, at
  most 1,000 (absent: the spline's width); `falloff` 0–1,000 m past the half width (absent: `SPLINE_FALLOFF_DEFAULT`,
  4). A river the world mode starts (`splineCreate` with a river's `voxels`) carries `flow: {}`.
- **W5 — fluid records ship.** An export's scenes (`scene.json`, `scenes/`) keep the `waterBody` component whole
  (`world`, `level`, `material`, `reach`, `source`; the seed is its object's position), a spline's `flow` and of its
  `voxels` section the `kind` and `material` (the section's schema requires the material; a river's is its liquid),
  and a voxel world's `sea` and `waterTable`. Still authoring only and stripped: `voxelStructure`, `fogBody`, a
  spline's `voxels.bed`, `shoulder` and `clear`, and the structure overrides files. A water body gains **`source`**
  (boolean; absent: false, a finite body that drains when breached; true: it refills to its level), left out
  canonically when absent.
- **W6 — run-time settle state:** nothing new in saves. The settle's state is its cells, saved as any run-time change
  (save v2, §3.5, shape in the default mask); its active set is rebuilt at load from the saved changes and the shipped
  records.
- **W7 — the far liquid channel** (`far.json` format 3 → 4): the cache's `liquid` record (`version`, and per kept level
  its region files, nodes and bytes) names `Q<level>/` region files of the far layout, a node's entry its channel blob
  (zstd-packed where smaller, as baked bricks are): u8 version 1; u8 palette length n (≤ 255); n voxel material ids
  (u16 LE); then the node's edge × edge columns, rows of z then x, each a u16 LE: the low byte the liquid surface's
  height in eighths of the node's cell above its bottom (0–255 over a 32-cell node), the high byte the liquid's place
  in the palette (0: no liquid tops the column). A node with no liquid on top stores nothing. Every kept level is
  listed once written, so a level without liquid reads as built. **What it holds** (built since 49b.3, with the
  cache's nodes): a cell column's top is its highest cell that is a far body or a liquid with a fill and a material
  (air, gas, openings and cover cells are seen through); a column of the lowest kept level (2 m) holds liquid where any
  of its cell columns' tops is a liquid, at the highest such surface (cells + fill ÷ 15) in that liquid, in the node
  holding that top cell (a full top cell on the node's top face reads 255); a coarser level's column takes the highest
  of the 2 × 2 columns under it over both child rows (its height half the child's eighths, rounded). The sea is in it
  where the far build composes it. **Version 2** (TOP W4, fix batch 4; reviewer's verdict): after the columns, the
  edge × edge columns' **depth** bytes in the same order, each the column's liquid surface less its bed (the highest
  far-body cell under the liquid's top, read on down past it; its top face) in 0.25 m steps
  (`FAR_LIQUID_DEPTH_STEP_M`): 0–254 (254: 63.5 m or deeper), 255 no bed in reach and every column without liquid; a
  lowest-level column the mean of its cell columns holding its liquid, a coarser one the mean of the child columns
  under it holding its liquid, 255 left out of a mean unless all are. The step is the channel's alone
  (`FAR_CACHE_FORMAT` stays 7): no version-1 blob is read; a cache whose `liquid.version` is not 2 is stale and built
  again once (the column files' keys hold the version). A cache without the `liquid` record (format 3, or format 4
  written before 49b.3) is stale and built again whole. A change that moves only liquid rebuilds only the channels of the node columns over
  its chunks (and their ancestors), never the nodes or their bricks. Shipped as the cache is (the
  catalog row's `far.files` lists `Q<level>/` files beside `L` and `B`, and `sea.bin`); the run-time node source reads
  past them. `@thirdlight/voxel` `encodeFarLiquidChannel`, `decodeFarLiquidChannel`; workspace
  `writeFarLiquidChannels`, `FarCacheReader.liquidChannel`.

### 3.11 Fog: F1–F6 (owner, approved 2026-12-07 with plan 51 §3 and its delegate's verdict, `docs/briefs/formats-51.1.md`)

No voxel record, region file or edit command changes. F1 (a gas material's `lit`, `glow`, `noiseMetres`,
`interactive`, `regrowSeconds`) is in the [render spec](voxel-render-spec.md) §1 and `format-versions.md`'s project
schema row; F3 (the gas part's density data, derived 42) in §3.7; F4 (the quality tier table's `fog` row) and F5 (a
fog volume's `color` and `density` written by a script) are engine settings and run-time state; F6 (a fog body's
`patchiness` and `patchMetres`) is in `format-versions.md`'s project schema row. Built 51.1–51.6.

- **F2, the far cache's gas channel (format 5; built 51.6).** `@thirdlight/voxel` `far-gas.ts` (bytes),
  `far-gas-build.ts` (the rules), workspace `voxel-far-cache.ts` (manifest, reader, files) and
  `voxel-far-gas-build.ts` (the rebuild after a gas-only change). **Manifest**: `far.json` gains
  `gas: { version, levels: [{ level, regions, nodes, bytes }] }`, region files of the far layout in `G<level>/`;
  every kept level is listed once written, so a level without gas reads as built. **A node's entry** (zstd-packed
  where smaller): u8 version 1 (`FAR_GAS_CHANNEL_VERSION`), u8 palette length n (≤ 255), n voxel material ids (u16
  LE), then the node's edge × edge columns (rows of z, then x), 4 bytes a column: u8 **bottom** and u8 **top** in
  eighths of the node's cell above its bottom (a top on the node's top face reads 255), u8 **mean density** (the run's
  cells' mean density as a share of the full 15, × 255), u8 **palette index** (0: no gas, the other three 0). A node
  without gas stores nothing. **What it holds**: built from **level-0 cells** with the cache's nodes (the chunks the
  far build reads anyway; the world grid's own cells, so a structure grid's gas is not in it). A cell column's run is
  its highest unbroken stack of gas cells; a 2 m column's run spans the runs of its 4 × 4 cell columns (bottom the
  lowest, top the highest, density the mean over their cells, the gas holding most of the amount, a tie the lower id)
  and lands in the node holding its top cell, clipped at that node's bottom; a coarser level's column takes the
  2 × 2 columns under it over both child rows the same way (heights halved, bottom down and top up, the density the
  mean weighted by each run's height). **Where it is drawn**: from the density window's edge outward, hidden inside
  the window, never from the detail ring's edge. **Reading an older cache**: a format-4 cache reads as format 5 with
  no `gas` record and is stale ("no gas channel: built again with it"): every world's far cache is built again once.
  **After a gas-only change** (a fog stroke, a fog body written, their undo): only the gas channels of the node
  columns over its chunks (read whole) and their ancestors are built again, nodes, bricks and the liquid channel
  untouched, and the manifest moves to the world's revision; the nodes keep the gas cells they were built with, read
  by no draw (D782). **Refused**: a blob of another version, a length that disagrees with its edge and palette, a
  palette index past the palette (the cache is built again). Derived: never edited, never committed. **Shipped** as
  the cache is (the catalog row's `far.files` lists `G<level>/` files beside `L`, `B`, `Q` and `sea.bin`).
  `encodeFarGasChannel`, `decodeFarGasChannel`, `FarGasTops`, `farGasParent`, `farGasLevels`, `farGasBoxes`;
  workspace `writeFarGasChannels`, `FarCacheReader.gasChannel`, `rebuildFarGas`.

### 3.12 The layer stack: L1–L9 (owner, approved 2026-12-11 with plan 56 §4 and its delegate's review, `docs/briefs/review-plan-56.md`)

A world grid's voxels are, in the editor, the compiled result of an ordered stack of layers; the compiled result stays
the world grid's region files in `grid-0/`, which every reader keeps reading, and an export ships them and no layer
file. All add-only: no region file, chunk codec or record value form version moves. Built 56.1 (`@thirdlight/voxel`
`layers/layer-format.ts`, `layers/column-grid.ts`, `layers/sculpt-stores.ts`, `layers/layer-key.ts`,
`layers/edit-layer.ts`; workspace `voxel-world-layers.ts`, `voxel-layer-files.ts`).

- **L1, the stack in `world.json`** (inside format 3, as `props`): `layers`, bottom to top, each
  `{ id, kind, name, on, files, mask?, settings }` in that field order, and `nextLayer` (the next id given; ids are u32,
  never reused in a world). Written after `props`, before `grids`; both absent or both present; absent, the world is a
  base-only stack and its manifest is written byte for byte as before. Kinds: `base`, `sculpt`, `height`, `paint`,
  `stamp`, `spline`, `props`, `heightmap`, `biome`, `groups` (unknown kinds refused). The base is id 0, first and only first;
  the props row at most once and last; at most one `groups` layer, directly under the props row; at most one spline layer; ids each once and below `nextLayer`. `name` 1–64
  characters, not blank. `files`: the layer's files in `layers/<id>/`, sorted, each once, by kind: region file names
  (`r.*`) for `base`, `r.*` and `d.*` for `sculpt`, `c.<x>.<z>.vxc` for `height`, `paint`, `heightmap` and
  `biome`, `stamps.json` for `stamp`, none for `spline`, `props` and `groups`. `mask` (2D kinds only: `height`, `paint`,
  `heightmap`, `biome`): `{ on, files }`, its `m.<x>.<z>.vxc` grids. `settings` by kind, exactly these fields:
  `paint` `{ depthM }` (> 0); `heightmap` the import's spec (`image`, `metresPerPixel`, `origin`, `heights`,
  `noData?`, `material`, `size?`, as `importHeightmap` reads it) with `digest` (the image's, 64 hex) and `bottom`
  (metres); `biome` `{ blend: { widthM ≥ 0, jitterM > 0, seed u32 }, biomes: [{ id, biome }], nextBiome }` (ids u16,
  1 … `nextBiome` − 1, sorted, each once, 0 = none and never listed; `biome` a resource id; `nextBiome` keeps an id
  from being given twice, as `nextLayer` does); `groups` `{ seed u32, groups: [{ material, members: [{ material,
  percent > 0, patchM 1 … 512 }] }] }` (groups by material, one each; a group's members each once, never its own
  material, their percentages at most 100 together); `{}` for the rest. Hand edits land only on manual kinds (`sculpt`,
  `height`, `paint`, `stamp`; the kind table's `manual` column, `isManualLayerKind`).
- **L2, a layer's folder** `layers/<id>/` beside `grid-0/`: the files its entry lists. A listed file missing or
  unreadable is damage, never empty; a region column with no file is one where the layer passes.
- **L3, a sculpt layer's two stores.** `r.*.vxr`: the cells it writes as something (region file v2, form 2, world
  grid cells, header grid id 0: any non-air cell is a written cell). `d.*.vxr`: the cells it writes as air (region
  file v2 whose cells are air or the one value `LAYER_DUG_VALUE`, a whole terrain cell of material 4,095; any other
  value refused on write and on read, `checkDugStore`, as `checkPropOverlayStore` does). No cell is set in both,
  refused on write and on read (`checkSculptStores`). A region file's name takes its first letter from the store
  (`regionFileName(…, prefix)`, `r` or `d`); a dug-out chunk is a 12-byte uniform entry. Store, staged write,
  canonical bytes, range reads and undo images are the region file's own.
- **L4, column grid `TLVC` v1** (`COLUMN_GRID_VERSION`): a 2D layer's source (or mask) over one region column,
  tiled like a region file. 80-byte header: magic, version, chunk edge (a tile's side in cells), cells a sample
  covers (1, 2, 4), compressor (0 none, 1 zstd), tiles a side, channel count n (1–4), n channel types (u8, u16, i16,
  i32), the world id, layer id, rx, rz, the n channel defaults (i32; what an absent tile holds, where the layer
  passes), the count of channel 0's distinct values over the region (≤ 64 listed, absent tiles as their default;
  255: more), entry count, data bytes, a CRC of the list and table and a CRC of the header. Then the distinct
  values (i32, ascending) and the table: 20 bytes an entry sorted by tile (tz · side + tx): u16 tile, u8 kind
  (1 uniform with its n values, 2 stored with length and CRC, 3 stored raw), u8 0. Stored tiles follow in table
  order, each its own frame of the channels one after another, side × side samples, x fastest; raw only when
  compressing does not make it smaller. Canonical: a tile of one value is a uniform entry, a tile of the defaults is
  absent, a file with no entry is not written (no file: the layer passes); equal content gives equal bytes in any
  order. The reader refuses another world, layer, region, edge, sample size, channel layout or default, damage, and
  a non-canonical table, naming the field; a stored tile whose CRC fails throws, never reads as the defaults. The
  tile is the evaluator's unit, the undo's column tile and the dirty box's unit. A uniform region is a file with a
  table and no data, listed like any other.
- **L5, channels by kind** (`HEIGHT_GRID`, `PAINT_GRID`, `HEIGHTMAP_GRID`, `BIOME_GRID`, `MASK_GRID`): `height`
  delta i16, target i32 (both in height steps: the surface fields' unit, `LAYER_HEIGHT_STEPS` = `SHAPE_FULL` steps a
  cell), weight u8, at 0.5 m; `paint` material u16, weight u8, at 0.5 m; `heightmap` level i32 at 0.5 m: the image's
  surface sampled under the column as an import samples it (bilinear over the samples with data, snapped), in
  `HEIGHTMAP_STEP_M` (1/4096 m) from 0 m, default −2³¹ (no data, or outside the image: the layer passes there): the
  image read once at the world's columns, written when the layer is set, so a fold reads files only; `biome` u16 (an
  id of L1's table) at 1 m; mask weight u8 at 0.5 m whose default is 255 (an absent mask tile is the whole weight, so
  a mask switched on changes nothing until painted); every other default 0.
- **L6, `compiled.json`** beside `world.json` (committed): `{ "format": 1, "regions": { name: key } }`, names
  sorted, two-space JSON; each compiled region file's content key. Absent: the compiled result equals the base.
  Written after the region files, at a region's completion and at settle. **A content key** (`layerContentKey`) is
  the SHA-256 of a canonical text of the evaluator's version (`LAYER_EVALUATOR_VERSION`), each layer's entry under
  the region in stack order (id, kind, on, mask on, settings), the digests of the source files read (sorted; null for
  an absent one), the resources and images read and the media records in reach; never a revision counter.
- **L7, a cache below a layer**: region file v2 bytes and `keys.json` (L6's form) in the project's
  `cache/voxel-layers/<world>/<id>/` (derived, git-ignored); a key that differs or does not read is a miss, rebuilt.
  `LAYER_CACHE_BUDGET_BYTES` = 1 GiB a world.
- **L8, commands.** Stroke command v8: optional `layer` (a u32 id; absent: the world's edit layer), refused on a
  structure grid's stroke (see *Stroke command v8* in §3.3). `editLayer` v1 (`canonicalEditLayer`): `{ v: 1, world,
  layer, op, dabs, radius, rim, strength?, material?, biome?, target? }`; ops `raise`, `lower` (`strength`: height
  steps, 1 … 32,767, required), `smooth`, `flatten` (`target` in height steps, required), `paint` (`material`),
  `erase`, `maskPaint`, `maskErase` (`strength` 0 … 1, absent 1, a whole one left out), `biome` (`biome` ≥ 1);
  `dabs` x z pairs in cells inside the world, `radius` > 0, `rim` 0 … radius; unknown fields refused per op.
  `EDIT_LAYER_OP_TARGET` names the kinds each op edits.
- **L9, undo record v3**: chunk kind 3, a column tile (§3.4).
- **Refusals of a voxel stroke naming a layer** (the command layer, `strokeLayerRefusal`): a generated layer
  (`base`, `heightmap`, `biome`, `spline`, `props`; id 0 on a world with no stack) `layer_not_manual`; a `height`,
  `paint` or `stamp` layer `layer_wrong_kind`; an unknown id `layer_not_found`. In a layered world only the compile
  writes `grid-0/`: a stroke there is refused `layer_not_built` until sculpt layers take strokes.

### 3.13 The far cache's region columns: L11 (owner, approved 2026-12-11 with plan 56 §4; built 56.14)

- **What.** Far cache format 7 keeps each region column's build in `columns/c.<rx>.<rz>.far` inside the cache
  folder (`@thirdlight/workspace` `voxel-far-build.ts`): its kept nodes at every level up to the column level (the
  region entries as the level files store them) and its lowest nodes' liquid and gas channels (their blobs, §3.10,
  §3.11). Bytes: `TLFC` (u32 LE), version u8 (`FAR_COLUMN_FILE_VERSION` 1) and three pad bytes, the column's content
  key (32 bytes, SHA-256), rx and rz (i32 LE); then one zstd frame holding the level count (u8) and per level its
  number (u8), its entry count (u32) and each entry (cx, cy, cz i32; kind u8 0 uniform with its u32 value, 1 stored
  raw, 2 stored packed, each with a u32 length and its bytes), then the liquid channels and the gas channels (count
  u32; per channel the node's level u8, nx, ny, nz i32, the blob's length u32 and the blob).
- **The key** (`farColumnKeys`): a digest of the build's versions (far cache format, column file, liquid and gas
  channel blobs, the lowest level, the world's id, edge, footprint and layout, the sea's spec), each of the column's
  region files of the world grid and its prop overlay (path and the digest of its bytes), what the placed structure
  grids put over the column (their place and stored entries) and the sea mask's bits over it. Never a revision.
- **Use.** A build (into `<cache>.building/`) keeps every column file there whose key matches, takes from the cache
  in use every column file whose key matches (a hard link) and the bricks files of level files whose bytes are
  unchanged and whose nodes no changed column reaches (`farBrickDirty`), and builds the rest; levels are written from
  the column files a level file group at a time. The files are never listed in `far.json`, never read by a page and
  never shipped. A rebuild after an edit removes those over the chunks it was given before it writes anything, and the
  next build makes them again: a change taken back would make an old file's key match again, and the build would keep
  bricks baked while the column beside it held something else.
- **Older caches.** A format-6 cache (no column files) is refused and built again once.

### 3.14 The biome resource: L10 (owner, approved 2026-12-11 with plan 56 §4; built 56.16)

- **What.** `content.biomes`, each its own resource file `assets/biomes/<id>.biome.json` (`@thirdlight/project-model`
  `biome.ts`): `{ biomeFormat: 1, biomeId, name, colour ("#rrggbb", lower case), depthM (0.5–16 m, whole cells),
  rules: [{ material (voxel id), conditions? }], fallback (voxel id) }`. The conditions are the scatter's
  (`DressingConditions`), canonicalized as a scatter's are; the rules keep their order (the first that holds wins).
- **Refused.** Any other `biomeFormat` (a newer one `biome_format_unsupported`), unknown fields, and a rule naming a
  condition not answered below the media tail (`DRESSING_ANSWERED_BELOW_TAIL` false: `wetness`, `waterDepth`,
  `construction`) by name, `biome_condition_refused`. `setBiome` also refuses a material id the biome newly names that
  no terrain or construction material holds (`reference_missing`); one it named before stands, listed in Problems.
- **Use.** Authoring only: never shipped, no address. A biome layer's id table names it (L1); a world ships its voxels.

---

## 4. Requirement traceability

Every R-id from [voxel-format-requirements.md](voxel-format-requirements.md), mapped to where this spec serves it.

**Evidence** names the plan's results subsection and the tests:
- `tools/voxel-bench/`: `harness`, `worlds`, `region`, `edits`, `stream`, `derived` (`.test.ts`);
- `packages/voxel/src/`: `stream-core`, `palette-store`, `brick-layout`, `coords`, `dense-store` (`.test.ts`).

**Status:**
- *served*: built and measured as a DRAFT;
- *partly*: built in part;
- *replaced*: an owner choice;
- *superseded*: by §7a;
- *later*: not yet served, with the sub-phase that serves it.

| R-id | Spec | Evidence | Status |
|---|---|---|---|
| R1 | §1 replacements, §5, §7 | decision log, "for the owner" entries (45.2a, 45.2b, 45.3, 45.5b, 45.6); owner 2026-11-02 | served; replacements accepted by the owner |
| R2 | status line | owner review 2026-11-02 (45.10a) | revised as the owner asked; approval of the revised draft pending |
| R3 | §3.1, §3.2, §3.8 | `format-rules.test.ts` (codec and region steps, newer refused), `region.test.ts`, `edits.test.ts` (save upgrade step) | served (45.7d: codec, region and manifest steps) |
| R4 | §3.2 damage and manifest, §3.4 | 45.3, 45.4, 45.7d; `region.test.ts`, `edits.test.ts` (repair, carry-over), `voxel-world.test.ts` (a listed region gone is damaged) | served |
| R5 | §3.1 header, §3.2 world id / grid id, §3.5 save world | 45.2a, 45.3, 45.7d; `format-rules.test.ts`, `edits.test.ts` | served (45.7d: every reader checks the tile it expects) |
| R6 | §3.3 one apply | 45.4; `edits.test.ts` | served at format level; command op wiring in 46a/47c |
| R7 | §3.4, §3.6 budgets, §2.2 material width | 45.4, 45.5a, 45.7d | served (material ids 23 bits, a format width; owner to confirm) |
| R8 | — (the format has no generator) | test worlds are bench-only | served |
| R9 | §2.1 | `coords.test.ts` | served |
| R10 | all | — | later: 48 retires the old systems |
| R11 | §2.2 | 45.1, 45.2a (plane costs), 45.10a (value v2 before → after) | served: the value v2 (owner 2026-11-02) |
| R12, R13 | §3.7 (classes are derived, not stored) | 45.6; `derived.test.ts` | superseded (§7a) |
| R14 | §2.2 role + shape; §3.7 terrain rule set | 46b.2 (terrain features from role and shape; `derived.test.ts`) | partly: terrain slope cases built in 46b; roof and stair cases in 46c (the stored role tells roof, stair and terrain apart; no orientation) |
| R15–R17 | §3.1 | 45.2a, 45.2b; `palette-store.test.ts`, `brick-layout.test.ts` | served |
| R18 | §1 replacement 1 | 45.2a, 45.2b | replaced (owner accepted 2026-11-02) |
| R19 | §2.2, §3.1 | 45.2a | served |
| R20 | §3.1 planes, zstd 3 | 45.2a, 45.2b codecs | served (record palette, planes at rest) |
| R21 | §3.1 `voxelAt` | 45.1, 45.2a; `harness.test.ts` (dense oracle) | served |
| R22 | §2.1 (32³) | 45.2b | served |
| R23 | — | — | superseded by R15–R20 |
| R24, R25 | §2.2 liquid role + fill level | 45.1 worlds (lakes, ponds, cave water) | served |
| R26 | §2.2 reserved bits | — | later: shoreline O15 in 49 (first candidate for the reserved bits) |
| R27, R28 | §2.2 material (12 bits) | 45.10a | partly: id width set by the owner (4,096 a world); the material model is 46d's |
| R29 | §3.3 stamp | 45.4; `edits.test.ts` | served (voxelizing at import is 47b) |
| R30–R32 | §2.1 grid ids; F1 (the record) | 47a.3; `structures/*.test.ts`, `tools/voxel-bench/structure-house.test.ts` | partly: the generator (voxels a pure function of the record, material swap material ids only, scale, wings, storeys) is built; the component and its commands are 47a.4 |
| R33, R34 | §3.5 TLVO, fit rule | 45.4, 47a.3; `edits.test.ts`, `structures/regenerate.test.ts`, `structures/fit-rule.test.ts` | served; regenerate-all as a function (47a.3), its command and undo step 47a.4 |
| R35 | §3.5 (overrides not in region files) | 45.4 | served |
| R36–R39 | §2.1, §3.2 grid id, own folder | 45.3; `region.test.ts` | partly: streaming per grid untested (46a); transform 47a |
| R40 | §3.7 per grid | — | later: 46a/46e |
| R41, R42 | — | — | later: 49 (sea level is world metadata) |
| R43 | §3.3 commands | — | later: 47a |
| R44 | §3.7 prop channel only | 45.6 | served |
| R45 | — | — | later: openings in 46c/47a, portals in 46e |
| R46–R48 | §3.2 | 45.3 | served |
| R49 | §2.1 bounds | 45.1 vertical world, 45.3 | served |
| R50 | §1 replacement 2 | 45.3 | replaced (owner accepted 2026-11-02) |
| R51 | §3.1, §3.2 canonical bytes, §3.3 cell lists | 45.3, 45.7d; `region.test.ts` (equal bytes by edit order), `format-rules.test.ts` (crafted bytes refused) | served (caveat: zstd build, §3.2) |
| R52 | §3.2 ranges | 45.3; `region.test.ts` (HTTP range) | served |
| R53 | §1 git | 45.3 repo growth | served (no LFS) |
| R54 | §3.7 | 45.6 | served |
| R55 | §1 sizes | 45.3 projection | served (projection; no 10 km world built) |
| R56, R57 | §3.3, §3.4 | 45.4 | served; room op 47a, copy/paste 47c.4 (C2, the `copy` kind of command v4) |
| R58 | §3.3, §3.6, §3.7 | 45.4–45.6; slice 45.7a (§6) | partly: physics, nav graph and light in 46a/46e |
| R59, R60 | §3.5 TLVS | 45.4; `edits.test.ts`, `stream.test.ts` (apply on load, mismatch) | served |
| R61 | — | — | later: 49 (O18) |
| R62, R63 | §2.1, §3.6 floating origin | 45.5a; `stream-core.test.ts` (precision) | served |
| R64 | §3.6 budget | 45.5a, 45.5b | served for voxels + derived; colliders, light, textures in 46 |
| R65 | — | — | later: 47c |
| R66 | §3.6 export delivery | 45.5b | partly: wider reads + prefetch accepted by the owner, D432 tuning and the browser cache in 46a |
| R67–R69 | §3.6 | 45.5a, 45.5b; `stream-core.test.ts`, `stream.test.ts` | served |
| R70 | package rule | 45.1b; `stream.test.ts` (worker bundle passes the export scan) | served (default, owner to confirm) |
| R71 | — | — | later: deferred scatter |
| R72 | §3.7 | 45.6 (worker = main thread, deterministic) | served |
| R73, R74 | §3.7 terrain mesher, base surface, roof mesher, [kit page](voxel-kit-format.md) *Kits: edges, roofs and damage* | 45.6, 46b.3b–46b.5, 46c R1–R6b | served (catalogue `edges-draft` v3, 17 slots, role spec v1): every flat face from the voxels, roofs as planes, pieces only on edges, corners, roof edges and the faces round damage holes; D482 open |
| R75–R77 | [kit page](voxel-kit-format.md) rule set `edges` v3; §3.7 consumer tables (forms) | 45.6, 46c.5, 46c R1–R3; `derived.test.ts`, `case-forms.test.ts`, `collision.test.ts`, `kit-house.test.ts`; slice proof 45.7 (§6) | served: one evaluation (classes, cases, edges, roof words, forms); consumers from forms and voxels, roofs collide as ramps; D497, D502 (pass costs) open |
| R78, R80 | — | — | superseded by R77 |
| R79 | §1 replacement 3 | 45.6 | replaced (owner accepted 2026-11-02) |
| R81 | §3.7 render solid (density ≥ 128) | 45.6 | served |
| R82 | §3.7 occupancy, chunk-tree flags | 45.6, 45.7d; `derived.test.ts` | served (chunk, brick and tree-node flags) |
| R83 | §3.7 dependency | 45.6 | superseded by Q-c |
| R84, R85 | §3.7 mips | 45.6; `derived.test.ts` | served (no paint layer, O16 closed) |
| R86 | [kit page](voxel-kit-format.md) edge pieces | 45.6, 46c.4, 46c R3, 46c.16b | served: edges one instance a lattice edge, no merged runs; beams/banisters moved out of the voxel phases by the owner (2026-11-05/06), run sections removed; D485 (draws) open |
| R87 | [kit page](voxel-kit-format.md) §3.9 `trimLayout` / `sheetLayout` (optional), slot rotation, kit check T1–T7, T9, T10 | 46c.8, 46c R3b, R5, R7, 46c.16b, 46c.16k | served: trim optional per kit, U along an edge's world axis (the mesh axis its slot rotation turns onto it); texture layout v1 (owner 2026-11-06); D507 fixed |
| R88, R89, R111 | [render spec](voxel-render-spec.md) §3 relief part, §2 wetness, §5 trace | 46d.1a–46d.6d | served in 46d (plain collision; wetness R111); near faces carved by the GPU on trial since 2026-12-27, off on every tier |
| R90 | §3.7 levels (pieces at L0 only); [kit page](voxel-kit-format.md) levels (`relayRoofs`) | 46b.9, 46c.6, 46c R6b, 46c.16a; `kit-pieces.test.ts`, `roof-mesher.test.ts` | served as revised (owner 2026-11-05: two detail states): pieces at L0, flat voxels from L1, no low meshes; coarse roofs re-laid; D479 open |
| R91 | §3.7 surface vertex v2, shader data on the GPU | 45.6, 45.10b; `voxel-surface.test.ts`, `voxel-world.e2e.ts` | replaced (owner 2026-11-02): vertices carry no material; the shader blends from the shader data |
| R92 | §3.7 shader data, surface shader | 45.10a, 45.10b; `derived.test.ts`, `stream.test.ts` | served: blending in the shader, triplanar in world space for terrain, construction from the build grid in metres (4 m repeat, 46c R4); no paint layer (O16 closed) |
| R93–R96 | §3.7 prop channel | 45.6; `derived.test.ts` | served |
| R97–R99 | — | — | later: 46e |
| R100 | §3.7 nav | 45.6 | partly: the walk graph is 46e |
| R101, R102 | §2.2 role | — | later: 46e/47b/47c (roles stored, owner 2026-11-02) |
| R103 | §3.7 light coverage | — | later: 46e / camera |
| R104 | — | — | later: 46e (O19) |
| R105 | §3.7 collision | 45.6 | partly: Rapier churn in 46a |
| R106 | — | — | later: 48a |
| R107 | §3.6 sections, atomic swap; §3.7 seams (an edit's swap waits for its seams) | 45.10c, 46a.12, 46b.7b; `stream.test.ts`, `voxel-world.e2e.ts`, plan **45.10c** (blast benchmark) | partly: local 1–4 m blasts the next frame, 8 m 2–3 frames (46a.12); the mesher misses its 0.1–0.2 ms budget (207–307 µs a 16³ section with the rules; the edge passes 204 / 345 µs and the roof mesher 193 / 418 µs p50 / p95 in 46c R6, D497, D502); a damage (integrity) edit re-derives the sections within R in one swap; an edit in the level-1 ring swaps whole with its drawn nodes, 1–4 frames locally (1–4 m), 2–5 at 8 m (46b.11c) (requirements §5) |
| R108 | §3.7 terrain rule set, terrain mesher | 46b.1–46b.5, 46b.10; `mesh-cases.test.ts` (the `features` hard-case world, goldens), `derived.test.ts` (conformance), `collision.test.ts` | served: rules with radius 2 and conformance, the hard cases closed with every probe kept; D463 (tall far terrain) open |
| R109 | §3.7 terrain, levels, seams and LOD selection | 46b.6a–46b.9; `mesh-cases.test.ts`, `derived.test.ts`, `stream.test.ts`, `lod-select.test.ts`, `level-materials.test.ts`, `voxel-chunk-view.test.ts`, `voxel-world.e2e.ts` | served with limits: rings, seams, one blend, pieces at level 0 only (46c.16a); D462 (a cave saddle) and D463 (level 2 not drawn, tall far terrain) open |
| R110 | — | — | later: 46e |
| R112 | §3.7 projection (4 m grid tile), [kit page](voxel-kit-format.md) §3.9 `trimLayout`, [render spec](voxel-render-spec.md) §2 | 46c R4, R7, 46d.4a | served: faces and roofs grid-mapped (construction 4 m, terrain 2 m) from wall / floor / ceiling texture arrays, trim only for pieces that opt in; texture layout v1 |

**Not served yet, and where each goes:**
- **46a:** R10 (with 48), R30–R32, R40, R43, R45 and R65, together with 47a/47c.
- **46a / 46d:** R66 browser cache, R105 Rapier churn.
- **46b / 46c:** R14 (R73, R74, R86, R87, R90 served in 46c with the v1 edge catalogue; R88, R89 served in 46d).
- **46d:** R27 and R28 served (material record, 46d.3a; [render spec](voxel-render-spec.md) §1, §5).
- **46e:** R97–R101, R103, R104 and R110.
- **46b.11 / performance phase:** R107's remaining frames and the mesher budget; D462, D463 for R108/R109.
- **48a:** R106.
- **49:** R26, R41, R42 and R61.

---

## 5. Defaults chosen, owner to confirm

There are 44 such entries in the plan's decision log (§7). One line each, grouped by area. **Owner 2026-11-02:
every remaining default below is accepted** (the world layout and scale, the editing rules including
`world_changed` refuse-after-reload, and the rest); entries 6, 8, 38, 39 and 44 are replaced by the value v2
(§2.2), entry 3's decoder stands. M7, D433 and D434 stay later work.

**Process and tooling**
1. Staging backend: `tools/staging.sh`, a transient unit on 127.0.0.1:4180/4181, its own data root, a 6 GB cap (45.0).
2. Voxel code lives in `packages/voxel` (`@thirdlight/voxel`), pure; Node tooling sits in `tools/voxel-bench/` (45.1b).
3. fzstd 0.1.1 is pinned and is the proposed worker decoder (it ships in the editor bundle; 45.2b). lz4js was measured and dropped (45.8b).
4. The browser streaming page reads from the bench's own range server, not staging (45.5b).

**Coordinates and record**
5. Integer cells: x, z ±32,768 and y ±8,192; chunk key below 2^35, y fastest inside a chunk (45.1b).
6. ~~`VoxelRecord` fields and widths, category set, orientation~~ → owner 2026-11-02: the value v2 (material 12, role 4, shape 4, wetness 3, 9 reserved; no orientation; §2.2).
7. Vertical bounds are the coordinate bounds; the format stores no world base or height; stacks are aligned at y = 0 (45.3).

**Chunk store and codec**
8. ~~Only surface voxels store a density byte~~ → owner 2026-11-02: the shape (16 fill levels) is inside every value (§2.2).
9. Palette ids at 0/1/2/4/8/16 bits; a uniform chunk is one number in the index; palettes narrow with hysteresis (45.2a).
10. The 45.2 pick: record palette, 4³ bricks in memory, packed body + zstd 3 at rest (zstd 19 for exports), 32³ (45.2b).

**Region files and git**
11. Region file v1 layout: 64-byte header, sorted 12-byte entries, uniform chunks inline, canonical bytes (45.3).
12. 256 m tiles stay (512 m: 4× rewrite per save) (45.3).
13. Structure grids use the same container: own folder per grid id; the transform is not in voxel files (45.3).
14. No Git LFS; run `git gc` after saves/commits (45.3).

**Edits, undo and saves**
15. Stroke command v1: one command per stroke, plain JSON, one deterministic apply (45.4).
16. Undo is the before-state per changed chunk; a 64 MiB memory budget spills to disk; redo re-applies (45.4).
17. Save v1: changed chunks only, 16-byte base hash, one zstd stream, append-only upgrades, the game picks on a mismatch (45.4); every entry keeps the player's changed cells (45.8a, item 42).
18. Structure overrides: a per-cell delta stored with the structure record; absorbed / kept / misfit (45.4).
19. The caller orders repair sources; an unrepaired chunk stays unloaded and is carried over verbatim (45.4).
20. Dirty tracking: per-chunk versions, snapshot commits, one save job per file, late commits refused (45.4).

**Streaming**
21. Job contract v1: four kinds, lanes edit > near > far, input-stamp staleness, R per job, chunks moved as memory arrays (45.5a).
22. One streaming budget per tier (256 / 512 / 1024 MiB); the default ring is 192 m and ±96 m (45.5a).
23. Eviction farthest first among clean chunks down to 95 %, resuming below 85 %; dirty chunks are never evicted (45.5a).
24. Floating origin re-bases past 1,000 m per axis, snapped to the grid's chunk edge (16 m at 32³), with synchronous listeners (45.5a, 45.7d).
25. Workers keep no world state; pool size, queue bound and timeouts are settings (45.5a).
26. Pool size `min(4, hardwareConcurrency − 2)`, at least 1 (45.5b).

**Derived data**
27. Derived data v1: one versioned assembly evaluation, consumer tables, pluggable rule sets (45.6).
28. Apron depth = the rules' radius + 1; results record their rules; one rule set per streamer (45.6).
29. Light coverage as bits + a partial list (bricks if 46e's tracer needs O(1) access); placeholder coverages (45.6).
30. Collision input as boxes in 1/16 cell + the ground trimesh; nav input as blocking bits + standable cells (45.6).
31. ~~Mesh buffers: 20-byte vertices with material slots~~ → owner 2026-11-02 (45.10b): 12-byte vertices (position, normal), no material; u16/u32 indices, two surfaces, 8-byte instances with `replacesBase` and a reserved u16.
32. Voxel mips: a node has the chunk's form; fill the share of solid, role by priority (bodies by cells: half the parent or two sheet cells, 46b.9), the surface's material (46b.8c); stale ancestors rebuilt lowest first (45.6); a node derives through the chunk derive and records its level (46b.6a); pieces at level 0 only, none coarser (46b.9, two detail states 46c.16a).
33. Prop lighting channel: a coverage byte a cell, rebuilt from the prop list, never saved (45.6).

**Format gaps closed (45.7d)**
34. Readers name the tile they expect; another world, grid, layout, edge, footprint or region is refused (45.7d).
35. Codec and region upgrade steps: add-only registries keyed by the version lifted from; region steps lift the
    index only (45.7d).
36. World data has one encoding; the measurement encodings are read only by the bench entry (45.7d).
37. Set/dig cell lists in x, z, y order, each cell once (45.7d).
38. ~~Material ids 23 bits~~ → owner 2026-11-02: 12 bits, 4,096 a world, u16 at rest (§2.2).
39. ~~Orientation, one of 24 rotations~~ → owner 2026-11-02: not stored (§2.2).
40. The world manifest lists its region files; a listed one that cannot be read is damaged, an unlisted one air
    (45.7d).
41. Chunk-tree flags from the chunks' derived occupancy; undo answers carry their edit's box (45.7d).

**Review fixes (45.8a)**
42. Every save entry records the player's changed cells (a delta, or a whole-chunk form plus a changed-cell mask,
    the smaller); `save` on a changed base writes only those cells (45.8a).
43. The base hash covers the base form, frozen as the chunk codec v1 canonical bytes of the content, whatever codec
    version stores it (45.8a).
44. Raw values carry a record value form in region, undo, save and override bytes (45.8a); owner 2026-11-02: form
    2 is the value v2, O16 needs no bits (no paint layer), O15 is the first candidate for the reserved bits.

**Sections and swaps (45.10c, after the owner's review; owner to confirm)**
45. Derive sections of 16³ in the slice page (the streamer's default stays the chunk edge until 46a sets it); 8³ rejected.
46. A section job carries its chunk's payload and apron; an edit's sections split over the workers only while it
    touches fewer chunks than workers; an edit's jobs go out at once within 8 ms of main thread.
47. One group per edit or refresh; held results swap in one task; an edit meeting an open group merges into it; a
    section that cannot be derived now leaves the group.

---

## 6. Slice and assembly proof (45.7a/b, 45.9)

What the formats did end to end on the staging backend (the branch's `dist/`, own port and data root, engine-owned
test worlds), in headless Chrome on the Iris Xe (the low tier) at 1280×720 and the display's 60 Hz cap, on WebGPU and
on WebGL 2. Sources: plan **45.7a thin slice**, **45.7b collision and assembly proof**, **45.9 acceptance**; the
acceptance pictures and reports are in `~/.cache/thirdlight-phase45/acceptance/` (README for the owner). Everything
below is measured or seen in screenshots that were looked at; what was not is listed under limits.

**The slice.** The test world is the hilly generator's 512 m square with a wall, a beam one cell out behind it and a
banister (rail on posts) on a levelled pad, written as 8 stacked region files (1.5 MB, 6,900 stored chunks). The page
`/voxel-world.html` reads the world's manifest, then chunk bytes by HTTP range from the region route; 4 module
workers decode (fzstd) and derive (placeholder rules, R 2, apron 3); the main thread meshes, draws through the
engine's renderer factory and builds one static Rapier body per derived chunk. Edits are stroke commands
(`editVoxels`, `undoVoxels`) on the command route; the page never applies an edit itself, it re-reads the chunks the
answer names and re-derives the chunks within R + 1 of the answer's cell box.

| Measured (45.9, 3 rounds a renderer; 45.7a/b agree) | WebGPU | WebGL 2 |
|---|---|---|
| 30 s orbit, frame p50 / p95 / max, missed | 16.7 / 16.7 / 16.8 ms, 0 of 1,799 ×3 | 16.7 / 16.7–16.8 / 16.8 ms, 0 of 1,799 ×3 |
| 160 m flight out and back (12 m/s, 27 s) | 16.7 / 16.7–16.8 / 16.8 ms, 0 of 1,619–1,620 ×3 | 16.7 / 16.7–16.8 / 16.8 ms, 0 of 1,619 ×3 |
| render() CPU p50 / p95 | 1.2 / 1.5 ms | 1.0 / 1.4 ms |
| Cold fill (ring read, decoded, derived, meshed, collided) | 2.35–2.48 s | 2.38–2.46 s |
| Edit → answer / → collider replaced / → visible, p50 (max), 18 edits | 13 (25) / 40 (54) / 65 (73) ms | 11 (21) / 39 (49) / 64 (71) ms |
| Derive job per chunk p50 / p95 | 0.8 / 4.7–4.9 ms | 0.8 / 4.7–5.0 ms |
| Streaming memory (low tier budget 256 MiB) | 67 MB cold, 84 MB after flight and edits | same |
| JS heap | 133 MB cold, 166–186 MB at the end | 125 MB cold, 168–191 MB at the end |
| Rapier WASM heap (outside the budget, D434) | 126 MB cold, 172 MB after one flight | same |

- The answer is mostly the save: apply 0.2–0.4 ms p50, region file rewrite with the manifest 8.7–9.3 ms p50.
  Collision: 448 bodies (791 colliders, 16.6 MB of geometry, counted in the budget) cold; body add p50 2.0–2.2,
  p95 3.5–4.0 ms; the flight added 372 and removed 282 bodies. Physics results equal on both renderers (0.01 cell).
- **Save and reload:** a fresh page, and a fresh page after a staging stop/start, read revision 20 from the files;
  the voxels under every edit and the derived hashes of the 27 chunks around the scene equal what the edited page had.
- **Files changed behind the backend** (the world folder replaced by an older copy while a page is open): the next
  command is refused `world_changed`; the page reads every resident chunk again and says so in its status line, and
  the edit sent again applies on the checked-out world (both renderers; before the fix the page kept the old world
  and then showed a mix: D438, fixed).

**Wall to beam/banister as neighbouring voxels change** (runtime `set`/`dig` commands, no structure data):
- *Stored intent survives the codec and save round trips:* after the banister is grown, a fresh page from the files
  derives the 5×5×5-chunk window to the same hashes and reads the cells as timber/construction (e2e).
- *Outputs express the cases, per consumer* (`cellOutputs` of the derived chunk): a rail cell is piece rail,
  partial collision box, light 51, nav blocking and not standable on top, 0 base faces; after `set` of the 12 cells in
  the gaps and over the rail (across the x chunk face) it is no piece, full box, light 255, standable on top, 2 base
  faces, and a swept ball stops at its face (z 8.30) instead of passing between the posts to the wall (1.30). `dig` of
  the two wall cells behind the beam (wall chunk, both sides of x 0) turns the beam cells in front (the next chunk in
  z, with no edited cell) into wall stubs (full box, 255); `set` of the stone gives the beam back.
- *Invalidation across chunk faces:* every command re-derived exactly the chunks within R + 1 of its cell box (2 for
  the banister, 4 for the beam cut, 1 for a pit; an undo the same chunks as its edit); after every stage 0 of 125
  derived chunks differed from a fresh derive. Proven in the slice for mesh, collision, nav and light; voxel mips and
  chunk-tree flags in vitest only (`derived.test.ts`), since the page builds neither.
- *Equivalent runtime input gives the same result:* digging the generator's banister and setting the same cells again
  gives every derived hash of the generator's world and byte-identical region files (SHA-256 tags); the same
  arrangement reached by other commands in another order gives the same files and results (45.8b, vitest).
- *Collision follows the edits:* capsules rest on the ground (0.02 cells), wall top (8.02), beam and rail (3.02); a
  capsule dropped over a pit dug after the bodies were built falls in (−2.67), and rests at 0.02 after the undo.

**Limits observed** (placeholder rules and meshes; 46c's catalogue and 46b's mesher replace them):
- Thin stone columns left between dig holes resolve as posts and draw as timber post pieces; a beam that loses its
  wall becomes a floating wall stub (no orphan case); a cut banister end resolves as a timber block; banister and
  fence corners resolve as wall.
- Base surfaces are a quad per exposed cube face; beam, rail and post pieces are stand-in boxes; the ground is the
  reference surface nets, unmerged (0.90 M triangles for the ring cold, 1.13 M after a flight). No materials,
  textures or lighting work.
- Collision bodies cover every derived chunk in the ring (no collision ring); ground is always a trimesh; dropped
  bodies are capsule characters and swept spheres, not free rigid bodies. Rapier's heap is outside the budget and
  never shrinks (D434).
- The proof runs on the world grid only (no rotated structure grid; cross-grid dependencies are the open gap in
  §3.6). Measured on the Iris Xe only (high tier unmeasured), on localhost only (network latency: D432). Voxel
  commands are not on MCP (D433); other open pages do not see an edit (no live feed); undo is per open world, outside
  the project's history.

---

## 7. Gaps found between the code and the plan text

The 45.7 spec item found these gaps; 45.7d closed all ten in code, with tests, and this spec now describes the
code as it runs. Each entry says what changed.

- **G1 — vertex stride. Closed in 45.7d (documented).** A surface vertex is 20 bytes with u8 material slots and 24
  when the chunk's material table has more than 256 slots (`surfaceStride`, §3.7); §5 default 31 said so (45.10b: 12 bytes, no slots). No
  code change.
- **G2 — world id never checked. Closed in 45.7d.** Every reader names the tile it expects: `RegionIndex.parse`,
  `openRegion` and `damagedRegionChunks` take `{expect}` (world id, grid id, layout, chunk edge, footprint, region
  index) and refuse another with a `RegionFileError` naming the field; `RegionChunkSource` takes the world and grid
  id and checks every file it opens (its chunks are then reported damaged, never read); the backend's world checks
  each listed file against its manifest and file name; `readSave` and `applySave` take the world id and refuse
  another world's save before writing anything (§3.2, §3.5). Tests: `format-rules.test.ts`, `edits.test.ts`.
- **G3 — no upgrade path outside saves. Closed in 45.7d.** `CHUNK_CODEC_UPGRADES` and `REGION_UPGRADES` are
  add-only registries keyed by the version a step lifts from (both empty and frozen at v1); every world reader lifts
  older chunk bytes (`liftChunkBytes`) and older region indexes (`liftRegionIndex`, reading chunks by range from the
  file as it is) and refuses a newer version or one without a step; region and save headers accept chunk codec
  versions 1 to this build's. Proved with test-only "version 0" formats and their steps (§3.1, §3.2, §3.8).
- **G4 — canonical form only partly enforced on read. Closed in 45.7d.** The world decoder refuses a packed body
  of one entry without densities (a uniform body) and air with any other field or a density flag, so every byte
  string it accepts is the one its content encodes to (crafted bytes tested, §3.1).
- **G5 — measurement-only options inside codec v1. Closed in 45.7d.** World readers accept only uniform and packed
  record-palette bodies with all planes; column runs, bricks at rest, per-field palettes and dropped planes moved to
  the bench entry (`palette-codec-measure.ts`), which still reads and writes them for re-measurement. World bytes did
  not change (the bench entry writes them byte for byte, tested), so no measured number moved.
- **G6 — `set`/`dig` cell lists not canonical. Closed in 45.7d.** `canonicalEditCommand` sorts them by x, z, y and
  keeps each cell once (§3.3).
- **G7 — material, orientation and category values. Closed in 45.7d (defaults chosen, owner to confirm); superseded by the value v2 (owner 2026-11-02, §2.2).**
  - *Material id space (O12, R27).* The record keeps one 32-bit value: material 23 bits, category 4, orientation
    5 (§2.2), so a world names up to 8,388,607 materials, a format width rather than a small count, at no cost per
    cell or in memory. At rest the material plane is u24: +1 byte a palette entry. A full 32-bit material field was
    measured too: the 48-bit record value it needs makes a cell delta 9 bytes instead of 7 and an apron or
    assembly-block cell 8 bytes instead of 4. Numbers in the plan (**45.7d format gaps**).
  - *Orientation.* One of the 24 axis-aligned rotations (0–23, 0 the identity, `orientationMatrix`), others
    refused; PROVISIONAL until 46c's role and case catalogue.
  - *Category.* Values 5 and up are refused by every writer and reader.
- **G8 — a missing region file read as sky. Closed in 45.7d.** The world manifest (format 2) lists its region
  files: an unlisted region is air, a listed one that is missing or unreadable is damaged (409 `region_damaged`
  on the route, chunks reported damaged, edits refused), and a file becoming all air is deleted only after the
  manifest stops listing it (§3.2). Tested through the real route.
- **G9 — fixed origin snap. Closed in 45.7d.** `FloatingOrigin` takes the grid and snaps to its chunk edge
  (`ORIGIN_SNAP_CELLS` is gone, §3.6).
- **G10 — tree-node flags not built. Closed in 45.7d.** `ChunkTreeFlags` keeps solid/empty/mixed flags for every
  chunk-tree node from the chunks' derived occupancy, ancestors marked stale on change and refreshed lowest first
  before any read (§3.7).

Also closed in 45.7d: an undo answer names the box of the edit it takes back, so a client derives again only the
chunks within the rules' radius of it (1–4 in the slice) instead of 27 around each changed chunk (§3.3).

### Changed after the independent review (45.8a)

The review (H1–H3, M2, L3–L5) found these; the bytes of version 1 changed in place, since v1 is an unapproved
draft (no version number moved).
- **H1 — saves keep the player's cells.** Before, an entry was a cell delta or the whole chunk now, whichever was
  smaller, and a whole-chunk entry kept on a re-exported base overwrote cells the player never touched. Now every
  whole-chunk payload starts with a changed-cell mask, and `save` on a changed base writes only the player's cells
  (§3.5). Bytes: image, uniform and air payloads grow by the mask (4,096 B at 32³ before compression).
- **H2 — the base hash does not depend on the codec version.** It covers the base form, frozen as codec v1's
  canonical bytes of the content (§3.5). Today's hashes are unchanged (they already were of v1 bytes).
- **H3 — record value forms.** The region file's byte 10, the undo record's byte 7 and the overrides' byte 6
  (reserved before) and the save's byte 8 name the record value form (§2.2). The save header grew from 40 to 44
  bytes (the world id moved to offset 12); the others cost nothing. Every region file's bytes changed (byte 10).
- **M2 — every world reader names the tile and takes the manifest's list.** `expect` is required by the region
  readers; `RegionWorld.open` and `ShippedWorld` take the manifest's region list; the shipped world a save is made
  against throws for a listed region that is missing or of another world instead of reading air (§3.2).
- **L3** stored values are checked in region tables, saves, cell deltas and overrides (§2.2). **L5** overrides
  have an upgrade registry (§3.5). **L4** `record.ts` says what is still provisional: category set and orientation
  meaning, not the widths.

### Changed after the independent review (45.8b)

The review's M3–M7, L1, L2, L6 and L8 (no byte of any format changed; the staging slice world stands):
- **M3 — one command's work is bounded by a memory budget.** Refused as `over_budget` before any cell is visited
  when its worst-case undo record could pass `UNDO_MEMORY_BUDGET_BYTES` (§3.3 work bound). Tested on the real
  command route: a world-sized fill and a 2 km sphere are refused at once; normal strokes are unaffected.
- **M4 — open worlds do not go stale.** File stamps are checked before every command and read; files changed by
  someone else make the backend read the world again, and the command meeting the change is refused with
  `world_changed`; released, taken-over and unregistered projects' worlds are closed (§3.2 manifest). Tested by
  writing region files and the manifest behind a running backend (a checkout): no restart needed.
- **M5 — a failed write leaves files, memory and history consistent.** Region files and the manifest are one staged
  write; a failed undo is re-applied as an edit; a rename failing midway is reported precisely (§3.2). Tested with
  write, rename and foreign-change failures injected at one step.
- **M6 — rule radius conformance** for every rule set (§3.7), and a stronger Q-a check: one arrangement reached by
  different commands in another order (fills, brush, set, dig and paint across both chunk faces) gives equal
  derived results and byte-identical region files.
- **M7 — dependencies across grids** are recorded as an open contract gap with the planned design (§3.6), not
  built (default chosen, owner to confirm).
- **L8** the undo budget is per open world (§3.4).

### Changed after the owner's review (45.10a, owner 2026-11-02)

The owner approved the replacements and the defaults and changed the voxel record. The bytes of every format holding
voxel values changed, and their versions moved (§3.8); v1 was an unapproved draft, its bytes are refused and the
staging slice world was written again.
- **Value v2 (§2.2).** One u32: material 12, role 4, shape 4 (16 fill levels), wetness 3, 9 reserved. The shape
  inside the value replaces the density byte of surface voxels: no density flags, density lists, density bytes in
  the codec, shape bytes beside aprons, cell deltas (7 → 6 B a cell) or overrides (12 → 10 B a cell). Orientation is
  dropped. The role (air, terrain, liquid, wall, floor, roof, foundation, stair, pillar, opening) replaces the
  category; the placeholder rules v2 read it and the 45.7/45.9 proof holds.
- **Feeds and saved-fields masks (§2.2, §2.3).** Shape and role feed mesh, collision, nav and light occupancy;
  material and wetness the shader data only (with the material-slot caveat until 45.10b). Saves keep the fields the
  game marks saved (default all but wetness) merged onto the base; the runtime overlay holds changes as whole values.
- **Shader data (§3.7)** is a derived output: the per-chunk material and wetness grid.
- **Climate (§2.4)** is specified as a coarse per-region field outside the voxel value; not built.

### Changed after the owner's review (45.10b, owner 2026-11-02: blending in the shader)

- **Mesh format v2 (§3.7).** Surface vertices are 12 bytes (position, normal); v1's four material slots and weights
  are gone, with the result's material table and the material slots of detail instances (now a reserved u16) and
  collision boxes. Derived data 2 → 3. A material change feeds the shader data alone, as the feeds table says:
  `MATERIAL_SLOT_PARTS` and `stalePartsOf` are gone, `fieldsFeed` is the rule.
- **Shader data (§3.7)** covers the chunk and a 1-cell border of its neighbours (34³), so blends cross chunk faces;
  a material or wetness change re-derives the shader data of the chunks within that border (an apron 1 deep, §3.6).
- **Surface shader (§3.7)**: dense 34³ `rg8unorm` regions of one GPU-only 3D texture; 8-corner blend over a set
  distance, the two heaviest materials, wetness darkening; triplanar; 16 reads a pixel; both renderers.
- **Accepted:** R18 → packing + zstd, R50 → stacked 256 m cubes, R79 → per-consumer outputs from one assembly
  evaluation, R66 → fewer, wider range reads + prefetch (D432 stays open for 46a's tuning); the game decides how a
  re-exported base affects saves (H1/H2 as built); the world layout and scale, the editing rules and the remaining
  §5 defaults. M7, D433 and D434 stay later work.

### Changed after the owner's review (45.10c, owner 2026-11-02: remesh within a frame)

- **Derive sections (§3.6).** The derive job may name sections (8, 16 or 32 cells) of its chunk and returns one
  result each, positions relative to the section's corner, shader data over the section and its border (side
  S + 2). Staleness is per section. No stored byte changed: sections are derived data, never saved.
- **Atomic swap (§3.6).** One group per edit or refresh; results held until the whole group has them, then one
  `swap`; an edit meeting an open group merges into it; reads see the edit at once.
- **Requirements R107–R110** (remesh within a frame, terrain mesher, dynamic LOD, lighting performance first) and
  the renumbered sub-phases: 46b terrain mesher and LOD, 46c kits and cases, 46d rendering and materials, 46e
  lighting, culling and navigation.
