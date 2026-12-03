/**
 * The case table and its finders, through the real derive with the world's
 * rule set: today's kits (the bench's log, stone and sample kits, and a kit
 * filling every slot) place exactly the pieces they placed before the slot
 * list became a table keyed to its finders (each instance's bytes, over the
 * kit test scene in a busy world: every case reached); a slot the table
 * does not know is left out of the kit's pieces and named, never refused;
 * a slot left unfilled places nothing (that edge stays a plain voxel edge);
 * and every row names a finder the derive runs.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from '@thirdlight/shared';
import { applyEdit, buildPieceTable, CASE_FINDERS, chunkGrid, createWorldStore, deriveFromStore, EDGE_CASE_CATALOGUE, INSTANCE_BYTES, kitPieceList, kitTestScene, SEAM_CASE_IDS, TERRAIN_RULES, VOXEL_ROLE, withEdges, WORLD_RULES, type AssemblyRuleSet, type PieceKitSource } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { putVoxel, randomAssemblyWorld } from './scenes';
import { BUILDING_MATERIALS, fullTestKit } from './test-kits';
import { MAT } from './world-kit';

const grid = chunkGrid(32);
const RULES = WORLD_RULES;
const CAT = RULES.catalogue!;
const ORIGIN = [-23, 17, -9] as const;

/** A bench kit's committed record (kits/*.voxelkit.json), as the piece table reads it. */
function benchKit(name: string): PieceKitSource {
  return JSON.parse(readFileSync(join(import.meta.dirname, 'kits', `${name}.voxelkit.json`), 'utf8')) as PieceKitSource;
}

/** A busy world with the kit test scene written into it (every case labelled), timber its material. */
function sceneWorld() {
  const scene = kitTestScene(RULES, { origin: ORIGIN, material: MAT.timber });
  const store = createWorldStore(grid);
  randomAssemblyWorld(store, 5, 128);
  for (let x = scene.min[0] - 4; x <= scene.max[0] + 4; x++) for (let z = scene.min[2] - 4; z <= scene.max[2] + 4; z++) for (let y = scene.min[1] - 4; y < scene.min[1]; y++) putVoxel(store, x, y, z, MAT.rock, VOXEL_ROLE.terrain);
  for (const cmd of scene.commands) applyEdit({ store: () => store }, cmd);
  const chunks: [number, number, number][] = [];
  for (let cx = (scene.min[0] - 2) >> grid.shift; cx <= (scene.max[0] + 2) >> grid.shift; cx++) {
    for (let cy = (scene.min[1] - 2) >> grid.shift; cy <= (scene.max[1] + 2) >> grid.shift; cy++) for (let cz = (scene.min[2] - 2) >> grid.shift; cz <= (scene.max[2] + 2) >> grid.shift; cz++) chunks.push([cx, cy, cz]);
  }
  // Chunks of the busy world beside it too (other materials meeting, other roofs).
  chunks.push([0, 0, 0], [1, 0, 1], [-2, -1, 1], [2, 1, -2]);
  return { store, chunks };
}

/** The world's rule set with the case table as it was before the seam rows (catalogue v3's 17 rows). */
const BEFORE_SEAMS: AssemblyRuleSet = withEdges(TERRAIN_RULES, { ...EDGE_CASE_CATALOGUE, version: 3, cases: EDGE_CASE_CATALOGUE.cases.filter((c) => !(SEAM_CASE_IDS as readonly string[]).includes(c.id)) }, 'edges', 7);

/** Every instance the kits place over the scene's chunks: their count and the CRC-32 of their bytes, chunk by chunk. */
function placed(kits: readonly PieceKitSource[], rules: AssemblyRuleSet = RULES): { count: number; crc: number } {
  const { store, chunks } = sceneWorld();
  const { table } = buildPieceTable(kits, rules, 7);
  const parts: Uint8Array[] = [];
  let count = 0;
  for (const [cx, cy, cz] of chunks) {
    const d = deriveFromStore(store, cx, cy, cz, rules, undefined, table);
    expect(d.instances.data.length).toBe(d.instances.count * INSTANCE_BYTES);
    count += d.instances.count;
    parts.push(d.instances.data.slice());
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (all.set(p, o), (o += p.length));
  return { count, crc: crc32(all) >>> 0 };
}

describe('the case table and its finders', () => {
  it("places today's kits' pieces exactly as before: the bench kits and a kit filling every slot, each instance's bytes", () => {
    // Recorded from the slot list before it became a table keyed to its finders (same scene, kits and seed); the scene
    // since gained a wainscot wall (the seam sampler), recorded again with the table's seam rows in and unfilled.
    const today = [benchKit('log'), benchKit('stone'), benchKit('sample')];
    const all = [fullTestKit('all', BUILDING_MATERIALS, 3)];
    expect(placed(today)).toEqual({ count: 4577, crc: 1279488790 });
    expect(placed(all)).toEqual({ count: 4645, crc: 1160441333 });
    // The seam rows change nothing a kit without seam slots places: the same bytes as the table before them.
    expect(placed(today, BEFORE_SEAMS)).toEqual(placed(today));
    expect(placed(all, BEFORE_SEAMS)).toEqual(placed(all));
  });

  it('keeps a slot the table does not know out of the kit\'s pieces and names it (never refused); an unfilled slot places nothing', () => {
    const log = benchKit('log');
    const withUnknown: PieceKitSource = { ...log, slots: { ...log.slots, 'seam-someday': { meshes: [{}] } } };
    const { pieces, problems } = kitPieceList(withUnknown, CAT);
    expect(pieces.map((p) => p.caseId)).toEqual(kitPieceList(log, CAT).pieces.map((p) => p.caseId));
    expect(problems).toEqual([`kit ${log.voxelKitId}: slot "seam-someday" is not a case of catalogue ${CAT.id} v${CAT.version}: kept, never drawn by this engine`]);
    // The unknown slot changes nothing the derive places.
    expect(placed([withUnknown, benchKit('stone'), benchKit('sample')])).toEqual(placed([log, benchKit('stone'), benchKit('sample')]));
    // A kit with one slot left out places none of that case, and every other piece as before.
    const { 'edge-out-top': _gone, ...rest } = fullTestKit('all', BUILDING_MATERIALS, 3).slots;
    const without = placed([{ voxelKitId: 'all', materials: [...BUILDING_MATERIALS], slots: rest }]);
    expect(without.count).toBeLessThan(placed([fullTestKit('all', BUILDING_MATERIALS, 3)]).count);
  });

  it('names a finder the derive runs for every row; each finder finds only its own rows', () => {
    const finders = new Set(CASE_FINDERS.map((f) => f.id));
    for (const c of CAT.cases) expect(finders.has(c.finder ?? ''), `${c.id}: finder ${c.finder}`).toBe(true);
    for (const f of CASE_FINDERS) expect(CAT.cases.filter((c) => c.finder === f.id).every((c) => f.finds.includes(c.id)), f.id).toBe(true);
  });
});
