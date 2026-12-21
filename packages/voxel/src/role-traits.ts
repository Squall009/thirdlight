/**
 * The role traits table: what each value of the record's role field does,
 * one row a role, all 16 values of the 4 role bits. Every consumer of a
 * role (the mesher and the rule sets, collision, light coverage,
 * navigation, the coarser levels, the far field, structure stamps, edits)
 * asks this table through the predicates below and none compares role ids,
 * so a role added later is one more row here. A file that holds a role's
 * own behaviour (the liquid part, openings as portals, a roof's planes, the
 * generators that write named roles) may name that role; the build refuses
 * a role comparison anywhere else (`tools/check-role-traits.mjs`).
 *
 * The rows themselves are role-rows.ts's; this module makes the predicates
 * and lookups from them.
 */

import { ROLE_TRAITS, type RoleShape, type RoleTraits } from './role-rows';

export { ROLE_TRAITS, UNASSIGNED_ROLE, type RoleByShape, type RoleMedium, type RoleMipHold, type RoleShape, type RoleTraits } from './role-rows';

/** Values of the role field (the record's 4 role bits). */
export const ROLE_SLOTS = 16;
const SLOT_MASK = ROLE_SLOTS - 1;

/** The group a row's coarser-level kind puts it in. */
function mipGroup(t: RoleTraits): 'body' | 'far' | 'medium' | 'gap' | null {
  return t.mip === 'cells' || t.mip === 'fill' ? 'body' : t.mip === 'far' ? 'far' : t.mip === 'share' ? 'medium' : t.mip === 'gap' ? 'gap' : null;
}

/**
 * Throws unless a table is one the consumers can read, by what the derive
 * carries. 16 rows. A body drawn near derives to one class whose form the
 * mesh, collision, navigation, light coverage and the open regions all read,
 * so it stops light, blocks walkers, collides and closes the regions, and the
 * coarser levels count it (drawn far too). A cell not drawn near is open to
 * the regions (they read what is drawn); light, walkers and collision read it
 * only by its coverage (shape `cover`: one form a cell, whole or not, for
 * walkers and collision both); a body drawn only far is such a cell, held in
 * a coarser cell by the `far` kind after every other body. A medium is open
 * space; every role that can hold a coarser cell has a rank of its own.
 */
