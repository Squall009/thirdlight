/**
 * The prop role (value 11): a row of the role traits table no surface draws
 * near (the object's own model does), drawn as a body far; light, walkers
 * and collision read its cells by their coverage (15 whole, 1–14 a part),
 * the open regions never. Derived from neighbourhoods built by hand and from
 * a stand of props written into the test town by the overlay's composition.
 */
import { describe, expect, it } from 'vitest';

import {
  ASSEMBLY_CLASS,
  CLASS_MASK,
  COVER_FEEDS,
  DENSITY_FULL,
  DERIVED_PART,
  EDGE_RULES,
  FAR_BODY_ROLE,
  FAR_OPEN_ROLE,
  farDrawnFill,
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
  VOXEL_ROLE_COUNT,
  WORLD_RULES,
  canonicalEditCommand,
  checkRecordValue,
  checkVoxel,
  composePropValue,
  createWorldStore,
  decodeDenseChunk,
  deriveFromStore,
  EditCommandError,
  encodeDenseChunk,
  farBricksFromFaces,
  heldWetness,
  isPropOverlayValue,
  readValue,
  strongerProp,
  isMediumRole,
  valueRole,
  valueShape,
  type AssemblyRuleSet,
  type DenseChunk,
  type DerivedData,
  type PaletteStore,
} from '@thirdlight/voxel';
import { townWorld } from './town';
import { loadAreaCached } from './world-cache';
import { MAT } from './world-kit';

const R = VOXEL_ROLE;
const P = R.prop;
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

describe('the prop role, value 11 of the role field', () => {
  it('is the record\'s twelfth role, and every consumer answers from its row', () => {
    expect(VOXEL_ROLE_COUNT > P).toBe(true);
    expect(P).toBe(11);
    expect(ROLE_TRAITS[P]).toEqual({ name: 'prop', nearBody: false, farBody: true, stopsLight: true, blocksWalkers: 'whole', collides: 'whole', regions: false, medium: 'none', shape: 'cover', portal: false, frame: false, mip: 'far', mipRank: 10 });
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

  it('holds a crown in the coarser levels by the far kind at its mean coverage, drawn there as a body that the walk passes', () => {
    const grid = chunkGrid(E);
    const child = createDenseChunk(grid);
    const put = (c: DenseChunk, x: number, y: number, z: number, role: number, shape: number, material: number): void => {
      const i = localIndex(grid, x, y, z);
      c.material[i] = material;
      c.role[i] = role;
      c.shape[i] = shape;
    };
    // A crown 4 cells a side, most of it in material 6, its rim covered by the far hold share; a trunk one cell thick.
    for (let x = 4; x < 8; x++) for (let y = 8; y < 12; y++) for (let z = 4; z < 8; z++) put(child, x, y, z, P, x === 4 ? MIP_FAR_HOLD_SHAPE : SHAPE_FULL, z === 4 ? 7 : 6);
    for (let y = 0; y < 8; y++) put(child, 1, y, 1, P, SHAPE_FULL, 5);
    const level1 = createDenseChunk(grid);
    expect(downsampleMip(grid, [child, null, null, null, null, null, null, null], level1)).toBe(true);
    const cellOf = (c: DenseChunk, x: number, y: number, z: number): [number, number, number] => {
      const i = localIndex(grid, x, y, z);
      return [c.role[i]!, c.shape[i]!, c.material[i]!];
    };
    // Each coarse cell carries the mean coverage of its 8: the rim's parents (4 rim cells, 4 whole) round to 10.
    const rim = Math.round((4 * MIP_FAR_HOLD_SHAPE + 4 * SHAPE_FULL) / 8);
    for (let x = 2; x < 4; x++) for (let y = 4; y < 6; y++) for (let z = 2; z < 4; z++) expect(cellOf(level1, x, y, z), `level 1 crown ${key(x, y, z)}`).toEqual([P, x === 2 ? rim : SHAPE_FULL, 6]);
    // The trunk crosses its parents in 2 of 8 whole cells: a mean of 4, held, drawn where that reaches the hold share.
    for (let y = 0; y < 4; y++) expect(cellOf(level1, 0, y, 0), `level 1 trunk at ${y}`).toEqual([P, 4, 5]);
    expect(farDrawnFill(P, 4)).toBe(4 >= MIP_FAR_HOLD_SHAPE ? SHAPE_FULL : 0);
    const level2 = createDenseChunk(grid);
    expect(downsampleMip(grid, [level1, null, null, null, null, null, null, null], level2)).toBe(true);
    expect(cellOf(level2, 1, 2, 1)).toEqual([P, Math.round((4 * rim + 4 * SHAPE_FULL) / 8), 6]);
    // The trunk's level-2 parent: 2 of 8 cells at 4, one step: held, not drawn.
    expect(cellOf(level2, 0, 0, 0)).toEqual([P, 1, 5]);
    expect(farDrawnFill(P, 1)).toBe(0);
    // The mean of the 8 (at least one step while any has cover); any other body holds first; under the hold share a
    // medium among the 8 takes the cell.
    const parentOf = (cells: ReadonlyArray<readonly [number, number, number]>): [number, number, number] => {
      const c = createDenseChunk(grid);
      cells.forEach(([role, shape, material], k) => put(c, k & 1, (k >> 1) & 1, (k >> 2) & 1, role, shape, material));
      const out = createDenseChunk(grid);
      downsampleMip(grid, [c, null, null, null, null, null, null, null], out);
      return cellOf(out, 0, 0, 0);
    };
    const air = [0, 0, 0] as const;
    expect(parentOf([[P, 8, 4], [P, 8, 4], [P, 8, 3], [P, 8, 4], air, air, air, air])).toEqual([P, 4, 4]);
    expect(parentOf([[P, 8, 4], [P, 8, 4], [P, 7, 4], [P, 8, 4], [P, 7, 4], air, air, air])).toEqual([P, 5, 4]);
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], air, air, air, air, air])).toEqual([P, 6, 4]);
    expect(parentOf([[P, 1, 4], air, air, air, air, air, air, air])).toEqual([P, 1, 4]);
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], [P, 15, 4], [R.terrain, 15, 2], air, air, air])[0]).toBe(R.terrain);
    // Ground too thin to round to a level holds nothing: the prop cells do.
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], [P, 15, 4], [R.terrain, 3, 2], air, air, air])).toEqual([P, 8, 4]);
    expect(parentOf([[P, 15, 4], [P, 15, 4], [P, 15, 4], [P, 15, 4], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9]])[0]).toBe(P);
    expect(parentOf([[P, 15, 4], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9], [R.liquid, 15, 9]])[0]).toBe(R.liquid);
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
        const at = `${rules.id}: role ${r} (${t.name ?? 'unassigned'})`;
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

