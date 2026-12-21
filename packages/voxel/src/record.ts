/**
 * The voxel record: what one cell of a voxel world stores, as one 32-bit
 * value.
 *
 *   bits  0–11  material   (4,096 ids a world; 0 is air)
 *   bits 12–15  role       (what the voxel is for: terrain, wall, roof, …)
 *   bits 16–19  shape      (16 levels: a fill, a liquid's level, a block's integrity, a gas's density, a prop's or a barrier's coverage)
 *   bits 20–22  wetness    (0 dry … 7 soaked; a gas, a prop or a barrier holds none)
 *   bits 23–31  reserved   (0; the next per-voxel field takes them)
 *
 * The value is the unit everywhere: palettes, aprons, cell deltas, region
 * uniform entries, saves and the runtime overlay all hold whole values, so
 * a read or write of one voxel is one 32-bit load or store. Orientation is
 * not stored: a structure's grid carries its rotation, stamps are rotated
 * before they are voxelized and details come from the arrangement.
 * Beams, banisters and edge pieces are not roles either: they are inferred
 * from the arrangement, never stored.
 *
 * Every form that stores raw values outside the chunk codec names the value
 * form it holds ({@link RECORD_VALUE_FORM}).
 *
 * This module names the roles (the format's constants); what a role does
 * is the role traits table's (role-traits.ts), which every consumer asks.
 */
import { INTEGRITY_ROLES, isDryRole, isIntegrityRole, ROLE_SLOTS, ROLE_TRAITS, type RoleMedium } from './role-traits';

/** One voxel's fields (material 12 bits, role 4, shape 4, wetness 3). */
export interface VoxelRecord {
  /** Material id; 0 is air. */
  material: number;
  /** Role ({@link VOXEL_ROLE}); architectural detail is inferred, never stored. */
  role: number;
  /** Fill level: 0 empty … {@link SHAPE_FULL} full; between is a surface (or a liquid's fill, or a gas's density: {@link SHAPE_FULL} its material's full density). */
  shape: number;
  /** Wetness: 0 dry … {@link WETNESS_MAX}. Feeds shading only. */
  wetness: number;
}

/**
 * Roles: what a stored voxel is for. Values past {@link VOXEL_ROLE_COUNT}
 * are unassigned and refused (room for 16). Beams, banisters and edge
 * pieces are not roles: the assembly rules read them from the arrangement
 * of the voxels around them.
 */
export const VOXEL_ROLE = Object.freeze({
  air: 0,
  terrain: 1,
  liquid: 2,
  wall: 3,
  floor: 4,
  roof: 5,
  foundation: 6,
  stair: 7,
  pillar: 8,
  opening: 9,
  gas: 10,
  prop: 11,
  barrier: 12,
});

/** Roles assigned so far; a stored role of this value or above is refused. */
export const VOXEL_ROLE_COUNT = 13;

// The traits table's rows are these roles: a name a row, and no row past the assigned ones.
for (let r = 0; r < ROLE_SLOTS; r++) {
  const name = Object.entries(VOXEL_ROLE).find(([, id]) => id === r)?.[0] ?? null;
  if ((ROLE_TRAITS[r]!.name ?? null) !== name || (name !== null) !== r < VOXEL_ROLE_COUNT) throw new RangeError(`role traits: row ${r} is ${ROLE_TRAITS[r]!.name ?? 'unassigned'}, the record's role ${r} is ${name ?? 'unassigned'}`);
}

/** Material id of air. */
export const MATERIAL_AIR = 0;

/** Bits of a material id: 4,096 ids a world (a format width, not a count cap on anything else). */
export const MATERIAL_BITS = 12;
/** Bits of a role (room for 16; {@link VOXEL_ROLE_COUNT} are assigned). */
export const ROLE_BITS = 4;
/** Bits of a shape: 16 fill levels. */
export const SHAPE_BITS = 4;
/** Bits of wetness: 8 levels. */
export const WETNESS_BITS = 3;
/** Bits no field uses yet; they must be 0 and are refused otherwise. */
export const RESERVED_BITS = 32 - MATERIAL_BITS - ROLE_BITS - SHAPE_BITS - WETNESS_BITS;

export const ROLE_SHIFT = MATERIAL_BITS;
export const SHAPE_SHIFT = ROLE_SHIFT + ROLE_BITS;
export const WETNESS_SHIFT = SHAPE_SHIFT + SHAPE_BITS;
export const RESERVED_SHIFT = WETNESS_SHIFT + WETNESS_BITS;