export function checkRoleTraits(table: readonly RoleTraits[]): void {
  if (table.length !== ROLE_SLOTS) throw new RangeError(`role traits: ${table.length} rows (the role field has ${ROLE_SLOTS} values)`);
  const ranks = new Set<string>();
  let lastBodyRank = -1;
  let firstFarRank = Infinity;
  table.forEach((t, role) => {
    const what = `role traits row ${role} (${t.name ?? 'unassigned'})`;
    if (t.nearBody && (t.stopsLight !== true || t.blocksWalkers !== true || t.collides !== true || !t.regions || !t.farBody)) throw new RangeError(`${what}: a body drawn near stops light, blocks walkers, collides, closes the regions and is drawn far: the derive reads them all from its one class`);
    if (!t.nearBody && t.regions) throw new RangeError(`${what}: the open regions read what is drawn near, so only a body drawn near closes them`);
    if (!t.nearBody && t.blocksWalkers !== t.collides) throw new RangeError(`${what}: a cell not drawn near has one shape that walkers and collision both read`);
    const cover = !t.nearBody && (t.stopsLight || t.collides !== false || t.farBody);
    if (cover !== (t.shape === 'cover')) throw new RangeError(`${what}: a cell not drawn near that light, walkers, collision or the coarser levels read is read by its coverage (shape cover), and only such a cell`);
    if (t.medium !== 'none' && (t.nearBody || t.farBody)) throw new RangeError(`${what}: a medium is open space, not a body`);
    if ((t.shape === 'level') !== (t.medium === 'liquid') || (t.shape === 'density') !== (t.medium === 'gas')) throw new RangeError(`${what}: a liquid's shape is its level, a gas's its density`);
    if ((t.shape === 'fill' || t.shape === 'integrity') !== t.nearBody) throw new RangeError(`${what}: a body's shape is a fill or an integrity, and only a body's`);
    const group = mipGroup(t);
    if ((group === 'body') !== t.nearBody || (group === 'medium') !== (t.medium !== 'none')) throw new RangeError(`${what}: bodies hold a coarser cell by cells or fill, media by share`);
    if ((group === 'far') !== (t.farBody && !t.nearBody)) throw new RangeError(`${what}: a body drawn only far holds a coarser cell by the far kind, and only it`);
    if ((t.mip === 'cells') !== (t.shape === 'integrity')) throw new RangeError(`${what}: whole blocks hold a coarser cell by cells, and only they`);
    if ((t.mip === 'gap') !== t.portal) throw new RangeError(`${what}: an opening holds a coarser cell as a gap, and only an opening`);
    if (group === null ? t.mipRank !== -1 : !Number.isInteger(t.mipRank) || t.mipRank < 0 || ranks.has(String(t.mipRank))) throw new RangeError(`${what}: mip rank ${t.mipRank}`);
    if (group !== null) ranks.add(String(t.mipRank));
    if (group === 'body') lastBodyRank = Math.max(lastBodyRank, t.mipRank);
    if (group === 'far') firstFarRank = Math.min(firstFarRank, t.mipRank);
    if (t.frame && t.shape !== 'integrity') throw new RangeError(`${what}: only whole blocks carry beams and rails`);
  });
  if (firstFarRank < lastBodyRank) throw new RangeError(`role traits: a body drawn only far (rank ${firstFarRank}) holds a coarser cell after every other body (the last at rank ${lastBodyRank})`);
}
checkRoleTraits(ROLE_TRAITS);

/** A role's row (the role's low 4 bits). */
export function roleTraits(role: number): RoleTraits {
  return ROLE_TRAITS[role & SLOT_MASK]!;
}

/** Per role, 1 where `pick` holds: the table as a lookup a hot loop indexes by the role bits. */
export function roleLookup(pick: (t: RoleTraits) => boolean, table: readonly RoleTraits[] = ROLE_TRAITS): Uint8Array {
  const out = new Uint8Array(ROLE_SLOTS);
  for (let r = 0; r < ROLE_SLOTS; r++) out[r] = pick(table[r]!) ? 1 : 0;
  return out;
}

/** Bitmask over the role field: bit `r` is set where `pick(table[r])` holds. */
export function roleBitmask(pick: (t: RoleTraits) => boolean, table: readonly RoleTraits[] = ROLE_TRAITS): number {
  let mask = 0;
  for (let r = 0; r < ROLE_SLOTS; r++) if (pick(table[r]!)) mask |= 1 << r;
  return mask;
}

/** The roles (ascending) whose rows `pick` holds for. */
export function rolesWhere(pick: (t: RoleTraits) => boolean, table: readonly RoleTraits[] = ROLE_TRAITS): number[] {
  const out: number[] = [];
  for (let r = 0; r < ROLE_SLOTS; r++) if (pick(table[r]!)) out.push(r);
  return out;
}

/** Per role: 1 for a role drawn as a body near ({@link RoleTraits.nearBody}): what the level-0 derive draws. */
export const BODY_ROLE = roleLookup((t) => t.nearBody);
/**
 * Per role: 1 for open space as the rule sets, the near mesher, the kit
 * cases and the surface fields read it at level 0 (not drawn there as a
 * body: air, a medium, an opening, a cell only light, walkers and collision
 * read): nothing is drawn on it or against it.
 */
