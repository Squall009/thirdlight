# Voxel kits

> **v1:** the case list (the role spec) and the texture layout are v1,
> approved by the owner; kit format 1 is final. A later format only adds
> fields, and a new case only adds a slot.

**Making one:** [Make a voxel kit and a material set](make-a-kit.md)
(Blender templates, one-click export, the kit check, a sample kit) and
[the slot sheets](../../guides/voxel-kit-slots/index.md) (one page a slot: where it
sits, its envelope, which slots can share its mesh).

**What a kit is.** Cells store only a role (wall, floor, roof …), never
"corner" or "window sill". Walls, floors, stairs and flat roofs are plain
voxel faces: no piece ever stands on a flat face. A piece goes only where
faces meet, each its own instance a 0.5 m edge or corner: the engine reads
the cells round every edge and corner of a built cell and gives it a
**case** (an outer top, vertical or bottom edge, an inner one where a wall
meets a floor or ceiling, an outer or inner corner; where outer and inner
edges meet, as at a stair's side or a wall's foot on a wider foundation, the
outer or inner corner the shape there asks for), the ridge, eave,
verge, hip and valley of a sloped roof, **damage** (the faces round a
damaged hole) and **material seams** (the line where two materials of one
role meet on a flat wall, one over the other or one beside it: a dado rail
over a wainscot, a splashback's edge). Every case is a
**slot** of a kit (the case id is the slot's name): a kit fills a slot with
one or more 3D meshes, or leaves it empty, and **an empty slot draws
nothing** (that edge stays a plain voxel edge). So a kit can start empty:
check the textures on plain voxels first, then add pieces one slot at a
time. One mesh can fill many slots, each turned its own way. A material
**without a kit draws plain voxel faces**: there is no engine default kit.
What collides, what blocks walking and how much light passes come from the
cells, never from a kit's pieces, so every kit of a material type plays the
same.

**Seams have no winner.** A seam is dressed from the `seam-horizontal` or
`seam-vertical` slot of the kit of *each* of its two materials that fills
it. Fill the seam slots on purpose, on the few materials meant to carry the
line (the wainscot's panelling, a splashback's tile), and leave them empty
on the materials they meet. Where both materials' kits fill the slot, both
pieces draw on top of each other, and the project's Problems say so
(`voxel_seam_overlap`: the two kits, the two materials and a place) until
you leave the slot filled in one kit only. Two materials of one kit draw its
seam piece once.

**Roofs.** Roof cells laid as a 45° stair (each row one cell up and one
across) or a 1:2 stair (two cells along at each level, then one up) are
drawn as flat sloped planes over the steps, not as steps: gables, hips
(the planes meeting at an outside corner) and valleys (an inside corner)
all close; one roof keeps one slope. The roof is a slab half a metre thick
with its underside parallel to its top. A wall under a roof (or one cell
under it) is always cut to that underside, whatever the roof's material
and kit, so no step shows in the attic or under the eaves, and a gable's
end wall follows the slope. The roof shows its own material
up to the wall and the wall its own up to the roof: the two never blend.
A wall or chimney through a roof keeps its own faces. Characters stand and walk on the drawn
slope; light and walking routes still use the stepped cells. A flat roof,
or a stair of another slope, keeps its plain block faces. Pieces go along
the roof's edges only: ridge, eave, verge (the sloped gable edge), hip and
valley. A kit makes each of them once, for a 45° roof: on a 1:2 roof the
engine tilts the same piece onto the shallower slope. One verge piece
serves both sides of a gable (the other side is drawn mirrored).

**Damage:** a built cell's shape is its integrity (15
intact, lower damaged, air broken), shown in three stages its kit sets (the
default split below; a material without a kit uses it too):

| Stage | Integrity | Drawn |
|---|---|---|
| 1, cracks | 11–14 | the block with its edge pieces; its faces show a crack overlay, stronger as the integrity drops |
| 2 | 6–10 | not drawn: a hole with no edge pieces round it; each intact neighbour face toward it carries 6 pieces of its own kit's `damage-stage-2` slot, spread over the face |
| 3 | 1–5 | the same hole with 3 pieces of `damage-stage-3` a face |

A damaged cell with every face against solid stays a plain block. Whatever
its stage, it collides and is walked on as a whole block until it is air
(but for one whose material [breaks ragged](breaking.md#the-edge-of-a-hole));
light passes it by its integrity (a cell at 5 lets two thirds through).
Damage shows in the nearest ring only (1 m cells and coarser are intact),
and terrain has none (its shape is its fill). How much damage a cell takes
and when is the game's to decide
([`ctx.voxels.damage`](breaking.md#hit-it-from-a-script)); a smooth
build stroke always places whole blocks, so damage is only ever written on
purpose.

**A material may break in layers of its own instead**: cracks, then other
voxel materials (concrete with its steel bare, then shattered), then a hole
with a ragged edge and rubble on the ground. It then wears those in place of
the kit's hole and its pieces: [Walls that break in layers](breaking.md).

A voxel kit is one project item (its own file under `assets/voxel-kits/`,
a `voxelkit` in the project index) holding the detail pieces a material
type draws a world's cases with. It belongs to a material *type* (wood,
stone), never to one material, so every material of the type shares its
pieces. Make, change and delete one with `setVoxelKit {kit}` and
`deleteVoxelKit {voxelKitId}` (one undo each, the editor, MCP and scripts
alike); `queryGameConfig` (MCP: `tl_content_query target="game"`) lists
them as `voxelKits`.

- **`kitFormat`** is 1, or 2 for a kit naming a `material` (the kit is
  stored at the lowest format that holds its fields, so a kit without a
  material stays 1). A kit of a newer format is refused whole, as is any
  field this engine does not know; fields are only ever added.
- **`slots`**: per slot (case id), its `meshes`, one or more, each a
  `mesh` (`{assetId, digest, node?}`: a model asset and the SHA-256 of the
  GLB version it was made from, so it ships as every model does; pieces
  draw only near the camera, so there is no lower-detail mesh), a
  `rotation` (one of the 24 cube rotations, 0–23, absent 0: how the mesh is
  turned into the slot's case), a `weight` (absent 1) and `mirror` (true:
  the mesh is drawn mirrored across its case's run, its normal map
  flipped with it, so one carving serves a left and a right side). A slot left out
  is empty (that place draws plain, as it always has); a slot holds no
  empty list. The slots are the engine's case table, which only grows: a
  slot this engine does not know (one a later engine adds, or a misspelt
  one) is kept in the kit and reported by the kit check as a warning, never
  refused, and draws nothing here. Which of a slot's meshes a piece
  draws follows the project's **voxel detail seed** (the project setting
  `voxel_piece_seed`, 0 unless set) and the piece's place in the world, so
  a scene draws the same on every load; change the seed for another
  arrangement of the same meshes.
- **`jitter`** (0–4, absent 1): how far every piece of the kit (edges,
  corners, roof edges, damage) is moved into the solid and twisted, as a
  share of the engine's stagger (1: 1/64–1/32 of a cell in, up to 2°; 0: on
  the lattice), so a long rim does not read as a ruled line. Always into
  the solid, never out: no gap opens between a piece and its faces.
- **`damage`** (absent: the engine's stages): `stage1`, `stage2`,
  `stage3`, each `{min, max}` (an integrity range within 1–14, stages never
  sharing one; stages 2 and 3 also `pieces`, 1–16 a face) or `null` to
  leave that stage out (an integrity in no stage draws intact), and
  `crackTexture` (`{assetId, digest}`: an image asset whose red channel
  replaces the engine's crack pattern: 0 no crack, bright cracks show at
  the first crack stage, dimmer ones join as the integrity drops; one image
  covers a 4 × 4 m construction tile, laid on the build grid like the
  material's own texture, so cracked blocks side by side show one pattern;
  any size: read into 512² by the brightest texel of each, so cracks a
  pixel wide in a 4096² map, the base tile's 1024 px/m, still show; a PNG,
  imported as it is).
  For example
  `{"stage1": null, "stage2": {"min": 1, "max": 14, "pieces": 4}, "stage3": null}`
  makes every damaged block a hole with four pieces a face.
- **`material`** (absent: none): a project material whose texture set every
  piece of the kit draws: its `map`, `normalMap` and `ormMap` (occlusion R,
  roughness G, metal B) with its colour, roughness, metalness, normal scale,
  occlusion strength and glow (its `emissive` × `emissiveIntensity`, masked
  by the ORM's alpha as a voxel face's glow is; no texture more), at the pieces' own UVs (a kit with a trim layout:
  at the world-anchored U). The kit's models then need no images of their
  own: a game whose models are image-free and whose sheets are texture
  assets of their own names the sheet's material here. The editor's kit
  section picks it from the project's materials. A material instance draws
  as its chain resolves; a graph material's texture slots and values are
  read, never its graph. A build ships the material and its maps with the
  kit (with a voxel world in a scene). A material the project lacks is a
  kit-check error and the pieces draw their models' own looks.
- **One texture set a kit**: every piece of a kit uses the same one
  material (one trim sheet or one material); a kit whose pieces use two is
  a kit-check error. Timber on stone is two kits. With a `material` named,
  that material is the set. Otherwise it is the
  pieces' GLB material, as exported: its base colour, normal map and ORM
  (occlusion R, roughness G, metal B) images inside the file, which the
  model import extracts into KTX2 textures (streamed like any model's);
  a kit with a trim layout reads every map at the world-anchored U. A GLB
  whose material has no image draws a stand-in colour a kit; the voxel
  world page's `?trimDebug=1` draws the labelled UV debug textures
  instead of the sheets.
- **`gameData`** on the kit and on each slot: any JSON (break, sound,
  physics defaults). The engine keeps it, ships it and never reads it; a
  game's scripts read it.
- **`materials`** is the kit's own list of voxel material ids it draws, from
  before materials named their kit. A material record names its kit
  (`voxel.kit`, see [Voxel materials](materials.md#voxel-materials)) and decides for its
  id; the list still binds the ids no material record names (the kit check
  shows an info row, *Set the binding on the material*). **`trimLayout`** names the
  trim layout the pieces' UVs follow; **`sheetLayout`** instead declares the
  kit's own sheet (`{size, pxPerMetre, regions: [{id, kind: field, strip,
  profiled or cap, metres, y: [top, end], x (caps only)}]}`), so its
  strips run on along an edge and the kit check reads its regions. With
  neither, the kit uses no trim sheet (its UVs draw as authored). Voxel
  faces always use the 4 × 4 m tiling textures.

**How worlds draw them.** The voxel world page, Play, the Scene view and an
exported game draw every world with the project's kits: a cell's pieces are
its material's kit's meshes in the slot of each of its edges and corners
(where two roles meet, the higher one's kit dresses the edge — roof, wall,
pillar, stair, floor, foundation in that order, so a wall on a foundation
dresses its foot; where two kits of the same role meet, the edge stays
plain and the material blend draws the seam),
picked by the seed and the cell (an edit elsewhere never reshuffles them),
turned to fit and jittered by the kit. Pieces draw only in the near ring
(level 0); from the middle ring out the edges are plain square voxel faces.
The stagger is drawing only, collision never sees it. A piece wears its
cell's wetness as the surface does (darker, smoother, its fine relief
flatter; water never stands on a piece). Pieces are drawn per piece kind
for the whole near ring, not per chunk, so the draw count follows the kinds
in view, and each pass (the view, a shadow map) draws only the chunks it
sees; they draw after the world's surfaces, so a piece behind a wall is not
shaded. With [occlusion culling](../occlusion.md) on, WebGPU also leaves out
each piece the walls in front hide (in the town about seven in ten);
WebGL 2 draws every piece of the chunks in view. Kit pieces wear their
kit's one texture set: the project material the kit names, else the material
of the kit's GLB (base colour, normal,
occlusion/roughness/metal), its images imported as texture assets; a kit
naming a trim layout reads them at the world-anchored U of its run faces. A
kit without images draws a stand-in colour. Every piece is **tinted by its
cell's voxel material**: its colour times that material's colour, as the
faces beside it are, so a material instance of another colour (a burnt one)
darkens its edge pieces with its faces, and a kit whose material's colour is
not white looks that colour (the town's stone kit on its brick reads brick
red). A kit material's glow or texture changed while a Scene view is open
draws on pieces built after it (a chunk derived again, the editor opened
again); a colour change draws at once. To check UVs, the voxel world
page's `?trimDebug=1` draws the layout's debug set instead (each region its
own colour and id, a 3 cm checker, a tick every 0.125 m along U). A kit mesh still loading draws when it arrives; one that fails
draws nothing (the page's status names it). In the Scene view an open
world follows a kit edit and a change of the voxel detail seed as they
are made.

Painting cells another material of the same kit (oak to pine of a wood
kit) only changes the shading; painting them a material of another kit (a
log wall to stone) also rebuilds the pieces of the painted cells.

**Kit check.** Every kit is checked when the project opens and after a kit
a model or a material changes; problems show in the editor's **Problems** (and
MCP's `tl_diagnostics`) as `voxel_kit_check` lines, one a rule:

- **error** — something draws wrong or not at all: a `material` the project
  lacks, a mesh whose model is missing, unreadable or has no such
  node, a piece whose pivot is off its cell (turned by its slot rotation),
  pieces using more than one texture set, trim rules T1, T2 and T4, and
  T9 for a material map that is not square;
- **warning** — a slot this engine does not know (kept, never drawn), a
  `material` with none of the three maps or a graph material, a mesh past
  half a cell round its cell, a material map not at the trim layout's
  side (T9: its regions still hold, at another density) or whose size
  cannot be read, a mesh made from a
  model version the project no longer has; never an empty slot (every slot
  is optional);
- how many slots are filled, triangle counts and texture sizes are
  reported, never capped.

The whole report, ok and info rows too (each rule's row, every slot mesh's
triangles and embedded textures, the totals), is read with
`GET /api/v1/projects/<project>/content/voxel-kits[?voxelKitId=]` or MCP
`tl_content_query {target: "voxelKits", voxelKitId?}`: the same check, run
when asked.

A kit passes when it has no error. Trim rules (T1–T7, T9, T10) run only for
kits with a trim layout: one naming the example layout `detail-trim` (marked
"(draft layout)"), or one declaring its own `sheetLayout` (marked "(the
kit's layout)" and checked against its own regions).

## Kit test scene: `writeKitTestScene`

`writeKitTestScene {world, origin [x, y, z], material}`
(the editor, MCP and scripts alike; one undo) empties a
box at `origin` and builds every case of the case list there from voxels,
all in `material`: a fixed sampler (a notched block for every edge and
corner case, a gable, a hip and an L-plan roof for the roof edges, a wall
with a cell at each damage stage), each case labelled at one cell that
has it. Pick a material your kit binds to see each slot drawn with its
meshes, and an empty one drawn as plain voxel edges. The answer lists each
label's cell, role and case; the voxel world page labels them
(`?kitScene=x,y,z,material`).
Writing the same scene again changes nothing (`no_change`).

Next: [Make a voxel kit and a material set](make-a-kit.md).
