/**
 * Play hears the edits made while it runs, against a real backend over HTTP: a play's world opened through Play's
 * own ports under the play's locator (its routes, real decode workers), streamed, then edited by the command route;
 * the change crosses the editor's and the play's bridge ends (their validators) to the ports, which read exactly the
 * chunks it names again. The streamed chunks are of one revision before and after; a save taken while the change is
 * being read again names the files' bases as they are then; a change of a world the play does not stream is never
 * sent; the large plants are read by tile under the locator.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import type { VoxelsChangedPayload } from '@thirdlight/protocol';
import { hexToBytes } from '@thirdlight/shared';
import { baseChunkHash, canonicalEditCommand, chunkGrid, chunkKey, createWorldStore, VoxelStreamer, type ChunkCoord, type ChunkSource } from '@thirdlight/voxel';
import { RegionWorld, readVoxelWorldManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Bridge } from '../../../packages/editor/src/preview/bridge';
import { playVoxelPlantTiles, playVoxelPorts } from '../../../packages/editor/src/preview/voxel-ports';
import { residentInBox } from '../../../packages/editor/src/voxel-world/range-world';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { bundleWorker, REPO } from '../../../tools/voxel-bench/stream-node';

const ORIGIN = 'http://127.0.0.1:8523';
const PREVIEW = 'http://127.0.0.1:8524';
const TOKEN = 'play-edits-token';
const PROJECT = 'playedits';
const WORLD_IDS = { ground: '2a3b4c5d6e7f80918273645546372819', other: '3b4c5d6e7f8091a28273645546372810' } as const;
const PLAY = `play-${'a'.repeat(32)}`;
const grid = chunkGrid(32);

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let workerFile = '';
let locator = '';
const workers: NodeWorker[] = [];

const auth = { authorization: `Bearer ${TOKEN}` };
const worldDir = (world: string): string => join(backend._test.service.projectDir(PROJECT)!, 'voxels', world);

/** A stroke through the command route; its answer is what the editor's feed carries (`voxelsChanged`). */
async function dig(world: string, x: number, z: number): Promise<VoxelsChangedPayload> {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world, command: { v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: [x, -1, z], mode: 'dig', smooth: false } } }),
  });
  const a = (await r.json()) as Record<string, unknown>;
  expect(r.status, JSON.stringify(a).slice(0, 400)).toBe(200);
  // The fields the backend's channel puts in `voxelsChanged` (ws-events makeVoxelsChanged).
  return { op: 'editVoxels', world, before: a['before'] as number, revision: a['revision'] as number, chunks: a['chunks'] as VoxelsChangedPayload['chunks'], box: a['box'] as VoxelsChangedPayload['box'], parts: a['parts'] as number, materialSwaps: (a['materialSwaps'] ?? []) as number[], files: a['files'] as VoxelsChangedPayload['files'], ...(a['plantTiles'] !== undefined ? { plantTiles: a['plantTiles'] as VoxelsChangedPayload['plantTiles'] } : {}), requestId: null, origin: null };
}

/** The world grid's cells as its files hold them now. */
async function onDisk(world: keyof typeof WORLD_IDS): Promise<RegionWorld['store']> {
  const m = readVoxelWorldManifest(worldDir(world));
  return (await RegionWorld.open(join(worldDir(world), 'grid-0'), { grid, worldId: hexToBytes(WORLD_IDS[world]), layout: 'stacked', footprint: 512 }, m.regions)).world.store;
}

const hashOf = (store: { encodeChunk(cx: number, cy: number, cz: number): Uint8Array | null }, c: ChunkCoord): string => Buffer.from(baseChunkHash(grid, store.encodeChunk(c.cx, c.cy, c.cz))).toString('hex');
const keyOf = (c: ChunkCoord | readonly number[]): string => (Array.isArray(c) ? c.join(',') : `${(c as ChunkCoord).cx},${(c as ChunkCoord).cy},${(c as ChunkCoord).cz}`);