export const OPEN_ROLE = roleLookup((t) => !t.nearBody);
/** Per role: 1 for a role drawn as a body at the coarser levels ({@link RoleTraits.farBody}). */
export const FAR_BODY_ROLE = roleLookup((t) => t.farBody);
/** Per role: 1 for open space as the rule sets and the far faces read a coarser level's cells (not drawn there as a body). */
export const FAR_OPEN_ROLE = roleLookup((t) => !t.farBody);
const STOPS_LIGHT = roleLookup((t) => t.stopsLight);
const BLOCKS_WALKERS = roleLookup((t) => t.blocksWalkers !== false);
const COLLIDES = roleLookup((t) => t.collides !== false);
/** Per role: 2 where its cells collide and block walkers only where whole, 1 where at any shape, 0 never. */
const BLOCKS_BY_SHAPE = Uint8Array.from(ROLE_TRAITS, (t) => (t.collides === 'whole' ? 2 : t.collides ? 1 : 0));
const REGIONS = roleLookup((t) => t.regions);
const COVER = roleLookup((t) => t.shape === 'cover');
const MEDIUM = roleLookup((t) => t.medium !== 'none');
const LIQUID = roleLookup((t) => t.medium === 'liquid');
const GAS = roleLookup((t) => t.medium === 'gas');
/** Per role: 1 for an opening a portal prop fills (a door, a window): a hot loop's lookup, as {@link OPEN_ROLE}. */
export const PORTAL_ROLE = roleLookup((t) => t.portal);
/** Per role: 1 for a role whose shape is the fill of a smooth surface (terrain): a hot loop's lookup, as {@link OPEN_ROLE}. */
export const FILL_ROLE = roleLookup((t) => t.shape === 'fill');
const INTEGRITY = roleLookup((t) => t.shape === 'integrity');
const FRAME = roleLookup((t) => t.frame);
const AIR = roleLookup((t) => t.name === 'air');
const UNDRAWN = roleLookup((t) => !t.nearBody && !t.farBody);
/** A gas's shape is its density, a cover cell's its coverage: neither is a surface that rain wets. */
const DRY = roleLookup((t) => t.medium === 'gas' || t.shape === 'cover');

/**
 * Whether the cells of a chunk-tree level leave a body drawn only far (a prop
 * cell) open, as level 0 does: every level below `propCellsLevel` (the
 * world's resolved draw distances: the levels where the object's model is
 * drawn instead of its cells), and level 0 always (its model draws there).
 */
export function propCellsOpenAt(level: number, propCellsLevel = 1): boolean {
  return level === 0 || level < propCellsLevel;
}

/**
 * The per-role open lookup of a chunk-tree level: a level that leaves prop
 * cells open ({@link propCellsOpenAt}: level 0, and the levels below
 * `propCellsLevel`) reads the near rows ({@link OPEN_ROLE}), every other
 * level the far rows ({@link FAR_OPEN_ROLE}). The two differ only in the
 * bodies drawn only far, so ground and walls read alike at every level.
 */
export function openRolesAt(level: number, propCellsLevel = 1): Uint8Array {
  return propCellsOpenAt(level, propCellsLevel) ? OPEN_ROLE : FAR_OPEN_ROLE;
}

/** Whether a role is air: no voxel. */
export function isAirRole(role: number): boolean {
  return AIR[role & SLOT_MASK] === 1;
}

/** Whether a role is drawn as a body near ({@link RoleTraits.nearBody}). */
export function isBodyRole(role: number): boolean {
  return BODY_ROLE[role & SLOT_MASK] === 1;
}

/** Whether a role is drawn as a body at the coarser levels ({@link RoleTraits.farBody}). */
export function isFarBodyRole(role: number): boolean {
  return FAR_BODY_ROLE[role & SLOT_MASK] === 1;
}

/**
 * Whether a role's cells are drawn nowhere, near or far (a barrier, air): what
 * they collide with is not seen, so the collision derive keeps their boxes in
 * a run of their own that a camera may look through.
 */
export function isUndrawnRole(role: number): boolean {
  return UNDRAWN[role & SLOT_MASK] === 1;
}

