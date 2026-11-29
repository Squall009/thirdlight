/**
 * The role traits table widened, proven with a table the real one does not
 * hold yet: a prop-like row on the first unassigned value (not drawn near,
 * drawn far, light by its coverage, collision and walkers where whole, no
 * regions, held in coarser cells by the `far` kind). The rows module is
 * mocked, so every consumer is made from this table at load, as it would be
 * from a real row. Its name stays null: the record knows no such role, so no
 * store holds one and the derive is read from neighbourhoods built by hand.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RoleTraits } from '../../packages/voxel/src/role-rows';

/** The test-only row (value 11), made before the mock that reads it. */
const PROP_ROW: RoleTraits = vi.hoisted(() => Object.freeze<RoleTraits>({ name: null, nearBody: false, farBody: true, stopsLight: true, blocksWalkers: 'whole', collides: 'whole', regions: false, medium: 'none', shape: 'cover', portal: false, frame: false, mip: 'far', mipRank: 10 }));

vi.mock('../../packages/voxel/src/role-rows', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../packages/voxel/src/role-rows')>();
  return { ...real, ROLE_TRAITS: Object.freeze(real.ROLE_TRAITS.map((t, r) => (r === 11 ? PROP_ROW : t))) };
});

import {
  ASSEMBLY_CLASS,
  CLASS_MASK,
  COVER_FEEDS,
  DENSITY_FULL,
  DERIVED_PART,
  EDGE_RULES,
  FAR_BODY_ROLE,
  FAR_OPEN_ROLE,
  MIP_FAR_HOLD_SHAPE,
  MIP_FAR_ROLES,
  MIP_ROLE_PRIORITY,
  OPEN_ROLE,
  PLACEHOLDER_RULES,
  ROLE_SLOTS,
  ROLE_TRAITS,
  SHAPE_FULL,
  STAMP_CLASS,
  TERRAIN_RULES,
  VOXEL_ROLE,
  caseSymbol,
  CASE_SYMBOL,
  cellOutputs,
  changeFeeds,
  chunkGrid,
  createDenseChunk,
  createNeighbourhood,
  deriveChunk,
  derivedWalkView,
  downsampleMip,
  encodeDerived,
  isCoverRole,
  isFarBodyRole,
  jobRadius,
  localIndex,
  recordValue,
  roleBlocksAt,
  roleClosesRegions,
  roleStopsLight,
  shaderEntry,
  shapeDensity,
  stampClassOfValue,
  valueDensity,
  type AssemblyRuleSet,
  type DenseChunk,
  type DerivedData,
} from '@thirdlight/voxel';

const P = 11;
const R = VOXEL_ROLE;
const RULES: readonly AssemblyRuleSet[] = [PLACEHOLDER_RULES, TERRAIN_RULES, EDGE_RULES];
const E = 16;
type Cell = readonly [x: number, y: number, z: number, value: number];

/** A unit of `E`³ cells of the given cells (chunk-local; the apron air), derived at `level` under `rules`. */
function derive(cells: readonly Cell[], rules: AssemblyRuleSet, level = 0): DerivedData {
  const pad = jobRadius(rules);
  const n = createNeighbourhood(E, pad);
  for (const [x, y, z, v] of cells) {
    const i = ((x + pad) * n.side + (z + pad)) * n.side + (y + pad);
    n.values[i] = v;
    n.shapes[i] = valueDensity(v);
  }
  return deriveChunk(n, rules, undefined, undefined, level);
}

const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;

/** Ground four cells deep, and a short wall standing on it. */
const BASE: Cell[] = [];
for (let x = 0; x < E; x++) for (let z = 0; z < E; z++) for (let y = 0; y < 4; y++) BASE.push([x, y, z, recordValue(1, R.terrain, SHAPE_FULL, 0)]);
for (let y = 4; y < 7; y++) BASE.push([12, y, 8, recordValue(2, R.wall, SHAPE_FULL, 0)]);

/** The props: a trunk five cells tall, a crown of partly covered cells over it, a rock, and a whole cell against the wall. */
const WHOLE = new Set<string>();
const PART = new Set<string>();
const PROPS: Cell[] = [];
for (let y = 4; y < 9; y++) {
  PROPS.push([8, y, 8, recordValue(5, P, SHAPE_FULL, 0)]);
  WHOLE.add(key(8, y, 8));
}
for (let x = 7; x < 10; x++) for (let z = 7; z < 10; z++) for (let y = 9; y < 11; y++) {
  PROPS.push([x, y, z, recordValue(6, P, 5, 0)]);
  PART.add(key(x, y, z));
}
for (let x = 3; x < 5; x++) for (let z = 3; z < 5; z++) {
  PROPS.push([x, 4, z, recordValue(7, P, SHAPE_FULL, 0)]);
  WHOLE.add(key(x, 4, z));
}
PROPS.push([13, 5, 8, recordValue(5, P, SHAPE_FULL, 0)]);
WHOLE.add(key(13, 5, 8));

