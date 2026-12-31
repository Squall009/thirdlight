/**
 * Derived data of one chunk (format v4 DRAFT): everything rebuilt from the
 * authoritative voxels for meshing, culling, physics, navigation and
 * lighting. Never committed, never saved: always rebuilt, in workers, from
 * a chunk and its apron.
 *
 * One assembly evaluation (assembly.ts) resolves the cells: their classes,
 * and with the kit rules their cases. Each consumer then reads a cell's
 * form (case-forms.ts): its case's declared coarse shape and base where it
 * has a case, its class's otherwise; ground reads its density. So the same
 * open rail is open for every consumer while the wall beside it is solid
 * for every consumer, and no consumer reads a piece mesh:
 *
 * | form / class  | render solid  | collision          | nav blocks / supports | light coverage   |
 * |---------------|---------------|--------------------|-----------------------|------------------|
 * | box (wall)    | yes           | full box           | yes / yes             | 255 (damaged: its integrity's share) |
 * | panel, bar, post | no         | the shape's box    | yes / no              | the shape's share ({@link LIGHT_COVERAGE}) |
 * | none          | no            | none               | no / no               | 0                |
 * | ground        | density ≥ 128 | the ground surface | density ≥ 128         | its density      |
 * | prop, level 0 | no            | full box where whole | yes / yes where whole | its coverage (cells listed in `light.undrawn`) |
 *
 * A prop cell (a role read by its coverage, shape `cover`) is drawn by no
 * surface at level 0 and hides none of its neighbours' faces; "whole" is its
 * row's (`collides`: always, or only a cell covered whole). A coarser level
 * below the derive's `propCellsLevel` reads it the same way (the object's
 * model draws there). From that level up it is a body the base surface draws
 * where its row is drawn far, solid for nothing else (no occupancy, no light:
 * the walk's coarse levels pass it). Light coverage reads it at level 0 only.
 *
 * A construction cell a break cuts (carved-break.ts) is a box to the light,
 * the walkers and the regions until it is air, but is drawn and collides as
 * what is left of it: its walls by the break's own surface, its collision
 * in eighths of a cell.
 *
 * A class without a case takes the form its class stands for: a wall the
 * box, a beam a bar, a rail a panel (a post a post).
 *
 * Representations (picked by the measurements in the phase plan):
 * - **occupancy**: a chunk flag (empty, solid, mixed), a 2-bit flag per 4³
 *   brick, and one bit per cell only for a mixed chunk;
 * - **light**: one coverage byte for a uniform chunk; otherwise one bit
 *   per fully covered cell plus a list of the partly covered cells
 *   (cell index, coverage);
 * - **collision**: boxes in 1/{@link COLLISION_STEPS_PER_CELL} cell steps
 *   (full cells merged into columns, slabs and blocks; partial shapes one a cell),
 *   plus the ground surface as the trimesh;
 * - **navigation**: a blocking bit per cell and the standable cells
 *   (cell index, clearance in cells, and whether the clearance continues
 *   into the chunk above);
 * - **meshes** (derived-mesh.ts layouts): the ground surface (the terrain
 *   mesher, terrain-mesher.ts), the base surface (base-surface.ts) and the
 *   detail-instance list;
 * - **shader data** (derived-shader.ts): the material and wetness of the
 *   chunk's cells and a border around them, for the surface shader.
 *
 * Only the shader data reads a voxel's material or wetness: every other
 * output is a function of role and shape alone, so a change of material or
 * wetness re-derives the shader data and nothing else (record.ts,
 * FIELD_FEEDS).
 *
 * A result records the format version and the rules it came from (id,
 * version, radius), so a result of other rules is never mistaken for a
 * current one.
 */
import { evaluateAssembly, rulesRef, ASSEMBLY_CLASS, CLASS_MASK, type AssemblyRulesRef, type AssemblyRuleSet, type Neighbourhood } from './assembly';
import { classForm, evaluateForms, rulesDrawDamage, FORM_BODY, FORM_CUT, FORM_SHAPE, FORM_STEPS, formBox, formCoverage, formShapeOf, formSupports } from './case-forms';
import { BRICK_EDGE } from './brick-layout';
import { baseSurface } from './base-surface';
import { breakSurface } from './break-surface';
import { cutCells, findBreak, markBreak, type CarvedBreak, type CutCells } from './carved-break';
import { detailInstances, levelDrawsPieces, SURFACE_ISO, type InstanceList, type SurfaceBuffer } from './derived-mesh';
import { collisionForms } from './collision-pass';
import { cellPiecesRunner, NO_PIECES, type DerivePieces, type PieceInputs } from './derive-pieces';
import { integrityCoverage } from './damage-stages';
import { bodyDensity, crackStrengthOf, type PieceTable } from './piece-table';
import { damagedIntegrity, valueRole } from './record';
import { isUndrawnRole, roleStopsLight } from './role-traits';
export type { DerivePieces } from './derive-pieces';
import { createEdgeMasks, type EdgeMasks } from './edge-cases';
import { shaderBytes, shaderOfNeighbourhood, type ShaderOut } from './derived-shader';
import { gasBytes, gasOfNeighbourhood, type GasPart } from './derived-gas';
import { liquidBuffers, liquidBytes, liquidOfNeighbourhood, type LiquidPart, type UnitFlow } from './derived-liquid';
import { evaluateCases, evaluateEdges } from './kit-rules';
import { appendSurface, roofSurface } from './roof-mesher';
import { classifyRoofs } from './roof-words';
import { terrainSurface } from './terrain-mesher';
import { reliefPatches, type ReliefPart } from './relief-patches';
import { crc32U32LE, crc32Update, threadProfiler, utf8Encode } from '@thirdlight/shared';
import { openRegionsArrays, openRegionsBytes, openRegionsOf, solidRegions, type OpenRegionsOut } from './open-regions';

/** The open-region labelling of a derive (open-regions.ts), as a span of the thread it runs on (a job worker's). */
const REGIONS_SPAN = threadProfiler.span('open regions', 'voxelMesh');

