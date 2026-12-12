/**
 * The barrier role (value 12): a row of the role traits table drawn nowhere,
 * near or far, that blocks walkers and collides at any coverage and is open
 * to light, the regions and everything that reads what is drawn. Derived
 * from neighbourhoods built by hand (the same cells with and without a
 * barrier fence), a walk path that goes round it, the coarser levels that
 * keep none of it, and the fills and plants that pass it by.
 */
import { describe, expect, it } from 'vitest';

import {
  applyEdit,
  buildApron,
  canonicalEditCommand,
  cellOutputs,
  checkRecordValue,
  chunkGrid,
  createDenseChunk,
  createNeighbourhood,
  createWorldStore,
  deriveChunk,
  deriveSectionsWithApron,
  downsampleMip,
  DRESSING_ROLE_NAMES,
  FAR_BODY_ROLE,
  isCoverRole,
  isDryRole,
  isFarBodyRole,
  isMediumRole,
  jobRadius,
  levelFill,
  localIndex,
  OPEN_ROLE,
  PLACEHOLDER_RULES,
  recordValue,
  roleBlocksAt,
  roleClosesRegions,
  roleStopsLight,
  ROLE_TRAITS,
  sectionGrid,
  sectionLocalOrigin,
  shaderEntry,
  SHAPE_FULL,
  stampCellOfValue,
  STAMP_CLASS,
  TERRAIN_RULES,
  EDGE_RULES,
  valueDensity,
  VOXEL_ROLE,
  VOXEL_ROLE_COUNT,
  voxel,
  WalkGraph,
  WalkQueries,
  WORLD_RULES,
  type AssemblyRuleSet,
  type DerivedData,
  type DeriveOutput,
  type WalkPathAnswer,
} from '@thirdlight/voxel';

const R = VOXEL_ROLE;
const B = R.barrier;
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

/** A barrier fence across z 6, x 2 … 9, four cells high on the ground; one cell of it partly covered (a coverage is no less a barrier). */
const FENCE = new Set<string>();
const BARRIERS: Cell[] = [];
for (let x = 2; x < 10; x++) for (let y = 4; y < 8; y++) {
  BARRIERS.push([x, y, 6, recordValue(9, B, x === 5 && y === 7 ? 4 : SHAPE_FULL, 0)]);
  FENCE.add(key(x, y, 6));
}

