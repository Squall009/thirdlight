/**
 * The rows of the role traits table (role-traits.ts), one a value of the
 * record's 4 role bits, and the kinds of trait a row is made of. Kept apart
 * from what is made of them (the predicates, the per-role lookups, the
 * coarser levels' orders), so every consumer reads one array and a test can
 * hand all of them another table at once.
 *
 * No imports: the record module reads the table, and checks at load that
 * its rows are the record's role ids.
 */

/**
 * What a role's 4 shape bits mean: nothing (air, an opening), the fill of a
 * surface (terrain: a smooth surface where the fill crosses half), the fill
 * level of a liquid, the integrity of a block (construction: a whole block
 * at any integrity, lower a damage stage), the density of a gas, or the
 * share of the cell an object covers (`cover`: 15 the whole cell, 1–14 a part
 * of it; a cell no surface draws near, read by light, walkers and collision).
 */
export type RoleShape = 'none' | 'fill' | 'level' | 'integrity' | 'density' | 'cover';

/** The medium a role's cells are: open space that holds a liquid or a gas, or none (a body, or plain open space). */
export type RoleMedium = 'none' | 'liquid' | 'gas';

/**
 * Whether a role's cells do something: never, wherever the role is (true),
 * or only where the cell's shape is whole (`whole`: a covered cell, not a
 * partly covered one).
 */
export type RoleByShape = boolean | 'whole';

/**
 * How a role holds a cell of a coarser level against the other roles of the
 * 8 cells under it:
 * - `cells`: a body drawn as whole cells: by how many of the 8 it holds (half, or a sheet), among bodies by rank;
 * - `fill`: a body drawn from its fill: with any fill, after every `cells` role that holds;
 * - `far`: a body drawn only at the coarser levels: where no `cells` or `fill` body holds, when at least half of the 8
 *   are its cells covered by half or more, whole, in the material most of them carry;
 * - `share`: a medium: only where no body holds, when the mean of its shape over the 8 rounds to a level;
 * - `gap`: an opening: only where no body holds, with any cell of it (open space that keeps its width);
 * - `never`: it adds nothing (air).
 * Where no body holds, the first `share` or `gap` role by rank that does takes the cell.
 */
export type RoleMipHold = 'never' | 'cells' | 'fill' | 'far' | 'share' | 'gap';

/** One role's row. */
export interface RoleTraits {
  /** The role's name (its key in the record's role ids); null for a value no role is assigned to. */
  readonly name: string | null;
  /**
   * Drawn as a body near (level 0): the near mesher, the rule sets, the kit
   * cases and the surface fields build its surface or stand on it, and a cell
   * of any other role is open space to them (something else may draw there:
   * a liquid's faces, a door's prop, an object's own model).
   */
  readonly nearBody: boolean;
  /** Drawn as a body at the coarser levels: the mips hold it, the mesh rings, far faces and far bricks build it. */
  readonly farBody: boolean;
  /** Stops light (subject to its coverage: a partly filled, damaged or partly covered cell stops by its share). */
  readonly stopsLight: boolean;
  /** Blocks walkers: nothing stands in it or passes through it; a walker stands on it. */
  readonly blocksWalkers: RoleByShape;
  /** Collides with bodies. */
  readonly collides: RoleByShape;
  /** Closes the open regions (rooms, the sky columns, the sun heights read from them): it is not open space there. */
  readonly regions: boolean;
  /** The medium its cells hold. */
  readonly medium: RoleMedium;
  /** What its shape bits mean. */
  readonly shape: RoleShape;
  /** A gap a portal prop (a door, a window) stands in: open space the open regions keep apart from the rooms it joins. */
  readonly portal: boolean;
  /** The placeholder rule set reads beams, rails and posts from its cells (the construction roles but the roof). */
  readonly frame: boolean;
  /** How it holds a cell of a coarser level. */
  readonly mip: RoleMipHold;
  /** Its place in the order a coarser cell is given away: bodies (`cells`, `fill`, then `far`) first, then media and openings (`share`, `gap`); lower wins; −1 for `never`. */
  readonly mipRank: number;
}