/**
 * Version of the derived-data layout and meaning. 4: the ground surface is
 * the terrain mesher's (vertices on the column lattice and at creases, not
 * at the mean of their crossings); the layout is v3's. 5: the ground's
 * normals: lattice vertices take the slope over 4 × 4 columns, and crease
 * vertices are split into copies carrying their quads' face normals (one
 * position may now appear in several vertices); the layout is v3's. 6: a
 * straight step's crease vertex sits on the column lattice at a column's top
 * (its true edge), not at the dual-contouring point, and the base
 * surface's coplanar faces are merged inside a section; the layout is v3's.
 * 7: a result records its chunk-tree level (0: a chunk; L: a mip node of
 * 0.5 m × 2^L cells, every position and size in the node's own cells), and
 * the canonical bytes carry it; mip nodes' shape is the share of solid.
 * 8: a mip node's material is the one its surface shows (the material of
 * the cells nearest the surface), not the dominant one; the layout is v3's.
 * 9: pieces per level: a level-1 node's pieces carry the `low` instance
 * flag, coarser nodes list none and draw those cells in the base surface;
 * a mip node's bodies hold a parent cell by their cells (half of the 8, or
 * two in a sheet), not their fill, so one-cell shells stay closed; the
 * layout is v3's.
 * 10: the job resolves every detail-bearing cell's case beside its class
 * (the kit rule set's case pass); the layout and every output are v9's.
 * 11: every consumer reads a cell's form: its case's declared shape and
 * base where it has a case (an open banister's posts and rail, a beam's
 * bar, a soffit's raised underside drawn by the base surface), its class's
 * otherwise; light coverage is the shape's share of the cell (a beam 100, a
 * rail 64, a post 16, was 128, 51, 51); pieces come from suppressed cases
 * with their case's run section; the layout is v3's.
 * 12: instances carry kit pieces: the piece u16 is kit-local (the engine's
 * default pieces family << 3 | run section, corners and junctions their own
 * sections; from piece-table.ts KIT_PIECE_BASE the own piece of the kit the
 * cell's material names, by the table's fallback order), and the reserved
 * u16 is the variant word (the variant from a hash of the world cell and
 * the kit's seed, bit 15 the case transform's mirror); a kit's piece on a
 * cell whose base stays (a moulding, a coping) is listed without
 * `replacesBase` where the cell shows; still 8 bytes an instance.
 * 13: a case window carries the same-material bit only for a catalogue
 * whose rules read it, so with the draft catalogue a cell's case transform
 * (its pieces' turns and mirror) no longer depends on its neighbours'
 * materials, and a material paint changes no piece within one kit; the
 * layout is v12's.
 * 14: a construction cell's shape is its integrity, not a fill: every
 * consumer (meshes, collision, light, navigation, cases) reads a
 * construction cell of any integrity as full, and a mip parent of a
 * construction role is intact; terrain and liquid keep their fill. Results
 * differ from v13's only where a construction cell was below 15 and in mip
 * nodes of construction; the layout is v13's.
 * 15: roofs laid as 45° stairs are drawn as sloped planes (roof-mesher.ts):
 * their cells' voxel faces, collision boxes and pieces are left out, the
 * planes are appended to the base surface (same vertex layout), and the
 * collision carries them as a ramp mesh (`collision.ramps`, a new array in
 * the canonical bytes, and its vertex count a new header flag); light,
 * occupancy and navigation still read the stair voxels. Results differ from
 * v14's only round roof cells.
 * 16: pieces only where faces meet: the world's rule set is the edge rule
 * set (`edges` v3), a cell may own several instances (its edges, corners,
 * roof edges, debris), each placed by its case's yaw and a placement in
 * bits 2–3 of the rotation byte (derived-mesh.ts INSTANCE_PLACE: tipped to
 * a top or bottom face, or centred); no case keeps a piece on a kept face.
 * A damaged construction cell with an open face (shape 1–14) is debris: its
 * faces are left to its debris piece, its neighbours' faces toward it are
 * drawn with a debris-face piece, collision, light and navigation keep the
 * whole block. The variant hash also reads which of a cell's pieces it is.
 * Still 8 bytes an instance; the layout is v15's.
 * 17: a shader data entry carries the construction bit of its cell's role
 * (bit 15, above the wetness): the surface shader maps construction from
 * the build grid in metres and terrain from three axes. Shader data differs
 * from v16's wherever a construction cell is in a grid; the layout is v16's.
 * 18: a verge rising toward its own −x carries the variant's mirror bit (one
 * verge mesh follows both slopes of a gable), and a centred ridge sits half
 * a cell lower (where the planes meet in a cell's middle). Instances differ
 * from v17's on verges; the layout is v17's.
 * 19: a coarse level lays a sloped roof again as a one-cell 45° stair (the
 * parent of the finer eave plus half the finer ring, voxel-mips.ts), so a
 * roof off the parent grid is no two-cell band whose planes and roof edges
 * cross its slopes. An apex cell's ridge and hips carry the instance flag
 * `half` (they end at its middle). Level 1 and 2 results differ from
 * v18's round roofs, instances on apex cells; the layout is v18's.
 * 20: the re-laid roof takes the coarse cells of the bodies it covers (a
 * gable's end walls, the walls under its eaves), which held them by role
 * priority and cut the roof into strips. Level 1 and 2 results differ from
 * v19's under such roofs; the layout is v19's.
 * 21: two detail states: only level 0 lists pieces. A level-1 node lists
 * none (the `low` instance flag is gone, its bit written 0) and draws the
 * cells the rules read as beams and rails as bodies, as coarser nodes do,
 * and its cells get no case. Level-1 results differ from v20's wherever
 * they listed pieces; the layout is v20's.
 * 22: kits are slots: no beam or banister case, a beam or rail cell is a
 * plain voxel for every consumer (the body: faces, a whole collision box,
 * full light coverage), no engine default piece (the piece u16 is the
 * index of a kit's filled slot; no kit, no piece), and a piece's mesh pick
 * hashes the project's seed (piece-table.ts); the layout is v21's.
 * 23: who dresses a piece: an instance is 12 bytes, its new dressing word
 * naming the cell whose kit draws it (where roles meet, the higher role's;
 * winners of two kits leave it bare) and the faces it is cut flush at
 * toward an opening (derived-mesh.ts); mixed corners take a corner piece;
 * no piece lies inside an opening. Instance lists differ from v22's; every
 * other part is v22's.
 * 24: roofs laid as 1:2 stairs (two cells along, one up) are drawn as
 * sloped planes like 45° ones, their roof-edge pieces flagged to be pitched
 * onto the shallower slope (instance flags 0x20 and 0x80: the slope and
 * the plane's phase); a roof cell is read two cells round it (the derive's
 * pad is unchanged); a roof over a body, or over one air cell over a body,
 * closes down onto the body's top (the body's top is cut to the roof's
 * underside), and edges round that air cell carry no piece. Surfaces,
 * collision ramps and instances differ from v23's round roofs; the layout
 * is v23's.
 * 25: three damage stages a kit (damage-stages.ts, the piece table's): a
 * cracked cell (stage 1, default integrity 11–14) is a body with its edge
 * pieces whose faces carry the crack overlay's strength in their vertices
 * (position w, was 0) and merge only with faces of equal strength; a hole
 * (stages 2 and 3) is drawn by no piece of its own (the `debris` pieces
 * and the `replacesBase` flag are gone) and its intact neighbours' faces
 * toward it carry several damage pieces of the stage's slot, each with a
 * scatter index (dressing word bits 11–14); a damaged construction cell's
 * light coverage is its integrity's share (was 255). Collision and
 * navigation are v24's. Results differ from v24's round damaged cells
 * only; the layout is v24's.
 * 26: the roof follows the kit's damage stages: a roof cell its kit draws
 * whole (cracked, or an integrity in no stage) stays a plane cell and its
 * planes carry the crack strength in position w; a cracked body under a
 * roof still carries it (its top cut to the underside). Results differ
 * from v25's round damaged roof and wall-top cells only; the layout is
 * v25's.
 * 27: wall and roof apart: every polygon of the roof mesher, and every face
 * of a body with a plane cell among the 26 round it, names the one cell
 * whose material it shows (the owner offset in position w's high byte and
 * normal w, derived-mesh.ts; was 0), so the shader never blends a roof with
 * the wall it sits on; the roof mesher's polygons no longer merge across
 * cells. A roof closes down onto the walls under it only where its kit
 * fills wall tops (`wallTopFill`, piece table 5; no kit: no), else the
 * walls keep their stepped tops under the parallel underside and edges
 * round the air cell under an eave are dressed as anywhere. Surfaces,
 * collision ramps and instances differ from v26's round roofs; the layout
 * is v26's.
 *
 * v28: roof polygons merge across cells again (rows along a slope's level
 * line, supported floors, side pieces along their plane: as v26 did, by
 * geometry and crack strength, never by material); a merged polygon's
 * owner offsets follow the pixel along its row, so each pixel still shows
 * the cell it lies over. A body's face is owned only where its shader read
 * reaches a plane cell. Surfaces and ramps differ from v27's; the layout
 * is v27's.
 *
 * v29: the relief part is a derived output: a level-0
 * section in a relief ring carries its ground and base surfaces again,
 * subdivided n lattice steps a cell (n 2, 4 or 8), each vertex with a
 * crease weight byte; its edges toward sections drawn plain are kept
 * whole. Outside the canonical bytes, so every other output and every
 * hash are v28's; a worker of another version is refused as ever.
 *
 * v30: a body's owned faces (next to a plane cell) merge with its blended
 * ones by geometry and crack alone, the rectangle holding one owned whole;
 * owned rectangles of a direction share vertices. Bodies' surfaces differ
 * from v29's; the layout is v29's.
 *
 * v31: the chunk tree's downsample closes openings narrower than two of the
 * parent's cells in the body round them (voxel-mips.ts), so level 1 and up
 * draw a wall where a door or a window would leave a one-cell gap. Level-0
 * results are v30's byte for byte; the layout is v30's.
 *
 * v32: three outputs per level-0 unit, never stored: region labels (open
 * cells labelled 6-connected into components, `opening` cells into portal
 * components apart, with each region's cells, the unit faces it reaches
 * and the region–portal contacts), face connectivity (the 15 face pairs
 * joined through open cells) and sky columns (the highest solid cell + 1
 * a column); radius 0 (open-regions.ts). The regions follow the shader
 * data in the canonical bytes; every other output is v31's.
 *
 * v33: liquid is open space to every output but its own: the shader data
 * holds a liquid cell as air (entry 0, so no surface blends toward the
 * liquid's material), and the roof words read a liquid cell as plain air.
 * Shader data differs from v32's in grids holding liquid; every other
 * output is v32's (a liquid cell under an eave aside). A new part, the
 * liquid (derived-liquid.ts): a level-0 unit's liquid faces against open
 * space merged into quads with their material, null without liquid;
 * outside the canonical bytes.
 *
 * v34: a gas is open space to every output (a row of the role traits
 * table), and the downsample keeps it only where the cells without it give
 * air, by the mean of its density. Results differ from v33's only in the
 * nodes of a world that holds gas.
 *
 * v35: a new part, the gas (derived-gas.ts): a level-0 unit's gas faces
 * against air merged into quads with their material and the density behind
 * them, and its gas as runs up its columns; null without gas; outside the
 * canonical bytes. Every other output is v34's.
 *
 * v36: the prop role, a cover row of the role traits table: not drawn
 * near (a collision box and a walk block where whole, its coverage of the
 * light, listed apart as undrawn cells), drawn as a body at the coarser
 * levels, which hold it by the far kind. Results differ from v35's only in
 * a world that holds prop cells.
 *
 * v37: one roof path: every roof closes down onto the body under it, or
 * under one air cell under it, whatever its material and kit (the kits'
 * wall-top fill is gone, piece table 6); no wall keeps a stepped top under a
 * roof. Surfaces, collision ramps and instances differ from v36's round
 * roofs that were not filled; the layout is v36's.
 *
 * v38: the liquid part's new layout (derived-liquid.ts): tops, the sides
 * only where the liquid pours or steps down to a lower liquid, bottoms where
 * seen from below; four vertices' data a quad (depth to the bed, distance to
 * the shore, flow); the liquid as runs up its columns (the eye's test); read
 * within the derive's own pad. Outside the canonical bytes, as before; every
 * other output is v37's.
 *
 * v39: the liquid part's vertices carry the flow (water/flow.ts: the
 * world's flow guides, a surface's slope, a fall's lip and drop) where v38's
 * said 0; the layout is v38's.
 *
 * v40: the ground is drawn soft (terrain-soft.ts): no vertex is split at a
 * crease and none is placed on a step's edge or a dual-contouring point; a
 * cube off the column lattice takes the mean of a blurred fill's crossings
 * (at a coarser level the fill unblurred: the downsample's mean is its blur)
 * and that field's gradient as its normal; one position, one vertex. The
 * layout is v39's.
 *
 * v41: the liquid part's tops are carried flat over the natural ground
 * beside them in their row until the ground drawn there stands over them
 * (derived-liquid-bank.ts; a quad's spare byte 1), so the waterline is the
 * soft ground's; a unit with no liquid of its own but some within its reach
 * may hold such tops alone. The layout is v40's; every other output too.
 *
 * v42: the gas part carries each gas cell's density, a nibble a cell in its
 * runs' order (derived-gas.ts `densities`): what the fog's density window is
 * filled from. Outside the canonical bytes, as the part is; every other
 * output is v41's.
 *
 * v43: the gas part drops its hull quads (nothing drew them since the fog
 * march reads the density window) and reads only its unit's own cells: its
 * runs and densities as v42's, no apron; a change with no gas on either side
 * no longer feeds it (record.ts `changeFeeds`). Every other output is v42's.
 *
 * v44: a coarser level's derive may leave prop cells open as level 0 does
 * (the job's `propCellsLevel`: every level below it), where the object's model
 * draws instead: no body, no face and no shader entry there, and the ground
 * and walls round them read them as open. A level from `propCellsLevel` up is
 * v43's, as is every level-0 output.
 *
 * v45: a level that draws prop cells reads each as it is drawn there
 * (far-hold.ts `farDrawnValue`): whole where its coverage, the mean of the
 * cells under it, reaches the far hold share, else air (v44 drew any prop cell
 * of such a level whole). Level-0 outputs and levels that leave prop cells
 * open are v44's.
 *
 * v46: the liquid part's vertices carry a rise (a seventh byte): a top's
 * corners lie at the mean of the joined surfaces round them
 * (derived-liquid-smooth.ts), so a surface stepping down from column to
 * column is drawn as a slope; no step face between joined columns, a seam
 * strip (spare byte 2) where their corners disagree. Every other output is
 * v45's.
 *
 * v47: the collision boxes of cells drawn nowhere (a barrier) are merged
 * apart from the drawn cells' and counted (`undrawnBoxes`, the full run's
 * last), so a wall and a barrier beside it no longer share a box. Every other
 * output is v46's.
 *
 * v48: a damaged cell of a material with damaged looks (damage-stages.ts) is
 * drawn whole, without edge pieces, and its shader entry holds the look's
 * material. A built face stays drawn where ground ends against it
 * (base-surface.ts): it was left out behind the last cell of a heap, whose
 * surface is lower than its cells, and the world showed through.
 *
 * v49: the damaged cells of a material whose edge is not square
 * (damage-stages.ts), and the cells beside them the break runs on into, are
 * cut along ragged chunks (carved-break.ts) where they were whole blocks: the
 * base surface leaves them out and the break's own surface follows it, its
 * vertices told apart by the crack byte (derived-mesh.ts: a full crack is
 * 253, was 255); they collide in the eighths that stand, after the merged
 * boxes. A cell the break takes something of has no kit pieces, and the
 * ground closes onto it by the share it leaves. Materials
 * with damaged looks are cut unless they say otherwise; a world whose
 * materials name none derives as in v48 but for the crack byte.
 *
 * v50: the relief part is the bodies' faces as patches (relief-patches.ts),
 * asked for by world, where v29's was the surfaces again in lattice steps,
 * asked for by section. Outside the canonical bytes, as it was; every other
 * output is v49's.
 *
 * v51: the cut cells of a material whose edge is `sheet` (damage-stages.ts)
 * are thin sheets on their open sides with nothing between them
 * (break-sheets.ts), their torn rims bent up to a cell out of the wall. The
 * layout is v50's, and so is every world whose materials name no such edge.
 *
 * v52: the liquid part's shore distance goes past open cells right over
 * liquid (derived-liquid.ts): a surface stepping down a row is no shore
 * there. Every other output is v51's.
 */