describe('a prop value in the record', () => {
  it('is held at every coverage with no wetness and refused with wetness or a reserved bit, through the checks, the chunk codec and a stroke', () => {
    for (let c = 1; c <= SHAPE_FULL; c++) {
      expect(() => checkRecordValue(recordValue(40, P, c, 0))).not.toThrow();
      expect(() => checkVoxel({ material: 40, role: P, shape: c, wetness: 0 })).not.toThrow();
    }
    expect(() => checkRecordValue(recordValue(40, P, 9, 1))).toThrow(/a prop with wetness/);
    expect(() => checkVoxel({ material: 40, role: P, shape: 9, wetness: 4 })).toThrow(/a prop holds no wetness/);
    expect(() => checkRecordValue((recordValue(40, P, 9, 0) | (1 << 23)) >>> 0)).toThrow(/reserved bits/);
    expect([heldWetness(P, 6), heldWetness(R.terrain, 6)]).toEqual([0, 6]);
    expect(() => canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells: [1, 1, 1], voxel: { material: 40, role: P, shape: 9, wetness: 2 } })).toThrow(EditCommandError);
    const grid = chunkGrid(E);
    const d = createDenseChunk(grid);
    for (let x = 0; x < E; x++) for (let z = 0; z < E; z++) for (let y = 0; y < 4; y++) {
      const i = localIndex(grid, x, y, z);
      d.material[i] = 40 + ((x + z) & 3);
      d.role[i] = P;
      d.shape[i] = 1 + ((x * 5 + y * 3 + z) % 15);
    }
    const back = decodeDenseChunk(grid, encodeDenseChunk(grid, d), createDenseChunk(grid));
    for (const plane of ['material', 'role', 'shape', 'wetness'] as const) expect(Buffer.from(back[plane].buffer).equals(Buffer.from(d[plane].buffer)), plane).toBe(true);
  });
});