/** The largest material id. */
export const MATERIAL_ID_MAX = 2 ** MATERIAL_BITS - 1;
/** Shape of an empty cell. */
export const SHAPE_EMPTY = 0;
/** Shape of a full cell. */
export const SHAPE_FULL = 2 ** SHAPE_BITS - 1;
/** The largest wetness. */
export const WETNESS_MAX = 2 ** WETNESS_BITS - 1;

/** Mask of the role field once shifted down by {@link ROLE_SHIFT}. */
export const ROLE_MASK = 2 ** ROLE_BITS - 1;
if (ROLE_SLOTS !== ROLE_MASK + 1) throw new RangeError('role traits: the table and the role field differ in size');
const SHAPE_MASK = 2 ** SHAPE_BITS - 1;
const WETNESS_MASK = 2 ** WETNESS_BITS - 1;

/** A voxel value from its fields (each must fit its width; callers check with {@link checkVoxel}). */
export function recordValue(material: number, role: number, shape: number, wetness: number): number {
  return (material | (role << ROLE_SHIFT) | (shape << SHAPE_SHIFT) | (wetness << WETNESS_SHIFT)) >>> 0;
}

export function valueMaterial(v: number): number {
  return v & MATERIAL_ID_MAX;
}

export function valueRole(v: number): number {
  return (v >>> ROLE_SHIFT) & ROLE_MASK;
}

export function valueShape(v: number): number {
  return (v >>> SHAPE_SHIFT) & SHAPE_MASK;
}

export function valueWetness(v: number): number {
  return (v >>> WETNESS_SHIFT) & WETNESS_MASK;
}

/** The reserved bits of a value (0 in every value this format holds). */
export function valueReserved(v: number): number {
  return v >>> RESERVED_SHIFT;
}

/** A record's value; air is always 0, whatever its other fields say. */
export function valueOf(v: Readonly<VoxelRecord>): number {
  return v.material === MATERIAL_AIR ? 0 : recordValue(v.material, v.role, v.shape, v.wetness);
}

/** Writes a value's fields into `out`. */
export function readValue(value: number, out: VoxelRecord): VoxelRecord {
  out.material = valueMaterial(value);
  out.role = valueRole(value);
  out.shape = valueShape(value);
  out.wetness = valueWetness(value);
  return out;
}

/** Density 0 … 255 of a shape (the scale the derived consumers' thresholds use). */
export const DENSITY_FULL = 255;
const DENSITY_STEP = DENSITY_FULL / SHAPE_FULL;

/** A shape's density on the 0 … {@link DENSITY_FULL} scale. */
export function shapeDensity(shape: number): number {
  return shape * DENSITY_STEP;
}

/**
 * The construction roles: what a builder places as whole blocks. Their
 * shape is the cell's **integrity** ({@link SHAPE_FULL} intact, lower a
 * damage stage, as many as a game uses; fully broken is air), never a fill:
 * a damaged block stays a whole block for every consumer until it is air.
 * Terrain's shape is its fill, a liquid's its fill level.
 */
export const CONSTRUCTION_ROLES: readonly number[] = INTEGRITY_ROLES;

/** Whether a role is a construction role (its shape is integrity, {@link CONSTRUCTION_ROLES}). */
export function isConstructionRole(role: number): boolean {
  return isIntegrityRole(role);
}

/**
 * A value's integrity when it is a damaged construction cell (1 … one below
 * {@link SHAPE_FULL}), else 0: an intact block, air (shape 0 reads as
 * empty) or any other role. Its kit's damage stage decides how it is drawn (damage-stages.ts).
 */
export function damagedIntegrity(v: number): number {
  const shape = valueShape(v);
  return shape !== SHAPE_EMPTY && shape < SHAPE_FULL && isIntegrityRole(valueRole(v)) && valueMaterial(v) !== MATERIAL_AIR ? shape : 0;
}

/**
 * How full a cell of `role` with stored `shape` is for the consumers
 * (meshes, collision, light, navigation, mips, cases): a construction cell
 * with any integrity is full; every other role's shape is its fill.
 */
export function fillLevel(role: number, shape: number): number {
  return shape !== SHAPE_EMPTY && isIntegrityRole(role) ? SHAPE_FULL : shape;
}

/**
 * Density 0 … 255 indexed by `(shape << ROLE_BITS) | role`, matching the low
 * byte of `v >>> ROLE_SHIFT` in a packed voxel value.
 */
