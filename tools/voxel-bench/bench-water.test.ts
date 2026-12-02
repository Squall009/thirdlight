/**
 * The bench water on flat ground as the 8 km world's east of the town has it: the lake's bowl is one dig the format
 * takes, the body's level fill (the flood's walk, the same function) stays in the bowl, and the lake cameras and the
 * walker stand where their pictures need them (under the surface over the bed, on the surface, in shallows about
 * 0.6 m deep); the lava trench fills without leaking; placing and taking out go through the commands in the order
 * the undo needs, and every water camera is in the picture list's water run.
 */
import { applyEdit, canonicalEditCommand, chunkGrid, createWorldStore, VOXEL_ROLE, VOXEL_SIZE_M, type PaletteStore } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { BENCH_LAVA_MATERIAL, BENCH_WATER_ID, benchWaterGround, lakeBowlStroke, lavaFloodStroke, lavaTrenchStroke, placeBenchWater, takeOutBenchWater, WADER_AT, WATER_LAKE, WATER_LAVA } from './bench-water';
import { LIGHT_CHECK_CAMERAS } from './lighting-cameras';
import { camerasOf, PICTURES } from './picture-list';

const grid = chunkGrid(32);
const c = (m: number): number => Math.floor(m / VOXEL_SIZE_M);

/** Flat ground with its top at y 0, 8 m deep, over a box of x and z (metres). */
function ground(x0: number, x1: number, z0: number, z1: number): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = c(x0); x < c(x1); x++) for (let z = c(z0); z < c(z1); z++) for (let y = -16; y < 0; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  return s;
}

const cellAt = (s: PaletteStore, m: readonly number[]): { material: number; role: number; shape: number } => {
  const v = { material: 0, role: 0, shape: 0, wetness: 0 };
  s.voxelAt(c(m[0]!), c(m[1]!), c(m[2]!), v);
  return { material: v.material, role: v.role, shape: v.shape };
};

/** The bed's top under a point: the first ground cell down from the level (metres). */
function bedAt(s: PaletteStore, x: number, z: number): number {
  for (let y = c(WATER_LAKE.level); y > -20; y--) if (cellAt(s, [x, (y + 0.5) * VOXEL_SIZE_M, z]).role === VOXEL_ROLE.terrain) return (y + 1) * VOXEL_SIZE_M;
  return -Infinity;
}

const camera = (name: string) => LIGHT_CHECK_CAMERAS.find((k) => k.name === name)!;

