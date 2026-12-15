/**
 * A streaming derive cut by its estimate at real boundaries: the hilly test world as region files on disk, a streamer
 * with the world rules and a kit binding its ground materials, real workers running the bundled stream worker. Every
 * derive job is looked at as it is sent (its chunk, sections, lane, distance and the estimate of its sections from the
 * payload it carries). Counts and bytes only, never a time.
 */
import {
  chunkKey,
  chunkOfKey,
  createWorldStore,
  cutByCost,
  deriveFromStore,
  encodeShader,
  JOB_COST_UNITS,
  jobRadius,
  sectionCostUnits,
  sectionsOfChunk,
  VoxelStreamer,
  WORLD_RULES,
  buildPieceTable,
  type DeriveInput,
  type WorkerPool,
} from '@thirdlight/voxel';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { instanceList, triangleList } from './mesh-compare';
import { DiskRegions } from './stream-node';
import { disks, dir, grid, oracle, pool, RING, useStreamWorld } from './stream-fixture';
import { fullTestKit } from './test-kits';
import { MAT } from './world-kit';

useStreamWorld();

interface SentJob {
  readonly ids: readonly number[];
  readonly units: number;
  /** The estimate of every section of the chunk, read from this job's payload. */
  readonly costs: readonly number[];
  readonly lane: string;
  readonly distance: number;
  /** Jobs sent in one synchronous run (one update's request) share it: a chunk's jobs of one send. */
  readonly batch: number;
}

let batch = 0;
let batchOpen = false;

/** Records every level-0 derive job a pool is sent (per chunk key), its estimate read before the payload moves. */
function watch(p: WorkerPool, table: Parameters<typeof sectionCostUnits>[3]): Map<number, SentJob[]> {
  const sent = new Map<number, SentJob[]>();
  const submit = p.submit.bind(p);
  (p as { submit: WorkerPool['submit'] }).submit = ((job: Parameters<WorkerPool['submit']>[0]) => {
    const input = job.input as DeriveInput;
    if (job.kind === 'derive' && (input.level ?? 0) === 0 && input.sections !== undefined && input.parts === undefined) {
      if (!batchOpen) {
        batch++;
        batchOpen = true;
        queueMicrotask(() => (batchOpen = false));
      }
      const costs = sectionCostUnits(input.payload, grid.edge, input.sections.edge, table);
      const key = chunkKey(grid, input.chunk.cx, input.chunk.cy, input.chunk.cz);
      const list = sent.get(key) ?? [];
      list.push({ ids: input.sections.ids.slice(), units: input.sections.ids.reduce((s, id) => s + costs[id]!, 0), costs, lane: job.lane, distance: job.distance, batch });
      sent.set(key, list);
    }
    return submit(job);
  }) as WorkerPool['submit'];
  return sent;
}