export const DERIVED_FORMAT_VERSION = 52;

/** Chunk and brick occupancy flags. */
export const OCCUPANCY = Object.freeze({ empty: 0, solid: 1, mixed: 2 });

/** Collision box steps per cell: the declared shapes' steps (1/16 cell ≈ 3 cm), so a shape's box is a collision box. */
export const COLLISION_STEPS_PER_CELL = FORM_STEPS;

/** Standing room a standable cell's clearance counts up to (4 cells = 2 m). */
export const NAV_CLEARANCE_CELLS = 4;

/** Clearance bit: the free run reaches the chunk's top before {@link NAV_CLEARANCE_CELLS}; read on in the chunk above. */
export const NAV_CLEARANCE_CONTINUES = 0x80;

export interface OccupancyOut {
  /** {@link OCCUPANCY} of the whole chunk. */
  readonly flag: number;
  /** 2 bits per 4³ brick (brick (bx·n + bz)·n + by, four to a byte, low bits first). */
  readonly bricks: Uint8Array;
  /** One bit per cell (local index) for a mixed chunk, else null. */
  readonly mask: Uint32Array | null;
  /** What stands of the cells a break cuts, each of them a body here (carved-break.ts; absent: no cell is cut). */
  readonly cut?: CutCells;
}

export interface LightOut {
  /** The coverage of every cell when the chunk is uniform, else −1. */
  readonly uniform: number;
  /** Cells covering fully (255), one bit each; null when none or uniform. */
  readonly full: Uint32Array | null;
  /** Partly covering cells (local index) and their coverage, in cell order. */
  readonly partialCells: Uint16Array;
  readonly partialCover: Uint8Array;
  /**
   * Cells whose coverage is an object's that no surface draws (prop-class
   * cells: their coverage is their shape's share), one bit each; absent when
   * none, so the light stop can read them though nothing occupies them.
   */
  readonly undrawn?: Uint32Array;
}

export interface CollisionOut {
  /** Boxes: min x, y, z, max x, y, z in collision steps from the chunk corner. */
  readonly boxes: Uint16Array;
  /** How many leading boxes are full-cell merges (the rest are partial shapes). */
  readonly fullBoxes: number;
  /**
   * How many of the full-cell merges, the last of them, are of cells drawn
   * nowhere (a barrier: role traits `isUndrawnRole`), never merged with a
   * drawn cell (absent: none).
   */
  readonly undrawnBoxes?: number;
  /** The roof planes as a triangle mesh (the derive's surface layout): a roof collides as the ramp it is drawn as, not as its stair. */
  readonly ramps: SurfaceBuffer;
}

export interface NavOut {
  /** Whether any / every cell blocks movement. */
  readonly blocking: number;
  /** One bit per blocking cell for a mixed chunk, else null. */
  readonly blocks: Uint32Array | null;
  /** Standable cells (free, on a supporting cell), local index, in cell order. */
  readonly standable: Uint16Array;
  /** Per standable cell: free cells upward from it (≤ {@link NAV_CLEARANCE_CELLS}) | {@link NAV_CLEARANCE_CONTINUES}. */
  readonly clearance: Uint8Array;
}

