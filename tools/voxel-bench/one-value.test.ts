/**
 * Sections of one voxel through and round about (open air, the inside of a hill) in a streamed world: the hilly test
 * world as region files on disk, a streamer with the world rules, real workers running the bundled stream worker. The
 * first of a kind is derived, the others take its result: each is what a derive of its own gives, byte for byte, and a
 * chunk is announced with all its sections or not at all. Counts and bytes only, never a time.
 */
import { createWorldStore, deriveSectionFromStore, encodeDerived, jobRadius, sectionsOfChunk, valueOf, VoxelStreamer, WORLD_RULES, type DeriveInput, type WorkerPool } from '@thirdlight/voxel';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiskRegions } from './stream-node';
import { dir, disks, grid, oracle, pool, RING, useStreamWorld } from './stream-fixture';

useStreamWorld();

const EDGE = 16;

/** Whether a section's cells and those the rules look at round it are one voxel, read cell by cell. */
function oneVoxel(sx: number, sy: number, sz: number): boolean {
  const reach = jobRadius(WORLD_RULES);
  const v = { material: 0, role: 0, shape: 0, wetness: 0 };
  let value = -1;
  for (let x = sx * EDGE - reach; x < (sx + 1) * EDGE + reach; x++) for (let z = sz * EDGE - reach; z < (sz + 1) * EDGE + reach; z++) for (let y = sy * EDGE - reach; y < (sy + 1) * EDGE + reach; y++) {
    const here = valueOf(oracle.voxelAt(x, y, z, v));
    if (value === -1) value = here;
    else if (value !== here) return false;
  }
  return true;
}

describe('sections of one voxel through and round about', () => {
  it('only the first of a kind goes to a worker, and every other has its bytes', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const p = pool(4);
    /** The sections sent to be derived whole. */
    const sent: Array<{ sx: number; sy: number; sz: number }> = [];
    const submit = p.submit.bind(p);
    (p as { submit: WorkerPool['submit'] }).submit = ((job: Parameters<WorkerPool['submit']>[0]) => {
      const input = job.input as DeriveInput;
      if (job.kind === 'derive' && (input.level ?? 0) === 0 && input.sections !== undefined && input.parts === undefined) {
        const all = sectionsOfChunk(grid, s.sections, input.chunk.cx, input.chunk.cy, input.chunk.cz);
        for (const id of input.sections.ids) sent.push(all[id]!);
      }
      return submit(job);
    }) as WorkerPool['submit'];
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: p, ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: EDGE, mips: [], detailHeld: true });
    let announced = 0;
    let missing = 0;
    const around = [-1, 0, 1];
    s.on((e) => {
      if (e.type !== 'chunk' || !around.every((dx) => around.every((dy) => around.every((dz) => s.isResident(e.cx + dx, e.cy + dy, e.cz + dz))))) return;
      announced++;
      for (const sec of sectionsOfChunk(grid, s.sections, e.cx, e.cy, e.cz)) if (s.derivedOf(sec.sx, sec.sy, sec.sz, true) === null) missing++;
    });
    // The ring lands with level 0 held back (as at speed), so all of a chunk's sections can be derived once it is let go.
    s.setFocus(0, 40, 0);
    await s.settle();
    expect(sent).toHaveLength(0);
    (s as unknown as { plan: { detailPinned: boolean } }).plan.detailPinned = false;
    s.update();
    await s.settle();

    let compared = 0;
    for (const { cx: sx, cy: sy, cz: sz, result } of s.derivedChunks()) {
      if (result.assembly?.uniform !== true) continue;
      const own = deriveSectionFromStore(oracle, s.sections, sx, sy, sz, WORLD_RULES);
      expect(Buffer.from(encodeDerived(result.assembly)).equals(Buffer.from(encodeDerived(own))), `section (${sx}, ${sy}, ${sz})`).toBe(true);
      compared++;
    }
    const alike = sent.filter(({ sx, sy, sz }) => oneVoxel(sx, sy, sz)).length;
    process.stdout.write(`one value: ${sent.length} sections sent, ${alike} of them one voxel; ${s.counters.oneValueDerives} given another's result; ${compared} compared, ${announced} announcements\n`);
    expect(announced).toBeGreaterThan(20);
    expect(missing).toBe(0);
    expect(compared).toBeGreaterThan(s.counters.oneValueDerives);
    expect(s.counters.oneValueDerives).toBeGreaterThan(100);
    // Of the one-voxel sections only those sent before the first of their kind was back.
    expect(alike).toBeLessThan(s.counters.oneValueDerives / 5);
  }, 120_000);
});