/** A chunk source that records every chunk it is asked to read (`hook.read`: called as a read is asked, before it is answered). */
function recording(src: ChunkSource): { source: ChunkSource; reads: ChunkCoord[]; hook: { read: (() => void) | null } } {
  const reads: ChunkCoord[] = [];
  const hook: { read: (() => void) | null } = { read: null };
  const source = new Proxy(src, {
    get(t, k) {
      if (k === 'read')
        return (list: readonly ChunkCoord[]) => {
          reads.push(...list.map((c) => ({ cx: c.cx, cy: c.cy, cz: c.cz })));
          const answer = t.read(list);
          hook.read?.();
          return answer;
        };
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  return { source, reads, hook };
}

const until = async (ok: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 2000 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!ok()) throw new Error(`never: ${what}`);
};

/** The editor's and the play's bridge ends, posting to each other (each checks what it sends and receives). */
function bridges(): { editor: Bridge; preview: Bridge; sent: unknown[] } {
  const sent: unknown[] = [];
  const editor: Bridge = new Bridge({ direction: 'editor', expectedOrigin: PREVIEW, targetOrigin: PREVIEW, post: (data) => (sent.push(data), preview.handleMessage({ origin: ORIGIN, source: 'editor', data })), isTrustedSource: () => true });
  const preview: Bridge = new Bridge({ direction: 'preview', expectedOrigin: ORIGIN, targetOrigin: ORIGIN, post: (data) => editor.handleMessage({ origin: PREVIEW, source: 'preview', data }), isTrustedSource: () => true });
  return { editor, preview, sent };
}

beforeAll(async () => {
  workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `play-edits-worker-${process.pid}.mjs`));
  // Play's pools start module workers by URL; here each is a worker thread running the same job handlers.
  vi.stubGlobal(
    'Worker',
    class {
      private readonly w = new NodeWorker(workerFile);
      constructor() {
        workers.push(this.w);
      }
      postMessage(m: unknown, t: Transferable[]): void {
        this.w.postMessage(m, t as never);
      }
      addEventListener(type: string, l: (ev: unknown) => void): void {
        if (type === 'message') this.w.on('message', (data) => l({ data }));
        else this.w.on('error', (e) => l(e));
      }
      terminate(): void {
        void this.w.terminate();
      }
    },
  );
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-play-edits-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: PREVIEW, authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Play edits').ok).toBe(true);
  for (const world of ['ground', 'other'] as const) {
    const s = createWorldStore(grid);
    flatGround(s, -96, 96, -96, 96, 6, 0);
    writeVoxelWorld(worldDir(world), { worldId: WORLD_IDS[world], edge: 32, layout: 'stacked', footprint: 512 }, s);
  }
  // A play whose scenes name `ground` only: its locator serves that world and no other.
  const published = backend._test.playContent.publish({ playSessionId: PLAY, projectId: PROJECT, revision: 0, snapshotId: 'snap', buildId: 'd'.repeat(64), contentDigest: 'e'.repeat(64), manifestBytes: new Uint8Array(0), artifacts: [], voxelWorlds: ['ground'] });
  expect(published.ok).toBe(true);
  locator = `http://127.0.0.1:${backend.portPreview}/play-content/${published.ok ? published.contentId : ''}/voxels/`;
}, 120_000);