/** Cells of each resolved class in the chunk (what the measurements count). */
export interface DerivedCounts {
  readonly wall: number;
  readonly ground: number;
  readonly groundPartial: number;
  readonly beam: number;
  readonly rail: number;
  readonly liquid: number;
}

export interface DerivedData {
  readonly v: number;
  readonly rules: AssemblyRulesRef;
  readonly edge: number;
  /**
   * The chunk-tree level it was derived at (voxel-mips.ts): 0 for a chunk,
   * L for a mip node. Every position, box and cell index is in the level's
   * cells ({@link mipCellMetres}), so one mesher and one layout serve every
   * level and only the scale to metres differs.
   */
  readonly level: number;
  readonly occupancy: OccupancyOut;
  readonly light: LightOut;
  readonly collision: CollisionOut;
  readonly nav: NavOut;
  /** The projected ground surface; also the ground's collision trimesh. */
  readonly ground: SurfaceBuffer;
  /** The modular base surface. */
  readonly base: SurfaceBuffer;
  readonly instances: InstanceList;
  /** Material and wetness per cell for the surface shader (derived-shader.ts). */
  readonly shader: ShaderOut;
  readonly counts: DerivedCounts;
  /**
   * The base surface's body faces as patches the GPU splits and carves
   * (relief-patches.ts; level 0, asked for while the world draws relief;
   * outside the canonical bytes). Every other output is the same with or
   * without it.
   */
  readonly relief?: ReliefPart;
  /**
   * The unit's open regions (open-regions.ts): level 0 only (null, or
   * absent in a result made by hand, above it).
   */
  readonly regions?: OpenRegionsOut | null;
  /**
   * The liquid's faces against open space (derived-liquid.ts): level 0
   * only; null when the unit holds no liquid (absent in a result made by
   * hand). Outside the canonical bytes: every other output reads liquid as
   * air, so a result's hash is the same with or without it.
   */
  readonly liquid?: LiquidPart | null;
  /**
   * The gas's runs and cell densities (derived-gas.ts): level 0
   * only; null when the unit holds no gas (absent in a result made by
   * hand). Outside the canonical bytes, as the liquid part.
   */
  readonly gas?: GasPart | null;
  /**
   * The unit and its margin are one class and one shape, with no liquid and no gas: nothing is drawn, and nothing of
   * where the unit stands shows, so a unit the same voxel through and round about has this result anywhere
   * (one-value.ts). Outside the canonical bytes.
   */
  readonly uniform?: true;
}

/** A level-0 unit's open regions from its occupancy, timed into `times` and the thread's span. */
function regionsOf(n: Neighbourhood, occ: OccupancyOut, level: number, times: DeriveTimes | undefined): OpenRegionsOut | null {
  if (level !== 0) return null;
  const t = performance.now();
  threadProfiler.begin(REGIONS_SPAN);
  try {
    return occ.flag === OCCUPANCY.solid ? solidRegions(n.edge) : openRegionsOf(n, occ);
  } finally {
    threadProfiler.end(REGIONS_SPAN);
    if (times !== undefined) times.regionsUs = (times.regionsUs ?? 0) + (performance.now() - t) * 1000;
  }
}

/** Ground filled to the surface: solid for every consumer. */
function solidGround(n: Neighbourhood, classes: Uint8Array, i: number): boolean {
  return (classes[i]! & CLASS_MASK) === ASSEMBLY_CLASS.ground && n.shapes[i]! >= SURFACE_ISO;
}

/**
 * Whether a cell is solid for rendering and culling (and so for the open regions and the walk): a whole-box form, or
 * ground; never a prop cell, which nothing occupies near and the walk's coarse levels pass.
 */
function renderSolid(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array, i: number): boolean {
  return (formShapeOf(forms[i]!) === FORM_SHAPE.box && (classes[i]! & CLASS_MASK) !== ASSEMBLY_CLASS.prop) || solidGround(n, classes, i);
}

/** Whether a cell blocks movement: any shape, or ground. */
function navBlocks(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array, i: number): boolean {
  return formShapeOf(forms[i]!) !== FORM_SHAPE.none || solidGround(n, classes, i);
}

/**
 * Light coverage of a cell: its shape's share, or ground's density; a
 * damaged construction cell lets light through by its integrity (stays a
 * whole block for every other consumer until it is air); a prop cell its
 * coverage at level 0 where its row stops light, nothing at a coarser level.
 */
function coverage(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array, i: number): number {
  const k = classes[i]! & CLASS_MASK;
  if (k === ASSEMBLY_CLASS.ground) return n.shapes[i]!;
  if (k === ASSEMBLY_CLASS.prop) return n.level === 0 && roleStopsLight(valueRole(n.values[i]!)) ? n.shapes[i]! : 0;
  const c = formCoverage(forms[i]!);
  const integrity = c === 0 ? 0 : damagedIntegrity(n.values[i]!);
  return integrity === 0 ? c : Math.min(c, integrityCoverage(integrity));
}

/** A per-cell bit set over a chunk (local index (x·E + z)·E + y). */
function bitSet(cells: number): Uint32Array {
  return new Uint32Array(cells >>> 5);
}

function setBit(m: Uint32Array, i: number): void {
  m[i >>> 5]! |= 1 << (i & 31);
}

/** Whether bit `i` of a cell bit set is set. */
export function cellBit(m: Uint32Array | null, i: number): boolean {
  return m !== null && ((m[i >>> 5]! >>> (i & 31)) & 1) === 1;
}

function occupancyOf(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array): OccupancyOut {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  const nb = e / BRICK_EDGE;
  const bricks = new Uint8Array(Math.ceil((nb * nb * nb) / 4));
  const mask = bitSet(e * e * e);
  let solid = 0;
  for (let bx = 0; bx < nb; bx++) for (let bz = 0; bz < nb; bz++) for (let by = 0; by < nb; by++) {
    let inBrick = 0;
    for (let x = bx * BRICK_EDGE; x < (bx + 1) * BRICK_EDGE; x++) for (let z = bz * BRICK_EDGE; z < (bz + 1) * BRICK_EDGE; z++) for (let y = by * BRICK_EDGE; y < (by + 1) * BRICK_EDGE; y++) {
      if (!renderSolid(n, classes, forms, ((x + p) * s + (z + p)) * s + (y + p))) continue;
      setBit(mask, (x * e + z) * e + y);
      inBrick++;
    }
    solid += inBrick;
    const flag = inBrick === 0 ? OCCUPANCY.empty : inBrick === BRICK_EDGE ** 3 ? OCCUPANCY.solid : OCCUPANCY.mixed;
    const k = (bx * nb + bz) * nb + by;
    bricks[k >>> 2]! |= flag << ((k & 3) * 2);
  }
  const flag = solid === 0 ? OCCUPANCY.empty : solid === e * e * e ? OCCUPANCY.solid : OCCUPANCY.mixed;
  return { flag, bricks, mask: flag === OCCUPANCY.mixed ? mask : null };
}

function lightOf(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array): LightOut {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  const full = bitSet(e * e * e);
  const cells: number[] = [];
  const cover: number[] = [];
  let fulls = 0;
  let first = -1;
  let uniform = true;
  let undrawn: Uint32Array | null = null;
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) for (let y = 0; y < e; y++) {
    const j = ((x + p) * s + (z + p)) * s + (y + p);
    const c = coverage(n, classes, forms, j);
    if (first < 0) first = c;
    else if (c !== first) uniform = false;
    const i = (x * e + z) * e + y;
    if (c > 0 && (classes[j]! & CLASS_MASK) === ASSEMBLY_CLASS.prop) setBit((undrawn ??= bitSet(e * e * e)), i);
    if (c === 255) {
      setBit(full, i);
      fulls++;
    } else if (c > 0) {
      cells.push(i);
      cover.push(c);
    }
  }
  // A chunk with prop cells keeps its cells listed (with their mask), so the light stop can tell them from bodies.
  if (uniform && undrawn === null) return { uniform: first, full: null, partialCells: new Uint16Array(0), partialCover: new Uint8Array(0) };
  const out = { uniform: -1, full: fulls === 0 ? null : full, partialCells: Uint16Array.from(cells), partialCover: Uint8Array.from(cover) };
  return undrawn === null ? out : { ...out, undrawn };
}