describe('a streaming derive cut into section jobs by its estimate', () => {
  it('dense kitted chunks go as the fewest jobs under the line, plain ones as one; each swaps in whole and draws as the whole-chunk derive', async () => {
    const table = buildPieceTable([fullTestKit('ground', [MAT.grass, MAT.soil, MAT.rock], 2)], WORLD_RULES, 0).table;
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const p = pool(4);
    const sent = watch(p, table);
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: p, ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: 16, pieces: table, mips: [], detailHeld: true });
    const n = 32 / 16;
    // At every chunk announcement (a batch draws it): each section its jobs named so far has a result.
    let announced = 0;
    let missing = 0;
    s.on((e) => {
      if (e.type !== 'chunk') return;
      const jobs = sent.get(chunkKey(grid, e.cx, e.cy, e.cz)) ?? [];
      if (jobs.length < 2) return;
      announced++;
      const named = new Set(jobs.flatMap((j) => j.ids));
      for (const [id, sec] of sectionsOfChunk(grid, s.sections, e.cx, e.cy, e.cz).entries()) if (named.has(id) && s.derivedOf(sec.sx, sec.sy, sec.sz, true) === null) missing++;
    });
    // The ring lands with level 0 held back (as at speed), so each chunk's sections are all derivable when level 0 is
    // let go (as when the focus stops): the whole-chunk sends a fast arrival makes, and the cut they get.
    s.setFocus(0, 40, 0);
    await s.settle();
    expect(sent.size).toBe(0);
    (s as unknown as { plan: { detailPinned: boolean } }).plan.detailPinned = false;
    s.update();
    await s.settle();

    let cut = 0;
    let plain = 0;
    let jobsOfCuts = 0;
    let sectionsOfCuts = 0;
    for (const [key, jobs] of sent) {
      // No job's estimate over the line, unless it is one section (the smallest unit).
      for (const j of jobs) if (j.ids.length > 1) expect(j.units, `chunk ${key}`).toBeLessThanOrEqual(JOB_COST_UNITS);
      // Each send of the chunk (its load, then its sections again as neighbours land: one update's jobs).
      for (const b of new Set(jobs.map((j) => j.batch))) {
        const send = jobs.filter((j) => j.batch === b);
        const named = send.flatMap((j) => j.ids);
        const total = send.reduce((t, j) => t + j.units, 0);
        // The group keeps its chunk's lane and distance.
        expect(new Set(send.map((j) => `${j.lane}:${j.distance}`)).size, `chunk ${key}`).toBe(1);
        expect(send[0]!.lane).not.toBe('edit');
        if (send.length === 1) {
          // Sent as one job: its estimate fits the line (or it is one section).
          if (named.length > 1) expect(total, `chunk ${key}`).toBeLessThanOrEqual(JOB_COST_UNITS);
          if (named.length === n ** 3) plain++;
          continue;
        }
        // Cut: as many jobs as the fewest that fit (the cut of its sections' estimates), at least the bound.
        expect(total).toBeGreaterThan(JOB_COST_UNITS);
        expect(send.length, `chunk ${key}`).toBe(cutByCost(named.map((id) => send[0]!.costs[id]!)).length);
        expect(send.length, `chunk ${key}`).toBeGreaterThanOrEqual(Math.ceil(total / JOB_COST_UNITS));
        // The sections with no surface ride along with the others: never a job of their own beside them.
        if (named.some((id) => send[0]!.costs[id]! < JOB_COST_UNITS)) expect(send.some((j) => j.ids.length > 1), `chunk ${key}`).toBe(true);
        cut++;
        jobsOfCuts += send.length;
        sectionsOfCuts += named.length;
      }
    }
    // One payload copy and one apron a job: a cut chunk crosses as many times as its jobs, never once a section.
    process.stdout.write(`derive cut: ${cut} chunks cut into ${jobsOfCuts} jobs (${sectionsOfCuts} sections; payload and apron copies ${jobsOfCuts}), ${plain} sent whole; counters cut ${s.counters.cutDerives}/${s.counters.cutJobs}\n`);
    expect(cut).toBeGreaterThan(5);
    expect(plain).toBeGreaterThan(5);
    expect(jobsOfCuts).toBeLessThan(sectionsOfCuts);
    expect(s.counters.cutDerives).toBeGreaterThanOrEqual(cut);
    expect(s.counters.cutJobs).toBeGreaterThanOrEqual(jobsOfCuts);
    expect(announced).toBeGreaterThan(0);
    expect(missing).toBe(0);

    // Every cut chunk with all its neighbours resident draws as the whole chunk derived in this thread with the kit.
    let compared = 0;
    for (const key of sent.keys()) {
      const jobs = sent.get(key)!;
      if (jobs.length < 2) continue;
      const { cx, cy, cz } = chunkOfKey(grid, key);
      let known = true;
      for (let dx = -1; dx <= 1 && known; dx++) for (let dy = -1; dy <= 1 && known; dy++) for (let dz = -1; dz <= 1 && known; dz++) known = s.isResident(cx + dx, cy + dy, cz + dz);
      if (!known) continue;
      const joined = s.joinedChunk(cx, cy, cz);
      const whole = deriveFromStore(oracle, cx, cy, cz, WORLD_RULES, undefined, table);
      const at = `chunk (${cx}, ${cy}, ${cz})`;
      expect(joined, at).not.toBeNull();
      expect(triangleList(joined!.ground), at).toEqual(triangleList(whole.ground));
      expect(triangleList(joined!.base), at).toEqual(triangleList(whole.base));
      expect(instanceList(joined!.instances), at).toEqual(instanceList(whole.instances));
      expect(Buffer.from(encodeShader(joined!.shader)).equals(Buffer.from(encodeShader(whole.shader))), `${at} shader grid`).toBe(true);
      compared++;
    }
    expect(compared).toBeGreaterThan(3);
  }, 120_000);
});