/** Whether a role's cells stop light ({@link RoleTraits.stopsLight}). */
export function roleStopsLight(role: number): boolean {
  return STOPS_LIGHT[role & SLOT_MASK] === 1;
}

/** Whether a role's cells block walkers, who stand on them, at some shape ({@link RoleTraits.blocksWalkers}). */
export function roleBlocksWalkers(role: number): boolean {
  return BLOCKS_WALKERS[role & SLOT_MASK] === 1;
}

/** Whether a role's cells collide at some shape ({@link RoleTraits.collides}). */
export function roleCollides(role: number): boolean {
  return COLLIDES[role & SLOT_MASK] === 1;
}

/**
 * Whether a cell of `role` collides and blocks walkers (the two read one
 * shape) where its shape is `whole` or not: a row that says `whole` only
 * where it is.
 */
export function roleBlocksAt(role: number, whole: boolean): boolean {
  const b = BLOCKS_BY_SHAPE[role & SLOT_MASK]!;
  return b === 1 || (b === 2 && whole);
}

/** Whether a role's cells close the open regions ({@link RoleTraits.regions}). */
export function roleClosesRegions(role: number): boolean {
  return REGIONS[role & SLOT_MASK] === 1;
}

/**
 * Whether a role's shape is the share of the cell an object covers: a cell
 * no surface draws near that light, walkers and collision read by its
 * coverage ({@link RoleShape} `cover`).
 */
export function isCoverRole(role: number): boolean {
  return COVER[role & SLOT_MASK] === 1;
}

/** Whether a role's cells hold a medium (a liquid, a gas): open space every output but the medium's own part reads as the air it stands in. */
export function isMediumRole(role: number): boolean {
  return MEDIUM[role & SLOT_MASK] === 1;
}

/** Whether a role's cells hold a liquid. */
export function isLiquidRole(role: number): boolean {
  return LIQUID[role & SLOT_MASK] === 1;
}

/** Whether a role's cells hold a gas: its shape is a density, and it carries no wetness. */
export function isGasRole(role: number): boolean {
  return GAS[role & SLOT_MASK] === 1;
}

/** Whether a role's cells hold no wetness (a gas, a cover cell): their value's wetness bits are 0, refused otherwise. */
export function isDryRole(role: number): boolean {
  return DRY[role & SLOT_MASK] === 1;
}

/** Whether a role is a gap a portal prop stands in ({@link RoleTraits.portal}). */
export function isPortalRole(role: number): boolean {
  return PORTAL_ROLE[role & SLOT_MASK] === 1;
}

/** Whether a role's shape is the fill of a smooth surface (terrain). */
export function isFillRole(role: number): boolean {
  return FILL_ROLE[role & SLOT_MASK] === 1;
}

/** Whether a role's shape is a block's integrity: a construction role, a whole block at any integrity. */
export function isIntegrityRole(role: number): boolean {
  return INTEGRITY[role & SLOT_MASK] === 1;
}

/** Whether the placeholder rule set reads beams, rails and posts from a role's cells ({@link RoleTraits.frame}). */
export function isFrameRole(role: number): boolean {
  return FRAME[role & SLOT_MASK] === 1;
}

/** What a role's shape bits mean. */
export function roleShape(role: number): RoleShape {
  return ROLE_TRAITS[role & SLOT_MASK]!.shape;
}

const byRank = (table: readonly RoleTraits[]) => (a: number, b: number): number => table[a]!.mipRank - table[b]!.mipRank;

/** The body roles a coarser level counts by their cells or fill, first wins ({@link RoleTraits.mipRank}). */
export function mipBodyRoles(table: readonly RoleTraits[] = ROLE_TRAITS): number[] {
  return rolesWhere((t) => t.mip === 'cells' || t.mip === 'fill', table).sort(byRank(table));
}