function navOf(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array): NavOut {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  const blocks = bitSet(e * e * e);
  const standable: number[] = [];
  const clearance: number[] = [];
  let blocking = 0;
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const col = ((x + p) * s + (z + p)) * s + p;
    for (let y = 0; y < e; y++) {
      const i = col + y;
      const local = (x * e + z) * e + y;
      if (navBlocks(n, classes, forms, i)) {
        setBit(blocks, local);
        blocking++;
        continue;
      }
      if (!formSupports(forms[i - 1]!) && !solidGround(n, classes, i - 1)) continue;
      let free = 0;
      while (free < NAV_CLEARANCE_CELLS && y + free < e && !navBlocks(n, classes, forms, i + free)) free++;
      standable.push(local);
      clearance.push(free < NAV_CLEARANCE_CELLS && y + free === e ? free | NAV_CLEARANCE_CONTINUES : free);
    }
  }
  const all = blocking === e * e * e;
  return { blocking: blocking === 0 ? OCCUPANCY.empty : all ? OCCUPANCY.solid : OCCUPANCY.mixed, blocks: blocking === 0 || all ? null : blocks, standable: Uint16Array.from(standable), clearance: Uint8Array.from(clearance) };
}

/**
 * Collision boxes: whole-box cells merged into vertical runs, runs merged
 * along z where equal, then those slabs merged along x where equal; every
 * other shape (a beam's bar, a rail's panel, a post) one box a cell, its
 * declared shape's. Ground collides against its surface, liquid not at
 * all. A cell a break took something of (`broken`) collides in the eighths
 * of it that stand, one or a few boxes a cell after the merged ones, so a
 * body or a ray passes where the wall is seen to be open. Boxes carry no
 * material (a physics material comes from the shader data's cell, where a
 * game needs one). Cells drawn nowhere (a barrier) are merged
 * apart from the drawn ones, after them, as the full run's last
 * {@link CollisionOut.undrawnBoxes}: a body made from them alone is one a
 * camera may look through, and a wall and the barrier beside it never
 * share a box.
 */
function collisionOf(n: Neighbourhood, forms: Uint8Array, roofs: Uint32Array, ramps: SurfaceBuffer, broken: CarvedBreak | null): CollisionOut {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  const S = COLLISION_STEPS_PER_CELL;
  const boxes: number[] = [];
  const undrawn = (i: number): boolean => isUndrawnRole(valueRole(n.values[i]!));
  /** The eighths of a cell that stand (all of a cell no break took anything of). */
  const stands = (i: number): number => (broken === null || forms[i] !== FORM_CUT ? EIGHTHS : broken.stands[broken.slots[i]! - 1]!);
  const drawnBoxes = mergeWholeCells(n, forms, roofs, (i) => !undrawn(i) && stands(i) === EIGHTHS, boxes);
  const undrawnBoxes = mergeWholeCells(n, forms, roofs, undrawn, boxes);
  const fullBoxes = drawnBoxes + undrawnBoxes;
  const b = [0, 0, 0, 0, 0, 0];
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) for (let y = 0; y < e; y++) {
    const i = ((x + p) * s + (z + p)) * s + (y + p);
    const f = forms[i]!;
    if (stands(i) !== EIGHTHS) {
      const parts = eighthBoxes(stands(i));
      for (let k = 0; k < parts.length; k += 3) boxes.push(x * S + parts[k]!, y * S + parts[k + 1]!, z * S + parts[k + 2]!);
      continue;
    }
    if (formShapeOf(f) === FORM_SHAPE.box || roofs[i] !== 0 || !formBox(f, b)) continue;
    boxes.push(x * S + b[0]!, y * S + b[1]!, z * S + b[2]!, x * S + b[3]!, y * S + b[4]!, z * S + b[5]!);
  }
  const out = { boxes: Uint16Array.from(boxes), fullBoxes, ramps };
  return undrawnBoxes === 0 ? out : { ...out, undrawnBoxes };
}

/** A cell's eighths, one bit each (x | y << 1 | z << 2). */
const EIGHTHS = 255;
const eighthBoxCache: (readonly number[] | undefined)[] = [];

/** The boxes over a set of a cell's eighths (collision steps from its corner: min x, y, z, max x, y, z each), as few as merging along y, then z, then x gives. */
function eighthBoxes(eighths: number): readonly number[] {
  const known = eighthBoxCache[eighths];
  if (known !== undefined) return known;
  const half = COLLISION_STEPS_PER_CELL / 2;
  let parts = Array.from({ length: 8 }, (_, k) => [k & 1, (k >> 1) & 1, k >> 2, (k & 1) + 1, ((k >> 1) & 1) + 1, (k >> 2) + 1]).filter((_, k) => ((eighths >> k) & 1) === 1);
  for (const axis of [1, 2, 0]) {
    const merged: number[][] = [];
    for (const p of parts) {
      const onto = merged.find((q) => q[axis + 3] === p[axis] && p.every((v, k) => k % 3 === axis || q[k] === v));
      if (onto === undefined) merged.push([...p]);
      else onto[axis + 3] = p[axis + 3]!;
    }
    parts = merged;
  }
  return (eighthBoxCache[eighths] = parts.flat().map((v) => v * half));
}

/**
 * The slabs of whole cells at one x (a run of y over a run of z), in the order they start: by z, then y. Reused from chunk
 * to chunk ({@link mergeWholeCells} walks every column of one).
 */
interface Slabs {
  n: number;
  readonly y0: Uint8Array;
  readonly y1: Uint8Array;
  readonly z0: Uint8Array;
  readonly z1: Uint8Array;
  /** The box each became part of. */
  readonly box: Int32Array;
}
/** At most every other cell of a column starts a run: 16 a column of the widest chunk, in each of its 32. */
const MOST_SLABS = 512;
const newSlabs = (): Slabs => ({ n: 0, y0: new Uint8Array(MOST_SLABS), y1: new Uint8Array(MOST_SLABS), z0: new Uint8Array(MOST_SLABS), z1: new Uint8Array(MOST_SLABS), box: new Int32Array(MOST_SLABS) });
let slabsNow = newSlabs();
let slabsBefore = newSlabs();
/** By the y a run starts at: the slab last grown or begun there (its other numbers say whether it is this one that goes on). */
const slabFrom = new Int32Array(64);

/** The whole-box cells `take` holds (by padded index) merged into boxes appended to `boxes`; how many. */
function mergeWholeCells(n: Neighbourhood, forms: Uint8Array, roofs: Uint32Array, take: (i: number) => boolean, boxes: number[]): number {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  const S = COLLISION_STEPS_PER_CELL;
  const whole = (i: number): boolean => formShapeOf(forms[i]!) === FORM_SHAPE.box && roofs[i] === 0 && take(i);
  const first = boxes.length / 6;
  let count = first;
  slabsBefore.n = 0;
  for (let x = 0; x < e; x++) {
    const now = slabsNow;
    const before = slabsBefore;
    now.n = 0;
    slabFrom.fill(-1);
    for (let z = 0; z < e; z++) {
      const col = ((x + p) * s + (z + p)) * s + p;
      let y = 0;
      while (y < e) {
        if (!whole(col + y)) {
          y++;
          continue;
        }
        let y1 = y + 1;
        while (y1 < e && whole(col + y1)) y1++;
        // The same run one z back goes on, else a slab begins.
        const open = slabFrom[y]!;
        if (open >= 0 && now.y1[open] === y1 && now.z1[open] === z) now.z1[open] = z + 1;
        else {
          const k = now.n++;
          now.y0[k] = y;
          now.y1[k] = y1;
          now.z0[k] = z;
          now.z1[k] = z + 1;
          slabFrom[y] = k;
        }
        y = y1;
      }
    }
    // Extend last x's box where this x has the same slab, else start a box. Both lists go by z0, then y0.
    let b = 0;
    for (let k = 0; k < now.n; k++) {
      const z0 = now.z0[k]!;
      const y0 = now.y0[k]!;
      while (b < before.n && (before.z0[b]! < z0 || (before.z0[b] === z0 && before.y0[b]! < y0))) b++;
      if (b < before.n && before.z0[b] === z0 && before.y0[b] === y0 && before.y1[b] === now.y1[k] && before.z1[b] === now.z1[k]) {
        const box = before.box[b]!;
        boxes[box * 6 + 3] = (x + 1) * S;
        now.box[k] = box;
      } else {
        now.box[k] = count++;
        boxes.push(x * S, y0 * S, z0 * S, (x + 1) * S, now.y1[k]! * S, now.z1[k]! * S);
      }
    }
    slabsNow = before;
    slabsBefore = now;
  }
  return count - first;
}

function countsOf(n: Neighbourhood, classes: Uint8Array): DerivedCounts {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  const c = { wall: 0, ground: 0, groundPartial: 0, beam: 0, rail: 0, liquid: 0 };
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) for (let y = 0; y < e; y++) {
    const i = ((x + p) * s + (z + p)) * s + (y + p);
    switch (classes[i]! & CLASS_MASK) {
      case ASSEMBLY_CLASS.wall:
        c.wall++;
        break;
      case ASSEMBLY_CLASS.ground:
        c.ground++;
        if (n.shapes[i]! < 255) c.groundPartial++;
        break;
      case ASSEMBLY_CLASS.beam:
        c.beam++;
        break;
      case ASSEMBLY_CLASS.rail:
        c.rail++;
        break;
      case ASSEMBLY_CLASS.liquid:
        c.liquid++;
        break;
      default:
    }
  }
  return c;
}