describe('the bench water', () => {
  it('digs the lake\'s bowl and fills it to its level, the cameras and the walker standing where their pictures need them', () => {
    const s = ground(130, 220, -30, 30);
    expect(applyEdit({ store: () => s }, canonicalEditCommand(lakeBowlStroke() as never)).cells).toBeGreaterThan(5000);
    // The body's liquid is the level fill's walk, which the flood stroke also takes.
    const fill = { v: 3, grid: 0, kind: 'flood', seed: WATER_LAKE.seed.map(c), level: c(WATER_LAKE.level), value: { material: BENCH_WATER_ID, role: VOXEL_ROLE.liquid }, reach: c(WATER_LAKE.reach) };
    expect(applyEdit({ store: () => s }, canonicalEditCommand(fill as never)).cells).toBeGreaterThan(1000);
    // The middle 2.5 m deep or more; nothing over the level or on the ground round the rim.
    expect(WATER_LAKE.level - bedAt(s, 175, 3)).toBeGreaterThanOrEqual(2.5);
    expect(cellAt(s, [175, WATER_LAKE.level + 0.25, 3]).material).toBe(0);
    expect(cellAt(s, [175, 0.25, 20]).material).toBe(0);
    // One lake: water at the level's top cell over every bowl's middle.
    for (const [x, , z] of WATER_LAKE.dabs) expect(cellAt(s, [x, WATER_LAKE.level - 0.25, z]).role).toBe(VOXEL_ROLE.liquid);
    // Under the surface and over the bed; on the surface; the walker's feet in shallows 0.4–0.8 m deep.
    const under = camera('water-under').eye;
    expect(cellAt(s, under)).toMatchObject({ material: BENCH_WATER_ID, role: VOXEL_ROLE.liquid });
    expect(under[1]).toBeGreaterThan(bedAt(s, under[0], under[2]));
    const line = camera('water-line').eye;
    expect(line[1]).toBe(WATER_LAKE.level);
    expect(cellAt(s, [line[0], line[1] - 0.25, line[2]]).role).toBe(VOXEL_ROLE.liquid);
    const bed = bedAt(s, WADER_AT[0], WADER_AT[2]);
    expect(cellAt(s, [WADER_AT[0], bed + 0.25, WADER_AT[2]]).role).toBe(VOXEL_ROLE.liquid);
    const depth = WATER_LAKE.level - bed;
    expect(depth).toBeGreaterThanOrEqual(0.4);
    expect(depth).toBeLessThanOrEqual(0.8);
  });

  it('fills the lava trench with the bench lava and nothing past it', () => {
    const s = ground(50, 72, -14, -4);
    applyEdit({ store: () => s }, canonicalEditCommand(lavaTrenchStroke() as never));
    const filled = applyEdit({ store: () => s }, canonicalEditCommand(lavaFloodStroke() as never));
    expect(filled.cells).toBeGreaterThan(100);
    expect(cellAt(s, WATER_LAVA.seed)).toMatchObject({ material: BENCH_LAVA_MATERIAL.voxel.id, role: VOXEL_ROLE.liquid });
    expect(cellAt(s, [WATER_LAVA.centre[0], 0.25, WATER_LAVA.centre[2]]).material).toBe(0);
  });

  /** A backend's answers as the bench water sees them: the objects `rows`, every command written but those `refuse` names. */
  function fakeApi(rows: Array<Record<string, unknown>>, refuse: (op: string, what: string) => string | null = () => null) {
    const sent: string[] = [];
    const args: Record<string, Record<string, unknown>> = {};
    let undone = 0;
    const api = {
      command: async (op: string, a: Record<string, unknown>) => {
        args[op] = a;
        sent.push(op);
      },
      raw: async (op: string, a: Record<string, unknown>) => {
        if (op === 'undo') {
          undone++;
          return { ok: true };
        }
        args[op] = a;
        const what = `${op}:${String((a['components'] ? Object.keys(a['components'] as object)[0] : (a['command'] as { kind?: string } | undefined)?.kind) ?? '')}`;
        sent.push(what);
        const code = refuse(op, what);
        return code === null ? { ok: true } : { ok: false, error: { code } };
      },
      // As the backend answers a query: no voxel component to filter by, the objects a page at a time.
      query: async (op: string, a: Record<string, unknown>) => (op === 'queryEntities' && a['component'] === undefined ? { ok: true, total: rows.length, entities: rows } : { ok: false, error: { code: 'field_value' } }),
    };
    return { api, sent, args, undone: () => undone };
  }
  // The world as generated: the ground's sets change nothing, no lava material to delete.
  const asGenerated = (op: string, what: string): string | null => (what === 'editVoxels:set' ? 'no_change' : op === 'deleteMaterial' ? 'not_found' : null);

  it('places its steps through the commands and takes out what it wrote, newest first', async () => {
    const f = fakeApi([{ id: 'cam', components: {} }, { id: 'w', components: { voxelWorld: { world: 'far', bakeLevel: 1 } } }], asGenerated);
    const placed = await placeBenchWater(f.api, 'far', undefined, () => undefined);
    // The take-out first (nothing left: its sets change nothing), then every step.
    expect(f.sent.filter((s) => s === 'editVoxels:set').length).toBe(3);
    expect(f.sent.filter((s) => s !== 'editVoxels:set')).toEqual(['deleteMaterial:', 'setMaterial', 'editVoxels:brush', 'createEntity:waterBody', 'createEntity:spline', 'createEntity:spline', 'editVoxels:brush', 'editVoxels:flood', 'setComponent:']);
    // The sea set on the world's object, the rest of its component kept.
    expect(placed.facts['sea']).toMatchObject({ level: 24, placed: true });
    expect(f.args['setComponent']).toEqual({ entityId: 'w', component: 'voxelWorld', value: { world: 'far', bakeLevel: 1, sea: { level: 24, material: BENCH_WATER_ID } } });
    await placed.undo();
    expect(f.undone()).toBe(7);
    expect(f.sent.at(-1)).toBe('deleteMaterial');
  });

  it('takes out what a cut run left before it places, and never builds on a step it finds there', async () => {
    // A cut run's river and sea: the river deleted, the sea taken off the world's object (the rest kept).
    const left = fakeApi([{ id: 'w', components: { voxelWorld: { world: 'far', bakeLevel: 1, sea: { level: 24, material: BENCH_WATER_ID } } } }, { id: 'r', name: 'Bench river', components: {} }], (op, what) => (what === 'editVoxels:set' ? null : op === 'deleteMaterial' ? 'not_found' : null));
    const took = await takeOutBenchWater(left.api, 'far', () => undefined);
    expect(took).toMatchObject({ objects: 1, sea: true, lava: false });
    expect(took.cells).toBe(benchWaterGround().reduce((n, p) => n + p.cells.length / 3, 0));
    expect(left.args['deleteEntity']).toEqual({ entityId: 'r' });
    expect(left.args['setComponent']).toEqual({ entityId: 'w', component: 'voxelWorld', value: { world: 'far', bakeLevel: 1 } });
    // The ground set back as the generator writes it: grass over soil over rock, every value full and dry.
    expect(benchWaterGround().map((p) => p.voxel.role)).toEqual([VOXEL_ROLE.terrain, VOXEL_ROLE.terrain, VOXEL_ROLE.terrain]);

    // A step still found after the take-out (no_change) stops the run, its written steps undone.
    const stuck = fakeApi([{ id: 'w', components: { voxelWorld: { world: 'far' } } }], (op, what) => (what === 'createEntity:spline' ? 'no_change' : asGenerated(op, what)));
    await expect(placeBenchWater(stuck.api, 'far', undefined, () => undefined)).rejects.toThrow(/river is there after the take-out/);
    expect(stuck.undone(), "the lake's bowl and body").toBe(2);
  });

  it('has every water camera in the picture list\'s water run', () => {
    expect(camerasOf(PICTURES, 'water')).toEqual(['water-lake', 'water-river', 'water-fall', 'water-under', 'water-line', 'lava-night', 'sea-shore', 'sea-far', 'water-bank', 'water-river-bank', 'water-pond']);
  });
});