export const ROLE_SHAPE_DENSITY = new Uint8Array(256);
for (let r = 0; r < ROLE_SLOTS; r++) {
  for (let s = 0; s <= SHAPE_FULL; s++) {
    ROLE_SHAPE_DENSITY[(s << ROLE_BITS) | r] = shapeDensity(fillLevel(r, s));
  }
}

/** A value's density for the consumers ({@link fillLevel} on the {@link DENSITY_FULL} scale). */
export function valueDensity(v: number): number {
  return ROLE_SHAPE_DENSITY[(v >>> ROLE_SHIFT) & 0xff]!;
}

/**
 * The wetness a cell of `role` holds: a gas or a prop holds none (its
 * value's wetness bits are 0), every other role what it is given. A writer that keeps a
 * cell's role and sets its wetness (rain over a region) passes through here.
 */
export function heldWetness(role: number, wetness: number): number {
  return isDryRole(role) ? 0 : wetness;
}

/**
 * The record value form: how a raw value is laid out where a format stores
 * it outside the chunk codec (region uniform entries, cell deltas in undo
 * records and saves, save uniform payloads, structure overrides). Form 2 is
 * the u32 above. Form 1 (the draft 23/4/5 layout: material, category,
 * orientation, with shape beside it) was never approved and is not read.
 * A later field takes reserved bits inside form 2's u32; a form changes only
 * if the value has to grow past 32 bits.
 */
export const RECORD_VALUE_FORM = 2;

/** Throws unless `form` is a record value form this build reads (`what` names the format). */
export function checkValueForm(what: string, form: number): void {
  if (form !== RECORD_VALUE_FORM) throw new RangeError(`${what}: record value form ${form} (this build reads ${RECORD_VALUE_FORM})`);
}

/** Air: every field zero. */
export const AIR: Readonly<VoxelRecord> = Object.freeze({ material: MATERIAL_AIR, role: VOXEL_ROLE.air, shape: SHAPE_EMPTY, wetness: 0 });

/** The record's fields, in the order a field-wise encoding writes them. */
export type VoxelPlane = 'material' | 'role' | 'shape' | 'wetness';

/** Every field, in encoding order. */
export const VOXEL_PLANES: readonly VoxelPlane[] = Object.freeze(['material', 'role', 'shape', 'wetness']);

/** Each field's bit in a field mask (plane masks, the feeds table and the saved-fields mask). */
export const PLANE_BIT: Readonly<Record<VoxelPlane, number>> = Object.freeze({ material: 1, role: 2, shape: 4, wetness: 8 });

/** The mask of every field. */
export const ALL_PLANES = 15;

/** The mask of a field list. */
export function planeMask(planes: readonly VoxelPlane[]): number {
  let m = 0;
  for (const p of planes) m |= PLANE_BIT[p];
  return m;
}

/** The fields (as a {@link PLANE_BIT} mask) in which two values differ. */
export function changedFields(a: number, b: number): number {
  if (a === b) return 0;
  let m = 0;
  if (valueMaterial(a) !== valueMaterial(b)) m |= PLANE_BIT.material;
  if (valueRole(a) !== valueRole(b)) m |= PLANE_BIT.role;
  if (valueShape(a) !== valueShape(b)) m |= PLANE_BIT.shape;
  if (valueWetness(a) !== valueWetness(b)) m |= PLANE_BIT.wetness;
  return m;
}

/**
 * A cell's material change as one number, `from << MATERIAL_BITS | to`: an
 * edit reports the distinct ones it made, so what reads materials beside
 * the shader data (a kit's pieces) can tell whether the change reaches it.
 */
export function materialSwap(from: number, to: number): number {
  return (from << MATERIAL_BITS) | to;
}

/** The material a {@link materialSwap} changed from. */
export function swapFrom(swap: number): number {
  return swap >>> MATERIAL_BITS;
}

/** The material a {@link materialSwap} changed to. */
export function swapTo(swap: number): number {
  return swap & MATERIAL_ID_MAX;
}

/** Bytes per cell of each field in a dense chunk and the measurement encodings. */
export const PLANE_BYTES: Readonly<Record<VoxelPlane, number>> = Object.freeze({ material: 2, role: 1, shape: 1, wetness: 1 });

/** A fresh record (air unless fields are given). */
export function voxel(material = MATERIAL_AIR, role: number = VOXEL_ROLE.air, shape = SHAPE_EMPTY, wetness = 0): VoxelRecord {
  return { material, role, shape, wetness };
}

/** Whether two records are equal in every field. */
export function sameVoxel(a: Readonly<VoxelRecord>, b: Readonly<VoxelRecord>): boolean {
  return a.material === b.material && a.role === b.role && a.shape === b.shape && a.wetness === b.wetness;
}