/**
 * The result for a chunk whose evaluated region (the chunk and the
 * consumers' margin) is one class and one shape everywhere (deep ground,
 * open sky, the inside of a wall mass): nothing to draw, nothing to stand
 * on, one value per consumer. The same arrays the general path would give,
 * without its per-cell passes; null when the region is not uniform. Material
 * and wetness do not decide it (only the shader data reads them), so a
 * material change never moves a chunk between the two paths.
 */
/** A region of one class and one shape ({@link uniformRegion}): its class byte, its class, its shape. */
interface UniformRegion {
  readonly k0: number;
  readonly k: number;
  readonly s0: number;
}

/** The evaluated region's one class and shape, or null when it is not uniform (what {@link uniformDerived} is made from); `cuts`: a damaged cell beside the unit may cut into it. */
function uniformRegion(n: Neighbourhood, classes: Uint8Array, cuts: boolean): UniformRegion | null {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  const lo = p - 1;
  const hi = p + e + 1;
  const first = (lo * s + lo) * s + lo;
  const k0 = classes[first]!;
  const s0 = n.shapes[first]!;
  const k = k0 & CLASS_MASK;
  if (k0 !== k || (k !== ASSEMBLY_CLASS.empty && k !== ASSEMBLY_CLASS.wall && k !== ASSEMBLY_CLASS.ground && k !== ASSEMBLY_CLASS.liquid)) return null;
  for (let x = lo; x < hi; x++) for (let z = lo; z < hi; z++) {
    const row = (x * s + z) * s;
    for (let y = lo; y < hi; y++) if (classes[row + y] !== k0 || n.shapes[row + y] !== s0) return null;
  }
  // A damaged cell in a body region is still a body to every consumer but light: the general path gives its coverage, and what a break leaves of the cells round it.
  if (k === ASSEMBLY_CLASS.wall) {
    const from = cuts ? lo : p;
    const to = cuts ? hi : p + e;
    for (let x = from; x < to; x++) for (let z = from; z < to; z++) {
      const row = (x * s + z) * s;
      for (let y = from; y < to; y++) if (damagedIntegrity(n.values[row + y]!) !== 0) return null;
    }
  }
  return { k0, k, s0 };
}

/** A uniform region's collision: one box for a body mass, nothing for the rest (no ground surface, no ramps). */
function uniformCollision(e: number, u: UniformRegion): CollisionOut {
  let boxes = new Uint16Array(0);
  if (u.k === ASSEMBLY_CLASS.wall) {
    const S = COLLISION_STEPS_PER_CELL;
    boxes = Uint16Array.of(0, 0, 0, e * S, e * S, e * S);
  }
  return { boxes, fullBoxes: boxes.length / 6, ramps: emptySurface() };
}

function uniformDerived(n: Neighbourhood, rules: AssemblyRuleSet, u: UniformRegion, level: number, table: PieceTable | null, times?: DeriveTimes): DerivedData {
  const e = n.edge;
  const { k0, k, s0 } = u;
  const cells = e * e * e;
  // A uniform region holds no case of another form than its class's (deriveChunk checks a body region's cases).
  const form = classForm(k0);
  const ground = k === ASSEMBLY_CLASS.ground && s0 >= SURFACE_ISO;
  const solid = formShapeOf(form) === FORM_SHAPE.box || ground;
  const blocks = formShapeOf(form) !== FORM_SHAPE.none || ground;
  const flag = solid ? OCCUPANCY.solid : OCCUPANCY.empty;
  const nb = e / BRICK_EDGE;
  const bricks = new Uint8Array(Math.ceil((nb * nb * nb) / 4)).fill(flag * 0x55);
  const empty: SurfaceBuffer = { vertexCount: 0, vertices: new Uint8Array(0), indices: new Uint16Array(0) };
  const count = (c: number): number => (k === c ? cells : 0);
  const occupancy: OccupancyOut = { flag, bricks, mask: null };
  return {
    v: DERIVED_FORMAT_VERSION,
    rules: rulesRef(rules),
    edge: e,
    level,
    occupancy,
    light: { uniform: k === ASSEMBLY_CLASS.ground ? s0 : formCoverage(form), full: null, partialCells: new Uint16Array(0), partialCover: new Uint8Array(0) },
    collision: uniformCollision(e, u),
    nav: { blocking: blocks ? OCCUPANCY.solid : OCCUPANCY.empty, blocks: null, standable: new Uint16Array(0), clearance: new Uint8Array(0) },
    ground: empty,
    base: { ...empty, vertices: new Uint8Array(0), indices: new Uint16Array(0) },
    instances: { count: 0, data: new Uint8Array(0) },
    shader: shaderOfNeighbourhood(n, table),
    counts: { wall: count(ASSEMBLY_CLASS.wall), ground: count(ASSEMBLY_CLASS.ground), groundPartial: k === ASSEMBLY_CLASS.ground && s0 < 255 ? cells : 0, beam: 0, rail: 0, liquid: count(ASSEMBLY_CLASS.liquid) },
    regions: regionsOf(n, occupancy, level, times),
  };
}

/** Per thread, by neighbourhood size: the cells' cases (a u16 a cell beside the class byte) and forms (a byte) of the derive running. */
const caseScratches = new Map<number, Uint16Array>();
const formScratches = new Map<number, Uint8Array>();
const roofScratches = new Map<number, Uint32Array>();
const edgeScratches = new Map<number, EdgeMasks>();

function u16Scratch(map: Map<number, Uint16Array>, len: number): Uint16Array {
  let a = map.get(len);
  if (a === undefined) {
    a = new Uint16Array(len);
    map.set(len, a);
  }
  return a;
}

/** Whether every cell the consumers read of a uniform body region keeps the body's form once its case is resolved. */
function bodyFormsOnly(n: Neighbourhood, rules: AssemblyRuleSet, classes: Uint8Array, cases: Uint16Array, forms: Uint8Array, level: number, table: PieceTable | null): boolean {
  evaluateCases(n, rules, level, cases);
  evaluateForms(n, rules, classes, cases, forms, table);
  const s = n.side;
  const lo = n.pad - 1;
  const hi = n.pad + n.edge + 1;
  for (let x = lo; x < hi; x++) for (let z = lo; z < hi; z++) {
    const row = (x * s + z) * s;
    for (let y = lo; y < hi; y++) if (forms[row + y] !== FORM_BODY) return false;
  }
  return true;
}

/** A fresh empty surface (never shared: a result's buffers are transferred to the thread that draws). */
function emptySurface(): SurfaceBuffer {
  return { vertexCount: 0, vertices: new Uint8Array(0), indices: new Uint16Array(0) };
}

/** Microseconds the parts of a derive took (for measurements). */
export interface DeriveTimes {
  evaluateUs: number;
  consumersUs: number;
  meshUs: number;
  /** The relief patches, when they were asked for. */
  reliefUs?: number;
  /** The open regions (level 0). */
  regionsUs?: number;
  /** The liquid part (level 0, a unit holding liquid or asked for it alone). */
  liquidUs?: number;
  /** The gas part (level 0, a unit holding gas or asked for it alone). */
  gasUs?: number;
}

/** The one assembly evaluation of a unit: its classes (in `classes`), then its cases and forms, or the uniform region it is. */
function evaluateUnit(n: Neighbourhood, rules: AssemblyRuleSet, classes: Uint8Array, level: number, table: PieceTable | null): { readonly uniform: UniformRegion | null; readonly cases: Uint16Array; readonly forms: Uint8Array } {
  evaluateAssembly(n, rules, classes);
  const uniform = uniformRegion(n, classes, level === 0 && table?.cuts === true);
  const cases = u16Scratch(caseScratches, classes.length);
  let forms = formScratches.get(classes.length);
  if (forms === undefined) formScratches.set(classes.length, (forms = new Uint8Array(classes.length)));
  // A uniform region (one class and shape: deep ground, open sky, the inside of a mass) draws no piece, so it
  // resolves no cases, unless it is a body whose cells could still have cases of another form than the box
  // (a margin cell's case reads cells past the region): those are checked, and any such form takes the general path.
  if (uniform !== null && (uniform.k !== ASSEMBLY_CLASS.wall || rules.resolveCases === undefined || bodyFormsOnly(n, rules, classes, cases, forms, level, table))) return { uniform, cases, forms };
  // Cases and forms stay in this job, read by the consumers beside the classes.
  evaluateCases(n, rules, level, cases);
  evaluateForms(n, rules, classes, cases, forms, table);
  return { uniform: null, cases, forms };
}