/** The bodies drawn only far a coarser level keeps where no other body holds ({@link RoleMipHold} `far`), first wins. */
export function mipFarRoles(table: readonly RoleTraits[] = ROLE_TRAITS): number[] {
  return rolesWhere((t) => t.mip === 'far', table).sort(byRank(table));
}

/** The medium roles a coarser level keeps where no body holds, first wins. */
export function mipMediumRoles(table: readonly RoleTraits[] = ROLE_TRAITS): number[] {
  return rolesWhere((t) => t.mip === 'share', table).sort(byRank(table));
}

/** The roles a coarser cell no body holds may be, first wins: media by their share, openings by any cell of theirs. */
export function mipOpenRoles(table: readonly RoleTraits[] = ROLE_TRAITS): number[] {
  return rolesWhere((t) => t.mip === 'share' || t.mip === 'gap', table).sort(byRank(table));
}

/** The roles of gaps portal props stand in (ascending). */
export const PORTAL_ROLES: readonly number[] = Object.freeze(rolesWhere((t) => t.portal));

/** The construction roles (ascending): what a builder places as whole blocks ({@link isIntegrityRole}). */
export const INTEGRITY_ROLES: readonly number[] = Object.freeze(rolesWhere((t) => t.shape === 'integrity'));

/** The yes-or-no columns a shader may ask, each as the bit of a role in a 16-bit word. */
export const ROLE_TRAIT_COLUMNS = Object.freeze({
  nearBody: (t: RoleTraits) => t.nearBody,
  farBody: (t: RoleTraits) => t.farBody,
  stopsLight: (t: RoleTraits) => t.stopsLight,
  blocksWalkers: (t: RoleTraits) => t.blocksWalkers !== false,
  collides: (t: RoleTraits) => t.collides !== false,
  regions: (t: RoleTraits) => t.regions,
  cover: (t: RoleTraits) => t.shape === 'cover',
  medium: (t: RoleTraits) => t.medium !== 'none',
  liquid: (t: RoleTraits) => t.medium === 'liquid',
  gas: (t: RoleTraits) => t.medium === 'gas',
  portal: (t: RoleTraits) => t.portal,
  fill: (t: RoleTraits) => t.shape === 'fill',
  integrity: (t: RoleTraits) => t.shape === 'integrity',
});

/** A yes-or-no column of the table. */
export type RoleTraitColumn = keyof typeof ROLE_TRAIT_COLUMNS;

/** A column as one word: bit `role` set where the role's row holds it (the 16-entry lookup a shader reads). */
export function roleTraitBits(column: RoleTraitColumn, table: readonly RoleTraits[] = ROLE_TRAITS): number {
  let bits = 0;
  for (let r = 0; r < ROLE_SLOTS; r++) if (ROLE_TRAIT_COLUMNS[column](table[r]!)) bits |= 1 << r;
  return bits;
}

/** Whether `role` holds a column, read from its word as a shader reads it. */
export function roleTraitBit(bits: number, role: number): boolean {
  return ((bits >>> (role & SLOT_MASK)) & 1) === 1;
}

/**
 * The table for WGSL, made from the rows: one `const ROLE_<COLUMN>: u32`
 * a column (bit = role) and `role_has(bits, role)`, so a shader that reads
 * a cell's role asks the same rows the CPU does and holds no role id.
 */
export function roleTraitsWgsl(table: readonly RoleTraits[] = ROLE_TRAITS): string {
  const lines = (Object.keys(ROLE_TRAIT_COLUMNS) as RoleTraitColumn[]).map((c) => `const ROLE_${c.replace(/[A-Z]/g, (m) => `_${m}`).toUpperCase()}: u32 = ${roleTraitBits(c, table)}u;`);
  return `${lines.join('\n')}\nfn role_has(bits: u32, role: u32) -> bool { return ((bits >> (role & ${SLOT_MASK}u)) & 1u) == 1u; }\n`;
}