describe('the prop overlay composed over the base cells', () => {
  const ground = recordValue(MAT.grass, R.terrain, SHAPE_FULL, 3);
  const thinGround = recordValue(MAT.grass, R.terrain, 4, 0);
  const wall = recordValue(2, R.wall, 9, 0);
  const opening = recordValue(2, R.opening, 0, 0);
  const water = recordValue(9, R.liquid, 12, 0);
  const mist = recordValue(8, R.gas, 6, 0);
  const trunk = recordValue(40, P, SHAPE_FULL, 0);
  const leaves = recordValue(41, P, 5, 0);

  it('gives a prop the cells of air, a liquid and a gas, and keeps a body\'s or an opening\'s', () => {
    for (const prop of [trunk, leaves]) {
      expect(composePropValue(0, prop)).toBe(prop);
      expect(composePropValue(water, prop)).toBe(prop);
      expect(composePropValue(mist, prop)).toBe(prop);
      for (const body of [ground, thinGround, wall, opening]) expect(composePropValue(body, prop), `${body} under ${prop}`).toBe(body);
    }
    // Nothing stamped: the base as it is.
    for (const base of [0, ground, water, mist, trunk]) expect(composePropValue(base, 0)).toBe(base);
  });

  it('keeps a whole prop over a partial one, else the higher coverage, then the lower material, in either order', () => {
    const cases: Array<[number, number, number]> = [
      [trunk, leaves, trunk],
      [recordValue(50, P, SHAPE_FULL, 0), recordValue(40, P, 14, 0), recordValue(50, P, SHAPE_FULL, 0)],
      [recordValue(40, P, 6, 0), recordValue(41, P, 9, 0), recordValue(41, P, 9, 0)],
      [recordValue(44, P, 7, 0), recordValue(43, P, 7, 0), recordValue(43, P, 7, 0)],
      [recordValue(44, P, SHAPE_FULL, 0), recordValue(43, P, SHAPE_FULL, 0), recordValue(43, P, SHAPE_FULL, 0)],
    ];
    for (const [a, b, want] of cases) {
      expect(strongerProp(a, b), `${a} with ${b}`).toBe(want);
      expect(strongerProp(b, a), `${b} with ${a}`).toBe(want);
      // A base cell that is a prop (a flattened export) meets the overlay's by the same rule.
      expect(composePropValue(a, b)).toBe(want);
      expect(composePropValue(b, a)).toBe(want);
    }
    expect([strongerProp(0, leaves), strongerProp(leaves, 0)]).toEqual([leaves, leaves]);
  });

  it('holds only air and prop values in an overlay', () => {
    expect([0, trunk, leaves].every(isPropOverlayValue)).toBe(true);
    expect([ground, wall, opening, water, mist].some(isPropOverlayValue)).toBe(false);
  });
});