/** Whether a record is air (material 0; the other fields are then ignored). */
export function isAir(v: Readonly<VoxelRecord>): boolean {
  return v.material === MATERIAL_AIR;
}

/** Throws unless every field fits its width and holds an assigned value, and a gas or a prop holds no wetness. */
export function checkVoxel(v: Readonly<VoxelRecord>): void {
  const ok = (n: number, max: number): boolean => Number.isInteger(n) && n >= 0 && n <= max;
  if (!ok(v.material, MATERIAL_ID_MAX) || !ok(v.role, VOXEL_ROLE_COUNT - 1) || !ok(v.shape, SHAPE_FULL) || !ok(v.wetness, WETNESS_MAX)) {
    throw new RangeError(`voxel field out of range: ${JSON.stringify(v)}`);
  }
  if (v.material !== MATERIAL_AIR && heldWetness(v.role, v.wetness) !== v.wetness) throw new RangeError(`voxel field out of range: a ${ROLE_TRAITS[v.role]!.name} holds no wetness: ${JSON.stringify(v)}`);
}

/**
 * Throws unless a value is one the format holds: a u32, air as the one
 * value 0, an assigned role, reserved bits 0, a gas or a prop with no wetness. `what`
 * names the bytes it was read from.
 */
export function checkRecordValue(v: number, what = 'voxel value'): void {
  if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new RangeError(`${what}: value ${v} is not a u32`);
  if (valueReserved(v) !== 0) throw new RangeError(`${what}: value ${v} sets reserved bits`);
  if (valueMaterial(v) === MATERIAL_AIR) {
    if (v !== 0) throw new RangeError(`${what}: air with a role, shape or wetness`);
    return;
  }
  if (valueRole(v) >= VOXEL_ROLE_COUNT) throw new RangeError(`${what}: unassigned role ${valueRole(v)}`);
  if (heldWetness(valueRole(v), valueWetness(v)) !== valueWetness(v)) throw new RangeError(`${what}: a ${ROLE_TRAITS[valueRole(v)]!.name} with wetness`);
}

/**
 * Derived outputs, as bits of a parts mask: what a change to the voxels can
 * make stale. `shader` is the per-chunk material and wetness grid the
 * surface shader blends from; `liquid` the liquid's faces against open
 * space (derived-liquid.ts); `gas` a gas's faces against air and its runs
 * (derived-gas.ts); the others are built by the assembly evaluation.
 */
export const DERIVED_PART = Object.freeze({ mesh: 1, collision: 2, nav: 4, light: 8, shader: 16, liquid: 32, gas: 64 });

/** Every part a derive builds. */
export const ALL_DERIVED_PARTS = 127;
if (ALL_DERIVED_PARTS !== Object.values(DERIVED_PART).reduce((m, bit) => m | bit, 0)) throw new RangeError('the parts mask is not every derived part');

/**
 * Which derived outputs each field drives (the feeds mask), when nothing
 * else is known of the change. Shape and role decide geometry, so they
 * drive the mesh, collision, navigation and light occupancy, and the
 * media's parts (ground dug beside water or fog bares its side); the role
 * also says how a surface is projected (construction from the build grid,
 * terrain from three axes), so it drives the shader data too; material and
 * wetness only change how a surface is shaded, or which material a
 * medium's part wears. An edit decides each change exactly
 * ({@link changeFeeds}).
 */
export const FIELD_FEEDS: Readonly<Record<VoxelPlane, number>> = Object.freeze({
  material: DERIVED_PART.shader | DERIVED_PART.liquid | DERIVED_PART.gas,
  role: DERIVED_PART.mesh | DERIVED_PART.collision | DERIVED_PART.nav | DERIVED_PART.light | DERIVED_PART.shader | DERIVED_PART.liquid | DERIVED_PART.gas,
  shape: DERIVED_PART.mesh | DERIVED_PART.collision | DERIVED_PART.nav | DERIVED_PART.light | DERIVED_PART.liquid | DERIVED_PART.gas,
  wetness: DERIVED_PART.shader,
});

/** The derived parts a change of `fields` (a {@link PLANE_BIT} mask) can feed, by {@link FIELD_FEEDS}. */
export function fieldsFeed(fields: number): number {
  let parts = 0;
  for (const p of VOXEL_PLANES) if (fields & PLANE_BIT[p]) parts |= FIELD_FEEDS[p];
  return parts;
}

