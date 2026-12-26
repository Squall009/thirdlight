/**
 * A world while the long job of an import or a new landscape writes it: the
 * world is closed to every reader until the job is done (another world
 * answers meanwhile), a job that stops part way (its picture unreadable from
 * some row on, its thread gone after the last file) leaves the folder byte
 * for byte as it was, and a project is only let go of once its landscape is
 * written. Real workspace service, real worlds, the real jobs run here, their
 * pictures made in memory; the threads they run on in a backend are
 * landscape-threads.test.ts's.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { sha256HexNative } from './digest';
import type { HeightmapOpen } from './heightmap-source';
import { IMPORT_UNDO_SEGMENTS } from './heightmap-import';
import { landscapeJobsHere, type LandscapeJobs } from './landscape-jobs';
import { openWorkspaceService } from './service';
import { UndoTimeline } from './undo-timeline';
import { VoxelWorlds, writeVoxelWorld } from './voxel-worlds';
import type { StageInspector } from './index';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const stubInspector: StageInspector = () => {
  throw new Error('not used');
};
const P = 'game';
const PIXELS = 60;
/** Hills of 23 … 37 m over the corner four of the world's tiles share. */
const PICTURE = { image: 'hills.r16', metresPerPixel: 1, heights: { metresPerUnit: 0.01, offset: 0 }, origin: [-30, -30], material: 1 };
let n = 0;
const rid = (): string => `req-${(0x5a70000 + ++n).toString(16).padStart(32, '0')}`;

/** What a test does round every job: before it starts, and once its files are written. */
interface Around {
  readonly before?: () => Promise<void>;
  readonly after?: () => void;
}

/** The picture's row from which the write finds it unreadable, and who is told as it does. */
interface FailRow {
  at: number;
  told?: () => void;
}

/** A project with two worlds of flat stone, and its line. */
function setUp(around: Around, failRow: FailRow = { at: Infinity }): { worlds: VoxelWorlds; line: UndoTimeline; projectDir: string; command: (op: string, args: Record<string, unknown>) => ReturnType<UndoTimeline['voxelCommand']> } {
  const base = mkdtempSync(join(tmpdir(), 'tl-landscape-jobs-'));
  roots.push(base);
  mkdirSync(join(base, 'data'), { recursive: true });
  const service = openWorkspaceService({ root: join(base, 'data'), assetInspector: stubInspector });
  expect(service.createProjectInFolder(join(base, 'game'), P, 'Game').ok).toBe(true);
  const projectDir = service.projectDir(P)!;
  const read = service.readCapturedV3(P);
  if (!read.ok) throw new Error(read.error.message);
  const stone = { materialId: 'stone', name: 'Stone', shader: 'standard', params: {}, textures: {}, voxel: { id: PICTURE.material, use: 'terrain' } };
  const set = service.runCommand({ op: 'setMaterial', projectId: P, expectedRevision: read.read.revision, requestId: rid(), origin: { kind: 'mcp', clientId: 'vitest' }, args: { material: stone } });
  expect(set.ok, JSON.stringify(set)).toBe(true);
  // The picture's file: a heightmap layer keeps its digest.
  writeFileSync(join(service.gameDir(P)!, 'hills.r16'), 'hills');
  for (const name of ['w', 'x']) {
    const s = createWorldStore(chunkGrid(32));
    for (let x = -40; x < 40; x++) for (let z = -40; z < 40; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 1, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
    writeVoxelWorld(join(projectDir, 'voxels', name), { worldId: `c0112233445566778899aabbccddee${name === 'w' ? 'f0' : 'f1'}`, edge: 32, layout: 'stacked', footprint: 512 }, s);
  }
  let reads = 0;
  const open: HeightmapOpen = () => {
    reads = 0;
    return Promise.resolve({
      format: 'test',
      width: PIXELS,
      height: PIXELS,
      unitMax: 65535,
      noData: null,
      windowed: true,
      rows: (y0, count) => {
        // The first reading of a row is the height range's; the write reads the rows of one tile row after another.
        if (reads >= PIXELS && y0 + count > failRow.at) {
          failRow.told?.();
          return Promise.reject(new Error('the picture could not be read on'));
        }
        reads += count;
        const out = new Float64Array(count * PIXELS);
        for (let j = 0; j < count; j++) for (let i = 0; i < PIXELS; i++) out[j * PIXELS + i] = 3000 + 700 * Math.sin(i / 7) * Math.cos((y0 + j) / 9);
        return Promise.resolve(out);
      },
      close: () => Promise.resolve(),
    });
  };
  const worlds = new VoxelWorlds({ projectDir: (id) => (id === P ? projectDir : null) });
  const real = landscapeJobsHere(open);
  const jobs: LandscapeJobs = {
    run: (job, input) =>
      Promise.resolve(around.before?.())
        .then(() => real.run(job, input))
        .then((r) => {
          around.after?.();
          return r;
        }),
  };
  const line = new UndoTimeline(service, worlds, undefined, open, jobs);
  return { worlds, line, projectDir, command: (op, args) => line.voxelCommand(P, { op, projectId: P, requestId: rid(), args }) };
}

/** Every file under a folder with the digest of its bytes. */
function filesOf(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) Object.assign(out, filesOf(path, `${rel}${name}/`));
    else out[`${rel}${name}`] = sha256HexNative(readFileSync(path));
  }
  return out;
}