/** The ground surface and the roofs (their cell words and ramp planes) of an evaluated unit: what collision is made of. */
function groundAndRamps(n: Neighbourhood, rules: AssemblyRuleSet, classes: Uint8Array, table: PieceTable | null, pieced: boolean): { ground: SurfaceBuffer; roofs: Uint32Array; crackOf: ((v: number) => number) | null; ramps: SurfaceBuffer } {
  const damage = pieced && rulesDrawDamage(rules);
  const ground = terrainSurface(n, damage && table !== null && table.cuts ? (v) => bodyDensity(table, v) : undefined);
  let roofs = roofScratches.get(classes.length);
  if (roofs === undefined) roofScratches.set(classes.length, (roofs = new Uint32Array(classes.length)));
  // Cracks (damage stage 1) show where pieces do: a coarser node's construction is intact.
  const crackOf = damage ? (v: number): number => crackStrengthOf(table, v) : null;
  const ramps = classifyRoofs(n, roofs, table, rulesDrawDamage(rules)) === 0 ? emptySurface() : roofSurface(n, roofs, crackOf);
  return { ground, roofs, crackOf, ramps };
}

/** The break in an evaluated unit's damaged cells (carved-break.ts), its cells marked in `forms`: where pieces show, under a rule set that draws damage; null: there is none. */
function breakOf(n: Neighbourhood, rules: AssemblyRuleSet, forms: Uint8Array, roofs: Uint32Array, pieces: DerivePieces, level: number): CarvedBreak | null {
  if (!levelDrawsPieces(level) || !rulesDrawDamage(rules)) return null;
  const broken = findBreak(n, roofs, pieces.table, pieces.origin);
  if (broken !== null) markBreak(broken, forms);
  return broken;
}

/**
 * A unit's collision alone (what a physics body is made of: its boxes, its roof ramps, its ground surface), from
 * the same evaluation and the same code as {@link deriveChunk}, so its arrays are byte for byte the full derive's
 * `collision` and `ground`. It builds no base surface, pieces, relief, light, navigation, occupancy or shader data:
 * the streaming's collision-only path round moving bodies, where nothing else of the unit is wanted yet.
 */
export function deriveCollision(n: Neighbourhood, rules: AssemblyRuleSet, scratch?: Uint8Array, times?: DeriveTimes, level = 0, pieces: DerivePieces = NO_PIECES): CollisionPart {
  if (!Number.isInteger(level) || level < 0) throw new RangeError(`derive: level ${level}`);
  n.level = level;
  const table = pieces.table;
  if (table !== null && (table.rules.id !== rules.id || table.rules.version !== rules.version)) throw new RangeError(`derive: a piece table of rules ${table.rules.id} v${table.rules.version} for rules ${rules.id} v${rules.version}`);
  const classes = scratch !== undefined && scratch.length === n.values.length ? scratch : new Uint8Array(n.values.length);
  const t0 = performance.now();
  const ev = evaluateUnit(n, rules, classes, level, table);
  const t1 = performance.now();
  if (times !== undefined) times.evaluateUs += (t1 - t0) * 1000;
  if (ev.uniform !== null) return { edge: n.edge, level, collision: uniformCollision(n.edge, ev.uniform), ground: emptySurface() };
  const { ground, roofs, ramps } = groundAndRamps(n, rules, classes, table, levelDrawsPieces(level));
  const broken = breakOf(n, rules, ev.forms, roofs, pieces, level);
  const collision = collisionOf(n, level === 0 ? collisionForms(n, ev.forms, pieces.origin, pieces.pass) : ev.forms, roofs, ramps, broken);
  if (times !== undefined) times.meshUs += (performance.now() - t1) * 1000;
  return { edge: n.edge, level, collision, ground };
}

/** A unit's collision alone ({@link deriveCollision}): the full derive's `collision` and `ground`, nothing else. */
export interface CollisionPart {
  readonly edge: number;
  readonly level: number;
  readonly collision: CollisionOut;
  readonly ground: SurfaceBuffer;
}

/** A collision part's buffers, for a postMessage transfer list. */
export function collisionPartTransfer(c: CollisionPart, out: ArrayBuffer[] = []): ArrayBuffer[] {
  for (const a of [c.collision.boxes, c.collision.ramps.vertices, c.collision.ramps.indices, c.ground.vertices, c.ground.indices]) if (a.buffer instanceof ArrayBuffer && !out.includes(a.buffer)) out.push(a.buffer);
  return out;
}

/** Bytes a collision part holds in memory (what the streaming budget counts). */
export function collisionPartBytes(c: CollisionPart): number {
  return c.collision.boxes.byteLength + c.collision.ramps.vertices.byteLength + c.collision.ramps.indices.byteLength + c.ground.vertices.byteLength + c.ground.indices.byteLength;
}

/**
 * Derives a chunk from its filled neighbourhood (pad = jobRadius(rules)):
 * the one assembly evaluation, then every consumer's output from it.
 * Deterministic: the same voxels give the same arrays. A mip node derives
 * the same way from its own cells (`level` > 0): the rule set's thresholds
 * and the mesher read cells, whatever their size.
 */
export function deriveChunk(n: Neighbourhood, rules: AssemblyRuleSet, scratch?: Uint8Array, times?: DeriveTimes, level = 0, pieces: DerivePieces = NO_PIECES, relief = false, flow: UnitFlow | null = null): DerivedData {
  if (!Number.isInteger(level) || level < 0) throw new RangeError(`derive: level ${level}`);
  // The cells are read at this level: which roles are bodies (the rule sets, the forms, the light, the shader data).
  n.level = level;
  const table = pieces.table;
  if (table !== null && (table.rules.id !== rules.id || table.rules.version !== rules.version)) throw new RangeError(`derive: a piece table of rules ${table.rules.id} v${table.rules.version} for rules ${rules.id} v${rules.version}`);
  const classes = scratch !== undefined && scratch.length === n.values.length ? scratch : new Uint8Array(n.values.length);
  const t0 = performance.now();
  // Built from the voxels alone (no class or case), at level 0, where the near ring draws it.
  const tl = performance.now();
  const liquid = level === 0 ? liquidOfNeighbourhood(n, flow) : null;
  const tg = performance.now();
  if (liquid !== null && times !== undefined) times.liquidUs = (times.liquidUs ?? 0) + (tg - tl) * 1000;
  const gas = level === 0 ? gasOfNeighbourhood(n) : null;
  if (gas !== null && times !== undefined) times.gasUs = (times.gasUs ?? 0) + (performance.now() - tg) * 1000;
  const media = { ...(liquid === null ? {} : { liquid }), ...(gas === null ? {} : { gas }) };
  const ev = evaluateUnit(n, rules, classes, level, table);
  if (ev.uniform !== null) {
    if (times !== undefined) times.evaluateUs += (performance.now() - t0) * 1000;
    const u = uniformDerived(n, rules, ev.uniform, level, table, times);
    return liquid === null && gas === null ? { ...u, uniform: true } : { ...u, ...media };
  }
  const { cases, forms } = ev;
  const t1 = performance.now();
  const pieced = levelDrawsPieces(level);
  const { ground, roofs, crackOf, ramps } = groundAndRamps(n, rules, classes, table, pieced);
  const broken = breakOf(n, rules, forms, roofs, pieces, level);
  const cut = broken === null ? emptySurface() : breakSurface(broken, roofs, crackOf);
  const bodies = baseSurface(n, classes, forms, !pieced, roofs, crackOf);
  const base = appendSurface(appendSurface(bodies, ramps), cut);
  let instances: InstanceList;
  if (pieced && table !== null && rules.catalogue !== undefined) {
    let edges = edgeScratches.get(classes.length);
    if (edges === undefined) edgeScratches.set(classes.length, (edges = createEdgeMasks(n)));
    evaluateEdges(n, rules, level, edges, table);
    const inputs: PieceInputs = { n, forms, pieces, level, roofs, edges, catalogue: rules.catalogue };
    instances = detailInstances(n, cellPiecesRunner(inputs));
  } else {
    instances = { count: 0, data: new Uint8Array(0) };
  }
  const t2 = performance.now();
  const reliefPart: ReliefPart | undefined = !relief || !pieced ? undefined : { patches: reliefPatches(n, classes, forms, roofs, crackOf, table === null || rules.catalogue === undefined ? null : { table, catalogue: rules.catalogue }), bodyIndices: bodies.indices.length };
  const t3 = performance.now();
  const collision = collisionOf(n, level === 0 ? collisionForms(n, forms, pieces.origin, pieces.pass) : forms, roofs, ramps, broken);
  const left = broken === null ? undefined : cutCells(broken);
  const occupancy = { ...occupancyOf(n, classes, forms), ...(left === undefined ? {} : { cut: left }) };
  const out: DerivedData = {
    v: DERIVED_FORMAT_VERSION,
    rules: rulesRef(rules),
    edge: n.edge,
    level,
    occupancy,
    light: lightOf(n, classes, forms),
    collision,
    nav: navOf(n, classes, forms),
    ground,
    base,
    instances,
    shader: shaderOfNeighbourhood(n, table),
    counts: countsOf(n, classes),
    ...(reliefPart === undefined ? {} : { relief: reliefPart }),
    ...media,
  };
  const t4 = performance.now();
  // Timed apart from the consumers above: the regions read the occupancy they made.
  (out as { regions?: OpenRegionsOut | null }).regions = regionsOf(n, occupancy, level, times);
  if (times !== undefined) {
    times.evaluateUs += (t1 - t0) * 1000;
    times.meshUs += (t2 - t1) * 1000;
    times.consumersUs += (t4 - t3) * 1000;
    if (reliefPart !== undefined) times.reliefUs = (times.reliefUs ?? 0) + (t3 - t2) * 1000;
  }
  return out;
}

