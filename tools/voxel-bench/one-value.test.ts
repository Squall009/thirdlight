/**
 * Sections of one voxel through and round about (open air, the inside of a hill) in a streamed world: the hilly test
 * world as region files on disk, a streamer with the world rules, real workers running the bundled stream worker. The
 * first of a kind is derived, the others take its result: each is what a derive of its own gives, byte for byte, and a
 * chunk is announced with all its sections or not at all. Counts and bytes only, never a time.
 */
import { BRICK_EDGE, createWorldStore, deriveSectionFromStore, encodeDerived, jobRadius, sectionsOfChunk, valueOf, VoxelStreamer, WORLD_RULES, type DeriveInput, type WorkerPool } from '@thirdlight/voxel';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiskRegions } from './stream-node';
import { dir, disks, grid, oracle, pool, RING, useStreamWorld } from './stream-fixture';

useStreamWorld();

const EDGE = 16;

/** The voxel a section's cells and those the rules look at round it all are, read cell by cell (null: they are not one). The streamer tells by whole bricks, so as far as those reach. */
function oneVoxel(sx: number, sy: number, sz: number): number | null {
  const reach = Math.ceil(jobRadius(WORLD_RULES) / BRICK_EDGE) * BRICK_EDGE;
  const v = { material: 0, role: 0, shape: 0, wetness: 0 };
  let value = -1;
  for (let x = sx * EDGE - reach; x < (sx + 1) * EDGE + reach; x++) for (let z = sz * EDGE - reach; z < (sz + 1) * EDGE + reach; z++) for (let y = sy * EDGE - reach; y < (sy + 1) * EDGE + reach; y++) {
    const here = valueOf(oracle.voxelAt(x, y, z, v));
    if (value === -1) value = here;
    else if (value !== here) return null;
  }
  return value;
}

describe('sections of one voxel through and round about', () => {
  it('only the first of a kind goes to a worker, and every other has its bytes', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const p = pool(4);
    /** The sections sent to be derived whole, each with the voxels whose first result was back by then. */
    const sent: Array<{ sx: number; sy: number; sz: number; back: ReadonlySet<number> }> = [];
    let back: ReadonlySet<number> = new Set();
    const submit = p.submit.bind(p);
    (p as { submit: WorkerPool['submit'] }).submit = ((job: Parameters<WorkerPool['submit']>[0]) => {
      const input = job.input as DeriveInput;
      if (job.kind === 'derive' && (input.level ?? 0) === 0 && input.sections !== undefined && input.parts === undefined) {
        const all = sectionsOfChunk(grid, s.sections, input.chunk.cx, input.chunk.cy, input.chunk.cz);
        const mine = [...input.sections.ids].map((id) => all[id]!);
        for (const { sx, sy, sz } of mine) sent.push({ sx, sy, sz, back });
        const outcome = submit(job);
        // The streamer has the result once its own turn at the answer is over.
        void outcome.then((o) => setImmediate(() => {
          if (o.status === 'done') back = new Set([...back, ...mine.map(({ sx, sy, sz }) => oneVoxel(sx, sy, sz)).filter((v) => v !== null)]);
        }));
        return outcome;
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
    const alike = sent.map((x) => ({ ...x, value: oneVoxel(x.sx, x.sy, x.sz) })).filter((x) => x.value !== null);
    process.stdout.write(`one value: ${sent.length} sections sent, ${alike.length} of them one voxel; ${s.counters.oneValueDerives} given another's result; ${compared} compared, ${announced} announcements\n`);
    expect(announced).toBeGreaterThan(20);
    expect(missing).toBe(0);
    expect(compared).toBeGreaterThan(s.counters.oneValueDerives);
    expect(s.counters.oneValueDerives).toBeGreaterThan(100);
    // Of the one-voxel sections only those sent before the first of their kind was back (how many goes by the workers' speed).
    expect(alike.length).toBeGreaterThan(0);
    expect(alike.filter((x) => x.back.has(x.value!))).toEqual([]);
  }, 120_000);
});