/** Jobs held before they start until `go`. */
function gated(): { before: () => Promise<void>; asked: Promise<void>; go: () => void } {
  let go!: () => void;
  const gate = new Promise<void>((ok) => (go = ok));
  let ask!: () => void;
  const asked = new Promise<void>((ok) => (ask = ok));
  return { before: () => (ask(), gate), asked, go };
}

/** Whether a promise has settled, once everything that could settle it without `go` had its turn. */
async function settledYet(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  const mark = (): void => void (done = true);
  p.then(mark, mark);
  for (let i = 0; i < 20; i++) await new Promise((next) => setImmediate(next));
  return done;
}

describe('a world while a landscape job writes it', () => {
  it('is closed to its readers until the import is written; another world answers meanwhile, and its project is let go of after it', async () => {
    const gate = gated();
    const { worlds, line, command } = setUp({ before: gate.before });
    // Open before the import: the world is let go of first, and read again after it.
    const listed = async (): Promise<[number, number] | null> => {
      const r = await worlds.info(P, 'w');
      return r.ok ? [r.manifest.revision, r.manifest.regions.length] : null;
    };
    const before = await listed();
    expect(before![0]).toBe(0);
    const importing = command('importHeightmap', { world: 'w', ...PICTURE });
    // (A refused import asks for no job: its answer says why.)
    await Promise.race([gate.asked, importing]);
    const read = listed();
    const written = line.landscapesWritten(P);
    expect((await worlds.info(P, 'x')).ok).toBe(true);
    await line.landscapesWritten('another');
    expect([await settledYet(read), await settledYet(written), await settledYet(importing)]).toEqual([false, false, false]);
    gate.go();
    const done = await importing;
    expect(done.ok, JSON.stringify(done)).toBe(true);
    await written;
    const after = await read;
    expect([after![0], after![1] > before![1]]).toEqual([1, true]);
  }, 60_000);

  it('is as it was, byte for byte, whatever stops an import part way, and takes the import when asked again', async () => {
    const failRow: FailRow = { at: Infinity };
    let stop = false;
    /** The world's files as the failure found them. */
    let found: Record<string, string> = {};
    const { worlds, line, projectDir, command } = setUp({
      // Its thread gone with every file written, its answer lost.
      after: () => {
        if (!stop) return;
        found = filesOf(dir);
        throw new Error('its thread stopped');
      },
    }, failRow);
    const step = async (op: 'undo' | 'redo'): Promise<boolean> => {
      const s = await line.step(P, op, { op, projectId: P, requestId: rid(), args: {} });
      return 'result' in s && s.result.ok;
    };
    const dir = join(projectDir, 'voxels', 'w');
    failRow.told = () => (found = filesOf(dir));
    const kept = join(projectDir, ...IMPORT_UNDO_SEGMENTS);
    const was = filesOf(dir);
    const steps = line.depths(P);
    const fails = [
      { set: () => (failRow.at = 40), why: 'the picture could not be read on' },
      { set: () => ((failRow.at = Infinity), (stop = true)), why: 'its thread stopped' },
    ];
    for (const { set, why } of fails) {
      set();
      const r = await command('importHeightmap', { world: 'w', ...PICTURE });
      expect(r.ok === false && [r.error.code, r.error.message.includes(why)]).toEqual(['write_failed', true]);
      // Part of the import was there, over the old ground, and none of it is now.
      expect(found['grid-0/r.-1.0.-1.vxr'] !== was['grid-0/r.-1.0.-1.vxr'] && Object.keys(found).length > Object.keys(was).length).toBe(true);
      expect(filesOf(dir)).toEqual(was);
      expect(filesOf(kept)).toEqual({});
      const read = await worlds.info(P, 'w');
      expect(read.ok && read.manifest.revision).toBe(0);
      expect(line.depths(P)).toEqual(steps);
    }
    stop = false;
    expect((await command('importHeightmap', { world: 'w', ...PICTURE })).ok).toBe(true);
    const made = filesOf(join(dir, 'grid-0'));
    expect(made).not.toEqual(filesOf(join(projectDir, 'voxels', 'x', 'grid-0')));
    expect(await step('undo')).toBe(true);
    const grids = Object.fromEntries(Object.entries(was).flatMap(([name, digest]) => (name.startsWith('grid-0/') ? [[name.slice('grid-0/'.length), digest]] : [])));
    expect(filesOf(join(dir, 'grid-0'))).toEqual(grids);
    expect(await step('redo')).toBe(true);
    expect(filesOf(join(dir, 'grid-0'))).toEqual(made);
  }, 60_000);

  it('leaves no folder of a new landscape that stopped part way, and its name free', async () => {
    const failRow = { at: 40 };
    const { projectDir, command } = setUp({}, failRow);
    const args = { world: 'new', start: { kind: 'heightmap', ...PICTURE } };
    const r = await command('createVoxelWorld', args);
    expect(r.ok === false && [r.error.code, r.error.message.includes('could not be read on')]).toEqual(['write_failed', true]);
    expect(readdirSync(join(projectDir, 'voxels')).sort()).toEqual(['w', 'x']);
    failRow.at = Infinity;
    expect((await command('createVoxelWorld', args)).ok).toBe(true);
  }, 60_000);
});