describe('a stand of props in the test town', () => {
  const grid = chunkGrid(32);
  const C = grid.edge;
  const TRUNK = 200;
  const LEAVES = 201;
  const CROWN = 9;
  /** The town's 128 m, and the same with a stand of props composed over its open cells. */
  const town = (): PaletteStore => {
    const s = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 128 }).grids[0]!, s, 0, 0, 128, 128);
    return s;
  };
  const clean = town();
  const stood = town();
  const whole = new Set<string>();
  const part = new Set<string>();
  const touched = new Set<string>();
  const cell = { material: 0, role: 0, shape: 0, wetness: 0 };
  const valueAt = (s: PaletteStore, x: number, y: number, z: number): number => {
    s.voxelAt(x, y, z, cell);
    return cell.material === 0 ? 0 : recordValue(cell.material, cell.role, cell.shape, cell.wetness);
  };
  /** A prop value composed over the cell there, as a reader composes the overlay. */
  let kept = 0;
  const stamp = (x: number, y: number, z: number, prop: number): void => {
    const before = valueAt(stood, x, y, z);
    const now = composePropValue(before, prop);
    if (now === before) {
      kept++;
      return;
    }
    stood.setVoxel(x, y, z, readValue(now, { material: 0, role: 0, shape: 0, wetness: 0 }));
    (valueShape(prop) === SHAPE_FULL ? whole : part).add(key(x, y, z));
    touched.add(key(x >> 5, y >> 5, z >> 5));
  };
  // Nine trees on a 6 m grid over the town's open ground: a trunk six cells tall, a dense crown five cells a side and
  // three deep (coverage 9: light passes 6/15 of each cell, and it is held far).
  const tops: Array<[number, number, number]> = [];
  for (let tx = 0; tx < 3; tx++) for (let tz = 0; tz < 3; tz++) {
    const x = 70 + tx * 12;
    const z = 70 + tz * 12;
    let y = 63;
    while (y > -32 && valueAt(clean, x, y, z) === 0) y--;
    if (valueRole(valueAt(clean, x, y, z)) !== R.terrain) continue;
    tops.push([x, y + 6, z]);
    for (let k = 1; k <= 6; k++) stamp(x, y + k, z, recordValue(TRUNK, P, SHAPE_FULL, 0));
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = 7; dy <= 9; dy++) stamp(x + dx, y + dy, z + dz, recordValue(LEAVES, P, CROWN, 0));
  }

  it('stands: whole trunks and partly covered crowns, written only into open cells', () => {
    expect(tops.length, 'trees standing on ground').toBeGreaterThanOrEqual(6);
    expect(whole.size + part.size + kept).toBe(tops.length * 81);
    expect(whole.size).toBeGreaterThan(tops.length * 5);
    expect(part.size).toBeGreaterThan(tops.length * 60);
    for (const w of [...whole, ...part]) {
      const [x, y, z] = w.split(',').map(Number) as [number, number, number];
      const v = valueAt(clean, x, y, z);
      expect(v === 0 || isMediumRole(valueRole(v)), `cell ${w} was open`).toBe(true);
    }
  });

  it('derives no mesh face in a prop cell, a collision box and a walk block where whole, light by coverage, and the open regions and sky columns as without it', () => {
    const chunks = new Set<string>();
    for (const k of touched) {
      const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) chunks.add(key(cx + dx, cy + dy, cz + dz));
    }
    let checked = 0;
    for (const k of chunks) {
      const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
      const a = deriveFromStore(clean, cx, cy, cz, WORLD_RULES);
      const b = deriveFromStore(stood, cx, cy, cz, WORLD_RULES);
      // What is drawn and what is open (the mesh, the pieces, the occupancy, the regions and their sky columns, the
      // near shader data) is the town's without the stand, byte for byte.
      expect([b.ground, b.base, b.instances, b.occupancy, b.regions, b.shader], `chunk ${k}: drawn and open parts`).toEqual([a.ground, a.base, a.instances, a.occupancy, a.regions, a.shader]);
      for (const set of [whole, part]) for (const w of set) {
        const [x, y, z] = w.split(',').map(Number) as [number, number, number];
        if (x >> 5 !== cx || y >> 5 !== cy || z >> 5 !== cz) continue;
        const o = cellOutputs(b, x - cx * C, y - cy * C, z - cz * C);
        const at = `cell ${w}`;
        expect(o.baseFaces, `${at} faces`).toBe(0);
        expect(o.renderSolid, `${at} render solid`).toBe(false);
        expect(o.collision, `${at} collision`).toBe(set === whole ? 'full' : 'none');
        expect(o.navBlocks, `${at} walk block`).toBe(set === whole);
        expect(o.light, `${at} light`).toBe(set === whole ? DENSITY_FULL : shapeDensity(CROWN));
        checked++;
      }
    }
    expect(checked).toBe(whole.size + part.size);
    // A walker stands on top of a trunk (a crown cell over it is open to walkers).
    for (const [x, y, z] of tops) {
      const [cx, cy, cz] = [x >> 5, (y + 1) >> 5, z >> 5];
      expect(cellOutputs(deriveFromStore(stood, cx, cy, cz, WORLD_RULES), x - cx * C, y + 1 - cy * C, z - cz * C).standable, `stands on the trunk at ${x},${y},${z}`).toBe(true);
    }
  });

  it('builds the far faces of the stand in its material ids', () => {
    // A 2 m node's bricks over the stand, read from the cells four times finer (the far cache's finest level).
    for (const scale of [2, 4]) {
      const level = Math.log2(scale);
      const span = C << level;
      const [x0, , z0] = tops[0]!;
      const node: [number, number, number] = [Math.floor(x0 / span), Math.floor(tops[0]![1] / span), Math.floor(z0 / span)];
      const a = farBricksFromFaces(grid, clean, node, scale);
      const b = farBricksFromFaces(grid, stood, node, scale);
      const looks = (bricks: { readonly looks: Uint16Array }): Set<number> => new Set([...bricks.looks].map((w) => w & 0xfff));
      expect(looks(a).has(LEAVES), `×${scale}: no crown without the stand`).toBe(false);
      expect(looks(b).has(LEAVES), `×${scale}: the crowns' material`).toBe(true);
      expect(Buffer.from(b.samples.buffer).equals(Buffer.from(a.samples.buffer)), `×${scale}: the field moved`).toBe(false);
    }
  });
});