/** Every array of a derived chunk, in a fixed order (canonical bytes, transfer lists, byte counts). */
function arraysOf(d: DerivedData): ArrayBufferView[] {
  const out: ArrayBufferView[] = [d.occupancy.bricks];
  if (d.occupancy.mask !== null) out.push(d.occupancy.mask);
  if (d.occupancy.cut !== undefined) out.push(d.occupancy.cut.cells, d.occupancy.cut.points);
  if (d.light.full !== null) out.push(d.light.full);
  out.push(d.light.partialCells, d.light.partialCover, d.collision.boxes, d.collision.ramps.vertices, d.collision.ramps.indices);
  // Only where a unit holds prop cells: a derive without them keeps its bytes.
  if (d.light.undrawn !== undefined) out.push(d.light.undrawn);
  if (d.nav.blocks !== null) out.push(d.nav.blocks);
  out.push(d.nav.standable, d.nav.clearance, d.ground.vertices, d.ground.indices, d.base.vertices, d.base.indices, d.instances.data, d.shader.palette, d.shader.ids);
  if (d.regions != null) out.push(...openRegionsArrays(d.regions));
  return out;
}

/** Bytes a derived chunk holds in memory (its arrays; what the streaming budget counts). */
export function derivedBytes(d: DerivedData): number {
  let n = (d.relief?.patches.byteLength ?? 0) + liquidBytes(d.liquid) + gasBytes(d.gas);
  for (const a of arraysOf(d)) n += a.byteLength;
  return n;
}

/** Bytes per consumer (for reports). */
export function derivedPartBytes(d: DerivedData): { occupancy: number; light: number; collision: number; nav: number; ground: number; base: number; instances: number; shader: number; regions: number; liquid: number; gas: number } {
  const b = (a: ArrayBufferView | null): number => a?.byteLength ?? 0;
  return {
    occupancy: b(d.occupancy.bricks) + b(d.occupancy.mask) + b(d.occupancy.cut?.cells ?? null) + b(d.occupancy.cut?.points ?? null),
    light: b(d.light.full) + b(d.light.partialCells) + b(d.light.partialCover) + b(d.light.undrawn ?? null),
    collision: b(d.collision.boxes) + b(d.collision.ramps.vertices) + b(d.collision.ramps.indices),
    nav: b(d.nav.blocks) + b(d.nav.standable) + b(d.nav.clearance),
    ground: b(d.ground.vertices) + b(d.ground.indices),
    base: b(d.base.vertices) + b(d.base.indices),
    instances: b(d.instances.data),
    shader: shaderBytes(d.shader),
    regions: d.regions == null ? 0 : openRegionsBytes(d.regions),
    liquid: liquidBytes(d.liquid),
    gas: gasBytes(d.gas),
  };
}

/** A derived chunk's buffers, for a postMessage transfer list. */
export function derivedTransfer(d: DerivedData, out: ArrayBuffer[] = []): ArrayBuffer[] {
  for (const a of arraysOf(d)) if (a.buffer instanceof ArrayBuffer && !out.includes(a.buffer)) out.push(a.buffer);
  for (const q of [d.relief?.patches.buffer, ...liquidBuffers(d.liquid).map((b) => b.buffer), d.gas?.runs.buffer, d.gas?.densities.buffer]) if (q instanceof ArrayBuffer && q.byteLength > 0 && !out.includes(q)) out.push(q);
  return out;
}

const rulesIdBytes = new Map<string, Uint8Array>();

function encodedRulesId(id: string): Uint8Array {
  let bytes = rulesIdBytes.get(id);
  if (bytes === undefined) {
    bytes = utf8Encode(id);
    rulesIdBytes.set(id, bytes);
  }
  return bytes;
}

const derivedHeaderScratch = new Int32Array(32);

/** Write the canonical header words shared by {@link encodeDerived} and {@link hashDerived}; returns the word count. */
function writeDerivedHeaderWords(d: DerivedData, out: Int32Array): number {
  let n = 0;
  out[n++] = d.v;
  out[n++] = d.edge;
  out[n++] = d.rules.version;
  out[n++] = d.rules.radius;
  out[n++] = d.occupancy.flag;
  out[n++] = d.light.uniform + 1;
  out[n++] = d.collision.fullBoxes;
  out[n++] = d.nav.blocking;
  out[n++] = d.ground.vertexCount;
  out[n++] = d.base.vertexCount;
  out[n++] = d.instances.count;
  out[n++] = d.shader.side;
  out[n++] = d.occupancy.mask === null ? 0 : 1;
  out[n++] = d.light.full === null ? 0 : 1;
  out[n++] = d.nav.blocks === null ? 0 : 1;
  out[n++] = d.shader.width;
  out[n++] = d.level;
  out[n++] = d.collision.ramps.vertexCount;
  const r = d.regions;
  if (r == null) {
    out[n++] = -1;
  } else {
    out[n++] = r.count;
    out[n++] = r.labels === null ? 0 : r.labels.BYTES_PER_ELEMENT;
    out[n++] = r.sky === null ? 0 : 1;
    out[n++] = r.skyUniform;
    out[n++] = r.connect;
  }
  if (d.light.undrawn !== undefined) out[n++] = 1;
  // The undrawn boxes' count is written negative, so it never reads as the light's flag before it.
  if (d.collision.undrawnBoxes !== undefined) out[n++] = -d.collision.undrawnBoxes;
  return n;
}

/**
 * Canonical bytes of a derived chunk (little-endian): the header (format
 * version, edge, rules id, version and radius, the flags) then every array
 * with its length. Equal results give equal bytes; used to compare and
 * hash results, never stored. A relief part is left out: it is a drawing
 * of the same surfaces, so a derive with it gives the bytes of one without.
 */
export function encodeDerived(d: DerivedData): Uint8Array {
  const id = encodedRulesId(d.rules.id);
  const arrays = arraysOf(d);
  const flagCount = writeDerivedHeaderWords(d, derivedHeaderScratch);
  let size = 4 + id.length + 4 * flagCount;
  for (const a of arrays) size += 4 + a.byteLength;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let o = 0;
  view.setUint32(o, id.length, true);
  o += 4;
  out.set(id, o);
  o += id.length;
  for (let i = 0; i < flagCount; i++) {
    view.setInt32(o, derivedHeaderScratch[i]!, true);
    o += 4;
  }
  for (const a of arrays) {
    view.setUint32(o, a.byteLength, true);
    o += 4;
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), o);
    o += a.byteLength;
  }
  return out;
}

/** CRC-32 of {@link encodeDerived} without allocating the concatenated byte buffer. */
export function hashDerived(d: DerivedData): number {
  const id = encodedRulesId(d.rules.id);
  const flagCount = writeDerivedHeaderWords(d, derivedHeaderScratch);
  let c = 0xffffffff;
  c = crc32U32LE(c, id.length);
  c = crc32Update(c, id);
  for (let i = 0; i < flagCount; i++) c = crc32U32LE(c, derivedHeaderScratch[i]!);
  const arrays = arraysOf(d);
  for (let i = 0; i < arrays.length; i++) {
    const a = arrays[i]!;
    c = crc32U32LE(c, a.byteLength);
    c = crc32Update(c, new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  }
  return (c ^ 0xffffffff) >>> 0;
}