describe('a test-only table with a prop-like row on value 11', () => {
  it('loads: every consumer is made from it, and its answers are the row\'s', () => {
    expect(ROLE_TRAITS[P]).toBe(PROP_ROW);
    expect([OPEN_ROLE[P], FAR_OPEN_ROLE[P], FAR_BODY_ROLE[P]]).toEqual([1, 0, 1]);
    expect([roleStopsLight(P), roleBlocksAt(P, true), roleBlocksAt(P, false), roleClosesRegions(P), isCoverRole(P), isFarBodyRole(P)]).toEqual([true, true, false, false, true, true]);
    expect([...MIP_FAR_ROLES]).toEqual([P]);
    expect(MIP_ROLE_PRIORITY.includes(P)).toBe(false);
    expect(stampClassOfValue(recordValue(5, P, SHAPE_FULL, 0))).toBe(STAMP_CLASS.open);
    expect(shaderEntry(5, 0, P, 0)).toBe(0);
    expect(shaderEntry(5, 0, P, 1)).toBe(5);
    expect(caseSymbol(recordValue(5, P, SHAPE_FULL, 0), DENSITY_FULL)).toBe(CASE_SYMBOL.open);
  });

  it('derives against the hand-built expectation at level 0 under every rule set: no mesh face, a collision box and a walk block where whole, light by coverage, nothing in the regions', () => {
    for (const rules of RULES) {
      const without = derive(BASE, rules);
      const withProps = derive([...BASE, ...PROPS], rules);
      const at = rules.id;
      // What is drawn and what is open (the mesh, the pieces, the occupancy, the regions, the shader data) is the
      // world's without the props, byte for byte.
      const drawn = (d: DerivedData): unknown[] => [d.ground, d.base, d.instances, d.occupancy, d.regions, d.shader];
      expect(drawn(withProps), `${at}: drawn and open parts`).toEqual(drawn(without));
      expect(without.light.undrawn, `${at}: no prop, no undrawn cells`).toBeUndefined();
      let undrawn = 0;
      for (let x = 0; x < E; x++) for (let y = 0; y < E; y++) for (let z = 0; z < E; z++) {
        const k = key(x, y, z);
        const a = cellOutputs(without, x, y, z);
        const b = cellOutputs(withProps, x, y, z);
        const whole = WHOLE.has(k);
        const part = PART.has(k);
        const where = `${at}: cell ${k}`;
        expect(b.baseFaces, `${where} faces`).toBe(a.baseFaces);
        expect(b.renderSolid, `${where} render solid`).toBe(a.renderSolid);
        expect(b.collision, `${where} collision`).toBe(whole ? 'full' : a.collision);
        expect(b.navBlocks, `${where} walk block`).toBe(whole || a.navBlocks);
        expect(b.light, `${where} light`).toBe(whole ? DENSITY_FULL : part ? shapeDensity(5) : a.light);
        const i = (x * E + z) * E + y;
        const bit = withProps.light.undrawn !== undefined && ((withProps.light.undrawn[i >>> 5]! >>> (i & 31)) & 1) === 1;
        expect(bit, `${where} undrawn`).toBe(whole || part);
        if (bit) undrawn++;
      }
      expect(undrawn).toBe(WHOLE.size + PART.size);
      // A walker stands on a whole prop cell (the rock, the trunk under the crown's open cells), not in one.
      for (const [x, y, z] of [[3, 5, 3], [4, 5, 4], [8, 9, 8], [13, 6, 8]] as const) expect(cellOutputs(withProps, x, y, z).standable, `${at}: stands at ${key(x, y, z)}`).toBe(true);
      for (const [x, y, z] of [[3, 4, 3], [8, 4, 8]] as const) expect([cellOutputs(without, x, y, z).standable, cellOutputs(withProps, x, y, z).standable], `${at}: ${key(x, y, z)} blocked`).toEqual([true, false]);
      // The canonical bytes carry the cells; a unit without props keeps its bytes (the mask is left out).
      expect(encodeDerived(withProps).length).toBeGreaterThan(encodeDerived(without).length);
    }
  });

  it('holds a crown in the coarser levels by the far kind and drops a one-cell trunk, drawn there as a body that the walk passes', () => {
    const grid = chunkGrid(E);
    const child = createDenseChunk(grid);
    const put = (c: DenseChunk, x: number, y: number, z: number, role: number, shape: number, material: number): void => {
      const i = localIndex(grid, x, y, z);
      c.material[i] = material;
      c.role[i] = role;
      c.shape[i] = shape;
    };
    // A crown 4 cells a side, most of it in material 6, its rim covered by just over half; a trunk one cell thick.
    for (let x = 4; x < 8; x++) for (let y = 8; y < 12; y++) for (let z = 4; z < 8; z++) put(child, x, y, z, P, x === 4 ? MIP_FAR_HOLD_SHAPE : SHAPE_FULL, z === 4 ? 7 : 6);
    for (let y = 0; y < 8; y++) put(child, 1, y, 1, P, SHAPE_FULL, 5);
    const level1 = createDenseChunk(grid);
    expect(downsampleMip(grid, [child, null, null, null, null, null, null, null], level1)).toBe(true);
    const cellOf = (c: DenseChunk, x: number, y: number, z: number): [number, number, number] => {
      const i = localIndex(grid, x, y, z);
      return [c.role[i]!, c.shape[i]!, c.material[i]!];
    };
    for (let x = 2; x < 4; x++) for (let y = 4; y < 6; y++) for (let z = 2; z < 4; z++) expect(cellOf(level1, x, y, z), `level 1 crown ${key(x, y, z)}`).toEqual([P, SHAPE_FULL, 6]);
    for (let y = 0; y < 4; y++) expect(cellOf(level1, 0, y, 0), `level 1 trunk at ${y}`).toEqual([R.air, 0, 0]);
    const level2 = createDenseChunk(grid);
    expect(downsampleMip(grid, [level1, null, null, null, null, null, null, null], level2)).toBe(true);
    expect(cellOf(level2, 1, 2, 1)).toEqual([P, SHAPE_FULL, 6]);
    expect(cellOf(level2, 0, 0, 0)).toEqual([R.air, 0, 0]);
    // Half the 8 at half cover hold; fewer, or less cover, do not; any other body holds first.
    const parentOf = (cells: ReadonlyArray<readonly [number, number, number]>): [number, number, number] => {
      const c = createDenseChunk(grid);
      cells.forEach(([role, shape, material], k) => put(c, k & 1, (k >> 1) & 1, (k >> 2) & 1, role, shape, material));
      const out = createDenseChunk(grid);
      downsampleMip(grid, [c, null, null, null, null, null, null, null], out);
      return cellOf(out, 0, 0, 0);
    };
    const air = [0, 0, 0] as const;
    expect(parentOf([[P, 8, 4], [P, 8, 4], [P, 8, 3], [P, 8, 4], air, air, air, air])).toEqual([P, SHAPE_FULL, 4]);
    expect(parentOf([[P, 8, 4], [P, 8, 4], [P, 7, 4], [P, 8, 4], [P, 7, 4], air, air, air])).toEqual([R.air, 0, 0]);
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], air, air, air, air, air])).toEqual([R.air, 0, 0]);
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], [P, 15, 4], [R.terrain, 15, 2], air, air, air])[0]).toBe(R.terrain);
    // Ground too thin to round to a level holds nothing: the prop cells do.
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], [P, 15, 4], [R.terrain, 3, 2], air, air, air])).toEqual([P, SHAPE_FULL, 4]);
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], [P, 15, 4], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9]])[0]).toBe(P);
    // The level-1 node derived: the crown is drawn as a body, in its material, and is solid to nothing else.
    const cells: Cell[] = [];
    for (let x = 0; x < E; x++) for (let y = 0; y < E; y++) for (let z = 0; z < E; z++) {
      const i = localIndex(grid, x, y, z);
      if (level1.material[i] !== 0) cells.push([x, y, z, recordValue(level1.material[i]!, level1.role[i]!, level1.shape[i]!, 0)]);
    }
    for (const rules of RULES) {
      const far = derive(cells, rules, 1);
      const near = derive(cells, rules, 0);
      const light = derivedWalkView(far, 'light');
      const solid = derivedWalkView(far, 'solid');
      for (let x = 2; x < 4; x++) for (let y = 4; y < 6; y++) for (let z = 2; z < 4; z++) {
        const o = cellOutputs(far, x, y, z);
        const i = (x * E + z) * E + y;
        expect([o.baseFaces > 0, o.renderSolid, o.light, light.cell(i), solid.cell(i)], `${rules.id}: level 1 ${key(x, y, z)}`).toEqual([true, false, 0, false, false]);
        expect(cellOutputs(near, x, y, z).baseFaces, `${rules.id}: the same cells read at level 0 are not drawn`).toBe(0);
      }
      expect(far.base.vertexCount, `${rules.id}: the crown's faces`).toBeGreaterThan(0);
      expect(near.base.vertexCount).toBe(0);
      expect(far.occupancy.flag).toBe(0);
      expect(far.shader.palette.includes(6)).toBe(true);
      expect(near.shader.palette.includes(6)).toBe(false);
    }
  });

  it('feeds collision, walkers and light, not the mesh, for a change only between open space and a prop cell', () => {
    const whole = recordValue(5, P, SHAPE_FULL, 0);
    const part = recordValue(5, P, 6, 0);
    const water = recordValue(9, R.liquid, SHAPE_FULL, 0);
    const gas = recordValue(8, R.gas, 9, 0);
    const ground = recordValue(1, R.terrain, SHAPE_FULL, 0);
    expect(changeFeeds(0, whole)).toBe(COVER_FEEDS);
    expect(changeFeeds(whole, 0)).toBe(COVER_FEEDS);
    expect(changeFeeds(whole, part)).toBe(COVER_FEEDS);
    expect(changeFeeds(whole, recordValue(6, P, SHAPE_FULL, 0))).toBe(DERIVED_PART.shader);
    expect(changeFeeds(water, whole)).toBe(COVER_FEEDS | DERIVED_PART.liquid);
    expect(changeFeeds(part, gas)).toBe(COVER_FEEDS | DERIVED_PART.gas);
    expect(COVER_FEEDS & (DERIVED_PART.mesh | DERIVED_PART.shader)).toBe(0);
    // A body for a prop cell is a body's change: everything its fields feed.
    expect(changeFeeds(ground, whole) & DERIVED_PART.mesh).toBe(DERIVED_PART.mesh);
  });

  it('takes all 16 values through every consumer by their rows, near and far', () => {
    const one = (v: number): Cell[] => [[8, 8, 8, v]];
    for (let r = 0; r < ROLE_SLOTS; r++) {
      const t = ROLE_TRAITS[r]!;
      const v = recordValue(3, r, SHAPE_FULL, 0);
      const fill = t.shape === 'fill';
      for (const rules of [PLACEHOLDER_RULES, EDGE_RULES]) {
        const at = `${rules.id}: role ${r} (${t.name ?? (r === P ? 'test prop' : 'unassigned')})`;
        const nearD = derive(one(v), rules, 0);
        const near = cellOutputs(nearD, 8, 8, 8);
        const cover = t.shape === 'cover';
        expect(near.baseFaces, `${at}: near faces`).toBe(t.nearBody && !fill ? 6 : 0);
        expect(nearD.ground.vertexCount > 0, `${at}: near ground`).toBe(t.nearBody && fill);
        expect(near.renderSolid, `${at}: near render solid`).toBe(t.nearBody);
        expect(near.collision, `${at}: near collision`).toBe((t.nearBody && !fill) || (cover && roleBlocksAt(r, true)) ? 'full' : 'none');
        expect(near.navBlocks, `${at}: near walk block`).toBe(t.nearBody || (cover && roleBlocksAt(r, true)));
        expect(near.light, `${at}: near light`).toBe(t.nearBody || (cover && t.stopsLight) ? DENSITY_FULL : 0);
        const farD = derive(one(v), rules, 1);
        const far = cellOutputs(farD, 8, 8, 8);
        expect(far.baseFaces, `${at}: far faces`).toBe(t.farBody && !fill ? 6 : 0);
        expect(far.renderSolid, `${at}: far render solid`).toBe(t.nearBody);
        expect(far.light, `${at}: far light`).toBe(t.nearBody ? DENSITY_FULL : 0);
        // The regions: what is not drawn near (but an opening, a portal of its own) leaves them as open space has them.
        if (!t.nearBody && !t.portal) expect(nearD.regions, `${at}: regions`).toEqual(derive([], rules, 0).regions);
      }
      const k = (() => {
        const pad = jobRadius(PLACEHOLDER_RULES);
        const n = createNeighbourhood(1, pad);
        const i = (pad * n.side + pad) * n.side + pad;
        n.values[i] = v;
        n.shapes[i] = valueDensity(v);
        const out = new Uint8Array(n.values.length);
        PLACEHOLDER_RULES.resolve(n, pad, pad + 1, out);
        return out[i]! & CLASS_MASK;
      })();
      const want = t.nearBody ? (t.shape === 'fill' ? ASSEMBLY_CLASS.ground : ASSEMBLY_CLASS.wall) : t.medium === 'liquid' ? ASSEMBLY_CLASS.liquid : t.shape === 'cover' ? ASSEMBLY_CLASS.prop : ASSEMBLY_CLASS.empty;
      expect(k, `placeholder class of role ${r}`).toBe(want);
    }
  });
});