/** A body drawn as whole blocks near and far: its shape is its integrity. */
const construction = (name: string, mipRank: number, frame = true): RoleTraits => ({ name, nearBody: true, farBody: true, stopsLight: true, blocksWalkers: true, collides: true, regions: true, medium: 'none', shape: 'integrity', portal: false, frame, mip: 'cells', mipRank });

/** Plain open space: drawn nowhere, stopping nothing, kept in no coarser level. */
const OPEN = { nearBody: false, farBody: false, stopsLight: false, blocksWalkers: false, collides: false, regions: false, portal: false, frame: false } as const;

/**
 * A value no role is assigned to. A decoder refuses it, so no stored cell
 * holds one; a consumer handed one reads plain open space (nothing drawn,
 * nothing stopped, nothing kept in a coarser level).
 */
export const UNASSIGNED_ROLE: RoleTraits = Object.freeze<RoleTraits>({ name: null, ...OPEN, medium: 'none', shape: 'none', mip: 'never', mipRank: -1 });

/**
 * The table: index = role value. Among bodies a coarser cell takes the
 * first by rank: whole-cell bodies before ground, so a wall standing in a
 * node of ground keeps its block and the ground's surface closes round it;
 * walls and their footings before floors, so a wall meeting a slab keeps
 * its height; terrain, then a prop (only where no other body holds); a barrier is never kept. Where no body holds: a liquid, then an opening,
 * then a gas, so a gas takes a coarser cell only where the world without it
 * has air there (a doorway full of mist is still the doorway the levels
 * above measure and close).
 */
export const ROLE_TRAITS: readonly RoleTraits[] = Object.freeze([
  /* 0 */ Object.freeze<RoleTraits>({ name: 'air', ...OPEN, medium: 'none', shape: 'none', mip: 'never', mipRank: -1 }),
  /* 1 */ Object.freeze<RoleTraits>({ name: 'terrain', nearBody: true, farBody: true, stopsLight: true, blocksWalkers: true, collides: true, regions: true, medium: 'none', shape: 'fill', portal: false, frame: false, mip: 'fill', mipRank: 6 }),
  /* 2 */ Object.freeze<RoleTraits>({ name: 'liquid', ...OPEN, medium: 'liquid', shape: 'level', mip: 'share', mipRank: 7 }),
  /* 3 */ Object.freeze(construction('wall', 0)),
  /* 4 */ Object.freeze(construction('floor', 3)),
  /* 5 */ Object.freeze(construction('roof', 5, false)),
  /* 6 */ Object.freeze(construction('foundation', 1)),
  /* 7 */ Object.freeze(construction('stair', 4)),
  /* 8 */ Object.freeze(construction('pillar', 2)),
  /* 9 */ Object.freeze<RoleTraits>({ name: 'opening', ...OPEN, portal: true, medium: 'none', shape: 'none', mip: 'gap', mipRank: 8 }),
  /* 10 */ Object.freeze<RoleTraits>({ name: 'gas', ...OPEN, medium: 'gas', shape: 'density', mip: 'share', mipRank: 9 }),
  // A stamped object's cells (a rock, a tree): drawn by the object's own model near and as a body far; whole cells
  // collide, block walkers and stop light, partly covered ones let light through by the share they leave; open to the
  // regions; held in a coarser cell after every other body, so a crown stays where a trunk is too thin to hold.
  /* 11 */ Object.freeze<RoleTraits>({ name: 'prop', nearBody: false, farBody: true, stopsLight: true, blocksWalkers: 'whole', collides: 'whole', regions: false, medium: 'none', shape: 'cover', portal: false, frame: false, mip: 'far', mipRank: 10 }),
  // A barrier (the bounds a designer marks): drawn nowhere, near or far, and kept in no coarser level; a cell of it
  // blocks walkers and collides at any coverage, and is open to light, the regions and everything that reads what is
  // drawn. A cell holds one value, so a liquid or a gas does not enter it (as with a prop's cells).
  /* 12 */ Object.freeze<RoleTraits>({ name: 'barrier', ...OPEN, blocksWalkers: true, collides: true, medium: 'none', shape: 'cover', mip: 'never', mipRank: -1 }),
  /* 13 */ UNASSIGNED_ROLE,
  /* 14 */ UNASSIGNED_ROLE,
  /* 15 */ UNASSIGNED_ROLE,
]);