describe('the barrier role, value 12 of the role field', () => {
  it('is the record\'s thirteenth role, a cover row drawn nowhere that blocks at any coverage and stops no light', () => {
    expect([B, VOXEL_ROLE_COUNT]).toEqual([12, 13]);
    expect(ROLE_TRAITS[B]).toEqual({ name: 'barrier', nearBody: false, farBody: false, stopsLight: false, blocksWalkers: true, collides: true, regions: false, medium: 'none', shape: 'cover', portal: false, frame: false, mip: 'never', mipRank: -1 });
    expect([OPEN_ROLE[B], FAR_BODY_ROLE[B]]).toEqual([1, 0]);
    expect([roleStopsLight(B), roleBlocksAt(B, true), roleBlocksAt(B, false), roleClosesRegions(B), isCoverRole(B), isFarBodyRole(B), isMediumRole(B), isDryRole(B)]).toEqual([false, true, true, false, true, false, false, true]);
    // Not drawn: the shader data reads air near and far; a structure's light stamp reads it open.
    expect([shaderEntry(9, 0, B, 0), shaderEntry(9, 0, B, 1), shaderEntry(9, 0, B, 3)]).toEqual([0, 0, 0]);
    expect(stampCellOfValue(recordValue(9, B, SHAPE_FULL, 0))).toBe(STAMP_CLASS.open);
    // Plants grow on the ground, never on a barrier.
    expect(DRESSING_ROLE_NAMES.includes('barrier')).toBe(false);
    // Held dry: a value with wetness is refused.
    expect(() => checkRecordValue(recordValue(9, B, SHAPE_FULL, 0))).not.toThrow();
    expect(() => checkRecordValue(recordValue(9, B, SHAPE_FULL, 2))).toThrow(/barrier with wetness/);
  });

  it('derives under every rule set the world without it, but for a collision box and a walk block in each of its cells', () => {
    for (const rules of RULES) {
      const without = derive(BASE, rules);
      const withFence = derive([...BASE, ...BARRIERS], rules);
      const at = rules.id;
      // What is drawn, lit and open (the mesh, the pieces, the occupancy, the regions, the shader data, light) is the world's without it, byte for byte.
      const drawn = (d: DerivedData): unknown[] => [d.ground, d.base, d.instances, d.occupancy, d.regions, d.shader, d.light];
      expect(drawn(withFence), `${at}: drawn, lit and open parts`).toEqual(drawn(without));
      for (let x = 0; x < E; x++) for (let y = 0; y < E; y++) for (let z = 0; z < E; z++) {
        const a = cellOutputs(without, x, y, z);
        const b = cellOutputs(withFence, x, y, z);
        const fence = FENCE.has(key(x, y, z));
        const where = `${at}: cell ${key(x, y, z)}`;
        expect(b.baseFaces, `${where} faces`).toBe(a.baseFaces);
        expect(b.renderSolid, `${where} render solid`).toBe(a.renderSolid);
        expect(b.light, `${where} light`).toBe(a.light);
        expect(b.collision, `${where} collision`).toBe(fence ? 'full' : a.collision);
        expect(b.navBlocks, `${where} walk block`).toBe(fence || a.navBlocks);
      }
      // A walker no longer stands in the fence's foot cells (the ground under them was standable).
      for (const [x, y, z] of [[2, 4, 6], [5, 4, 6], [9, 4, 6]] as const) expect([cellOutputs(without, x, y, z).standable, cellOutputs(withFence, x, y, z).standable], `${at}: ${key(x, y, z)} blocked`).toEqual([true, false]);
    }
  });

  it('keeps nothing of itself in a coarser level: eight barrier cells over air are air there', () => {
    const grid = chunkGrid(E);
    const child = createDenseChunk(grid);
    for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) {
      const i = localIndex(grid, x, y, z);
      child.material[i] = 9;
      child.role[i] = B;
      child.shape[i] = SHAPE_FULL;
    }
    const parent = createDenseChunk(grid);
    expect(downsampleMip(grid, [child, null, null, null, null, null, null, null], parent)).toBe(false);
    const p = localIndex(grid, 0, 0, 0);
    expect([parent.role[p], parent.material[p], parent.shape[p]]).toEqual([R.air, 0, 0]);
  });

  it('turns a walker\'s path round it, and a liquid filled to a level stops at it as at a prop', () => {
    const grid = chunkGrid(32);
    const store = createWorldStore(grid);
    const rock = voxel(3, R.terrain, SHAPE_FULL);
    for (let x = -32; x < 64; x++) for (let z = -32; z < 64; z++) for (let y = -8; y <= 7; y++) store.setVoxel(x, y, z, rock);
    // A barrier across z 16, x 0 … 23, y 8 … 11 (2 m), written by a masked fill like any designer's bounds.
    const out = applyEdit({ store: () => store }, canonicalEditCommand({ v: 9, grid: 0, kind: 'fill', min: [0, 8, 16], max: [23, 11, 16], mode: 'place', voxel: { material: 9, role: B, wetness: 0 }, mask: { polygon: [0, 7.9, 12, 7.9, 12, 8.6, 0, 8.6] } }));
    expect(out.cells).toBe(24 * 4);
    const sections = sectionGrid(16);
    const ids = Array.from({ length: 8 }, (_, i) => i);
    const derived = new Map<string, DerivedData>();
    const r = jobRadius(WORLD_RULES);
    for (let cx = -1; cx <= 1; cx++) for (let cy = -1; cy <= 0; cy++) for (let cz = -1; cz <= 1; cz++) {
      for (const res of deriveSectionsWithApron(grid, WORLD_RULES, buildApron(store, cx, cy, cz, r), (o) => store.exportChunk(cx, cy, cz, o), 16, ids)) {
        const [lx, ly, lz] = sectionLocalOrigin(grid.edge, 16, res.id);
        derived.set(`${cx * 2 + lx / 16},${cy * 2 + ly / 16},${cz * 2 + lz / 16}`, res.assembly!);
      }
    }
    const g = new WalkGraph({ grid, sections, derivedOf: (sx, sy, sz) => { const d = derived.get(`${sx},${sy},${sz}`); return d === undefined ? null : ({ assembly: d } as unknown as DeriveOutput); } }, 0.5);
    for (let cx = -1; cx <= 1; cx++) for (let cy = -1; cy <= 0; cy++) for (let cz = -1; cz <= 1; cz++) g.touch(cx, cy, cz);
    g.update();
    const q = new WalkQueries(g);
    let answer: WalkPathAnswer | null = null;
    q.path([10, 8, 10], [10, 8, 22], {}, (a) => (answer = a));
    while (answer === null) q.serve(Infinity);
    const found = answer as WalkPathAnswer;
    expect(found.status).toBe('found');
    const cells: [number, number, number][] = [];
    for (let k = 0; k < found.cells!.length; k += 3) cells.push([found.cells![k]!, found.cells![k + 1]!, found.cells![k + 2]!]);
    // Never through the fence: round one of its ends (x below 0 or past 23).
    const crossing = cells.filter(([, , z]) => z === 16);
    expect(crossing.length).toBeGreaterThan(0);
    expect(crossing.every(([x]) => x < 0 || x > 23), JSON.stringify(crossing)).toBe(true);
    // A liquid filled to a level from one side does not enter the barrier's cells (a cell holds one value).
    const fill = levelFill({ material: 4, level: 10, seed: [10, 8, 10], reach: 8 }, { value: (x, y, z) => { const v = { material: 0, role: 0, shape: 0, wetness: 0 }; store.voxelAt(x, y, z, v); return v.material === 0 ? 0 : recordValue(v.material, v.role, v.shape, v.wetness); } });
    let into = 0;
    let beside = 0;
    for (let k = 0; k < fill.cells.length; k += 3) {
      const [x, y, z] = [fill.cells[k]!, fill.cells[k + 1]!, fill.cells[k + 2]!];
      if (z === 16 && x >= 0 && x <= 23 && y >= 8 && y <= 11) into++;
      if (z === 15) beside++;
    }
    expect(beside).toBeGreaterThan(0);
    expect(into).toBe(0);
  });
});