/** The derived part that draws each medium: a medium's cells are open space to every other output. */
const MEDIUM_PART: Readonly<Record<RoleMedium, number>> = Object.freeze({ none: 0, liquid: DERIVED_PART.liquid, gas: DERIVED_PART.gas });

/** Per role: its medium's part (0: not a medium). */
const ROLE_MEDIUM_PART: readonly number[] = Object.freeze(ROLE_TRAITS.map((t) => MEDIUM_PART[t.medium]));

/**
 * What a prop cell (a role whose shape is `cover`: no surface draws it near) feeds when it comes or goes: its
 * collision, its walk block and its light coverage, and through them the coarser levels (which draw it); never the
 * mesh or the near shader data, which read it as the air it stands in.
 */
export const COVER_FEEDS = DERIVED_PART.collision | DERIVED_PART.nav | DERIVED_PART.light;

/** Per role: 1 where its shape is a cover ({@link COVER_FEEDS}). */
const ROLE_COVER: readonly number[] = Object.freeze(ROLE_TRAITS.map((t) => (t.shape === 'cover' ? 1 : 0)));

/** The part a value's medium is drawn by; 0 for air; −1 for anything else (a body, an opening). */
function openPart(v: number): number {
  if (v === 0) return 0;
  const part = ROLE_MEDIUM_PART[(v >>> ROLE_SHIFT) & ROLE_MASK]!;
  return part === 0 ? -1 : part;
}

/**
 * The derived parts one cell's change from `before` to `after` feeds: a
 * change only between air and a medium (a liquid, a gas), or of a medium's
 * shape, material or wetness, feeds that medium's part alone (every other
 * output reads its cells as air), one medium replaced by another both
 * theirs; a change only between air or a medium and a prop cell, or of a
 * prop cell's role or shape, feeds {@link COVER_FEEDS} (and the medium's
 * part), a prop cell's material alone the shader data (the coarser levels
 * wear it); any other change feeds what its fields feed ({@link FIELD_FEEDS}),
 * but a material or wetness change of a cell that is no medium neither
 * medium's part (it wears its own material), and the gas part only where a
 * side is gas (the gas part reads a unit's own gas cells and nothing round
 * them, so ground dug or built with no gas in the cell leaves it as it is).
 * 0 when equal.
 */
export function changeFeeds(before: number, after: number): number {
  if (before === after) return 0;
  const from = openPart(before);
  const to = openPart(after);
  if (from >= 0 && to >= 0) return from | to;
  const fields = changedFields(before, after);
  const coverFrom = before !== 0 && ROLE_COVER[(before >>> ROLE_SHIFT) & ROLE_MASK] === 1;
  const coverTo = after !== 0 && ROLE_COVER[(after >>> ROLE_SHIFT) & ROLE_MASK] === 1;
  if ((coverFrom || from >= 0) && (coverTo || to >= 0)) {
    if (coverFrom && coverTo && (fields & (PLANE_BIT.role | PLANE_BIT.shape)) === 0) return DERIVED_PART.shader;
    return COVER_FEEDS | Math.max(from, 0) | Math.max(to, 0);
  }
  if ((fields & (PLANE_BIT.role | PLANE_BIT.shape)) !== 0) return from === DERIVED_PART.gas || to === DERIVED_PART.gas ? fieldsFeed(fields) : fieldsFeed(fields) & ~DERIVED_PART.gas;
  return DERIVED_PART.shader;
}

/**
 * The fields a runtime change keeps in a save unless the game chooses
 * otherwise: everything but wetness, which weather sets again on its own.
 */
export const DEFAULT_SAVED_FIELDS = PLANE_BIT.material | PLANE_BIT.role | PLANE_BIT.shape;

/**
 * The value a save keeps for a cell: `now`'s fields where `saved` has
 * their bit, `base`'s elsewhere. Air is whole: a dug cell stays air only
 * when material is saved, and a saved field on a cell whose base is air
 * keeps `now`'s whole value (there is no base voxel to merge onto).
 */
export function savedValue(base: number, now: number, saved: number): number {
  if (base === now || (saved & ALL_PLANES) === ALL_PLANES) return now;
  if (base === 0 || now === 0) return saved & PLANE_BIT.material ? now : base;
  const role = saved & PLANE_BIT.role ? valueRole(now) : valueRole(base);
  return recordValue(
    saved & PLANE_BIT.material ? valueMaterial(now) : valueMaterial(base),
    role,
    saved & PLANE_BIT.shape ? valueShape(now) : valueShape(base),
    heldWetness(role, saved & PLANE_BIT.wetness ? valueWetness(now) : valueWetness(base)),
  );
}