afterAll(async () => {
  for (const w of workers) await w.terminate();
  vi.unstubAllGlobals();
  await teardown();
  rmSync(root, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
}, 60_000);

describe('Play hears the edits made while it runs', () => {
  it("reads exactly a change's chunks again, holds one revision before and after, and saves against the files as they are", async () => {
    const { editor, preview, sent } = bridges();
    const streams: string[][] = [];
    const ports = playVoxelPorts(locator, 'voxel-worker.js', (worlds) => {
      streams.push([...worlds]);
      preview.sendVoxelStreams(PLAY, worlds);
    });
    preview.on('tl.voxels.changed', (m) => ports.changed((m as { change: Parameters<typeof ports.changed>[0] }).change));

    const conn = await ports.open('ground');
    // Streamed from the moment it began to open.
    expect(streams).toEqual([['ground']]);
    const { source, reads, hook } = recording(conn.source);
    const streamer = new VoxelStreamer({ store: createWorldStore(grid), source, pool: conn.pool, ring: { loadRadius: 256, unloadRadius: 320, loadHeight: 96, unloadHeight: 128, nearRadius: 128 }, budgetBytes: 256 * 1024 * 1024, dependencyRadius: 2, derive: false });
    // The chunks it holds (air ones too), from its events.
    const residentMap = new Map<number, ChunkCoord>();
    streamer.on((e) => {
      if (e.type === 'loaded') residentMap.set(chunkKey(grid, e.cx, e.cy, e.cz), { cx: e.cx, cy: e.cy, cz: e.cz });
      else if (e.type === 'unloaded') residentMap.delete(chunkKey(grid, e.cx, e.cy, e.cz));
    });
    conn.present!(streamer, 32);
    streamer.setFocus(0, -2, 0);
    await streamer.settle();
    const held = [...residentMap.values()];
    // The ground's 36 chunks and the air round them.
    expect(held.filter((c) => streamer.store.encodeChunk(c.cx, c.cy, c.cz) !== null).length).toBe(36);
    // Before: every chunk streamed is the files' at revision 0.
    let disk = await onDisk('ground');
    for (const c of held) expect(hashOf(streamer.store, c), keyOf(c)).toBe(hashOf(disk, c));

    // A game's own edit in the chunk the editor will change (the overlay, never the base).
    const game = streamer.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [1, -2, 1], max: [2, -1, 2], mode: 'dig' }));
    expect(game.cells).toBeGreaterThan(0);

    // The editor's stroke: the feed's change crosses both bridge ends to the ports.
    const change = await dig('ground', 3, 3);
    expect(change.revision).toBe(1);
    disk = await onDisk('ground');
    const before = reads.length;
    const gameChunk = { cx: 0, cy: -1, cz: 0 };
    // A save asked the moment the change's chunks are asked for again (their old content still held): its bases are
    // the files' now, not the chunks held.
    let saving: ReturnType<VoxelStreamer['saveChunks']> | null = null;
    let heldThen = '';
    let refreshed: string[] = [];
    hook.read = () => {
      hook.read = null;
      refreshed = reads.slice(before).map(keyOf);
      heldThen = hashOf(streamer.store, gameChunk);
      saving = streamer.saveChunks();
    };
    expect(editor.sendVoxelsChanged(change)).toBe(true);
    await until(() => saving !== null, 'the change read');
    const changed = change.chunks.map(([cx, cy, cz]) => ({ cx, cy, cz }));
    expect(changed.map(keyOf)).toContain(keyOf(gameChunk));
    expect(heldThen).not.toBe(hashOf(disk, gameChunk));
    const save = await saving!;
    const entry = save.find((e) => e.cx === 0 && e.cy === -1 && e.cz === 0);
    expect(entry).toBeDefined();
    expect(Buffer.from(entry!.base).toString('hex')).toBe(hashOf(disk, gameChunk));

    await streamer.settle();
    // Exactly the named chunks (those streamed) were read again, once each; the save read its one chunk's base, no more.
    const heldKeys = new Set(held.map(keyOf));
    expect(refreshed.sort()).toEqual(changed.map(keyOf).filter((k) => heldKeys.has(k)).sort());
    expect(reads.slice(before + refreshed.length).map(keyOf)).toEqual([keyOf(gameChunk)]);
    // After: every chunk streamed is the files' at revision 1, the changed and the untouched alike.
    for (const c of held) expect(hashOf(streamer.store, c), keyOf(c)).toBe(hashOf(disk, c));
    const after = await streamer.saveChunks();
    expect(Buffer.from(after.find((e) => e.cx === 0 && e.cy === -1 && e.cz === 0)!.base).toString('hex')).toBe(hashOf(disk, gameChunk));

    // A world the play does not stream: its change is never sent.
    const elsewhere = await dig('other', 3, 3);
    const posted = sent.length;
    expect(editor.sendVoxelsChanged(elsewhere)).toBe(false);
    expect(sent.length).toBe(posted);
    // A change that would pass the bridge's bound travels as the world and its revision: the play reads it again whole.
    const huge = { ...(await dig('ground', -20, -20)), chunks: Array.from({ length: 6000 }, (_, i) => [i, -1, 0] as const) };
    const again = reads.length;
    expect(editor.sendVoxelsChanged(huge)).toBe(true);
    expect((sent.at(-1) as { change: Record<string, unknown> }).change).toEqual({ world: 'ground', revision: 2, whole: true });
    await until(() => reads.length >= again + held.length, 'the world read again');
    await streamer.settle();
    disk = await onDisk('ground');
    for (const c of held) expect(hashOf(streamer.store, c), keyOf(c)).toBe(hashOf(disk, c));

    // A change that names a box to read again and no chunks (as a heightmap import's does) crosses the bridge as it is,
    // never as `whole`; the play reads again exactly the chunks it holds in the box, once each.
    const stroke = await dig('ground', 40, 40);
    const boxed: VoxelsChangedPayload = { ...stroke, chunks: [], reread: 'box' };
    const inBox = residentInBox(held, boxed.box, grid).map(keyOf).sort();
    expect(inBox.length).toBeGreaterThan(0);
    expect(inBox.length).toBeLessThan(held.length);
    const boxReads = reads.length;
    expect(editor.sendVoxelsChanged(boxed)).toBe(true);
    expect((sent.at(-1) as { change: Record<string, unknown> }).change).toMatchObject({ world: 'ground', revision: stroke.revision, chunks: [], reread: 'box' });
    await until(() => reads.length >= boxReads + inBox.length, 'the box read again');
    await streamer.settle();
    expect(reads.slice(boxReads).map(keyOf).sort()).toEqual(inBox);
    disk = await onDisk('ground');
    for (const c of held) expect(hashOf(streamer.store, c), keyOf(c)).toBe(hashOf(disk, c));

    // Its far cache was asked for at the open: let that read end before the world goes.
    await conn.far!.index();
    // Closed: no longer streamed, so its changes stop.
    conn.close!();
    expect(streams.at(-1)).toEqual([]);
    expect(editor.sendVoxelsChanged(await dig('ground', 10, 10))).toBe(false);
    conn.pool.close();
  }, 120_000);

  it("reads a world's large plants by tile under the play's locator", async () => {
    const read = playVoxelPlantTiles(locator);
    const tiles = await read('ground', [[0, 0], [-1, 0]]);
    expect(tiles.map((t) => t.tile)).toEqual([[0, 0], [-1, 0]]);
    for (const t of tiles) expect(t.plants).toEqual([]);
    // The locator serves the play's worlds alone.
    await expect(read('other', [[0, 0]])).rejects.toThrow('no scene of this play names that voxel world');
  });
});
