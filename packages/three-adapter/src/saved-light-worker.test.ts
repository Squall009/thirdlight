/**
 * Saved lighting read by a worker: the same light as was saved and as the page reads itself, given over a little at a
 * time, and read all the same when the worker breaks or cannot be had.
 */
import { sha256Hex } from '@thirdlight/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { encodePng16 } from './png16';
import { packedProbeHalves } from './probe-pack-size';
import { createSavedLightReader, runSavedLightWorker, SAVED_LIGHT_PIECE_BYTES, SAVED_LIGHT_RECORDS } from './saved-light-worker';
import { SURFACE_PAGE_HALVES } from './saved-pages';
import { encodeSavedSurface, RING_HALVES, SURFACE_BAKE_FILE_WIDTH, savedSurfaceFiles, savedSurfaceFromFiles, type SavedProbeTile, type SavedSurfaceLight, type SavedSurfaceRead, type SavedTileRecord } from './surface-bake-file';
import type { CacheLight } from './surface-changes';
import type { MeshWorkerFactory } from './worker-port';
import { workerPair, type WorkerPair } from './worker-pair-fixture';

const ROW_BYTES = SURFACE_BAKE_FILE_WIDTH * 8;
/** Halves that differ from place to place and between arrays. */
const halves = (length: number, from: number): Uint16Array => Uint16Array.from({ length }, (_, i) => (from + (i % 251) * 7 + (i >> 9)) & 0xffff);

const tile = (i: number): SavedTileRecord => ({
  key: `prop-${i}/#${i % 3}`,
  digest: `digest ${i}`,
  level: i % 4,
  blocks: Array.from({ length: 1 + (i % 3) }, (_, b) => ({ page: b, x: i % 256, y: b * 16, side: 16 })),
  // Older files have no boxes.
  ...(i % 5 === 0 ? {} : { min: [i, 0.25, -1], max: [i + 1.5, 2, 1] }),
});
const probeTile = (i: number): SavedProbeTile => {
  const resolution: [number, number, number] = i % 7 === 0 ? [3, 2, 5] : [4, 4, 4];
  const probes = resolution[0] * resolution[1] * resolution[2];
  return { key: `brick ${i}`, min: [i, 0, 0.5], max: [i + 6, 6, 6.5], resolution, brick: i % 7 !== 0, validity: Float32Array.from({ length: probes }, (_, p) => (i + p) / 8), data: halves(packedProbeHalves(resolution), i) };
};
const LIGHTS = [{ id: 'lamp', kind: 'point' }] as unknown as CacheLight[];

/** An array of numbers as one short text, its kind and every byte in it (millions of numbers compared one by one take a test seconds). */
const told = (a: ArrayBufferView & { readonly length?: number }): string => `${a.constructor.name} ${a.length} ${sha256Hex(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))}`;
/** Saved light with its arrays told so. */
const light = (s: SavedSurfaceLight) => ({ ...s, texels: told(s.texels), probes: s.probes.map((p) => ({ ...p, validity: told(p.validity), data: told(p.data) })), ...(s.rings !== undefined ? { rings: s.rings.map((r) => ({ ...r, texels: told(r.texels) })) } : {}) });
const readAs = (r: SavedSurfaceRead) => (r.ok ? light(r.saved) : r.message);

/** A bake of `tiles` tiles and `probes` probe tiles. */
const bake = (tiles: number, probes: number, more: Partial<SavedSurfaceLight> = {}): SavedSurfaceLight => ({ level: 1, pages: 2, texels: halves(2 * SURFACE_PAGE_HALVES, 5), tiles: Array.from({ length: tiles }, (_, i) => tile(i)), probes: Array.from({ length: probes }, (_, i) => probeTile(i)), ...more });

/** A bake's bytes in files of so many rows each, the last with what is left. */
async function filesOfRows(saved: SavedSurfaceLight, rows: readonly number[]): Promise<Uint8Array[]> {
  const bytes = encodeSavedSurface(saved);
  const all = new Uint16Array((Math.ceil(bytes.length / ROW_BYTES) * ROW_BYTES) / 2);
  new Uint8Array(all.buffer).set(bytes);
  const total = (all.length * 2) / ROW_BYTES;
  const files: Uint8Array[] = [];
  let at = 0;
  for (const h of [...rows, total - rows.reduce((n, r) => n + r, 0)]) {
    files.push(await encodePng16(SURFACE_BAKE_FILE_WIDTH, h, all.subarray((at * ROW_BYTES) / 2, ((at + h) * ROW_BYTES) / 2)));
    at += h;
  }
  return files;
}

const pairs: WorkerPair[] = [];
afterEach(() => void pairs.splice(0).forEach((p) => p.port.terminate()));

/** Workers that serve saved lighting without waiting, one for each that is asked for; `pauses` counts how often one would have waited. */
function workers(on: (pair: WorkerPair) => void = () => undefined) {
  const w = { pauses: 0, made: 0, pair: null as WorkerPair | null };
  const make: MeshWorkerFactory = () => {
    w.made += 1;
    const pair: WorkerPair = workerPair((endpoint) =>
      runSavedLightWorker(endpoint, () => {
        w.pauses += 1;
        pair.sent.push({ from: 'worker', message: 'pause' });
        on(pair);
        return Promise.resolve();
      }),
    );
    pairs.push(pair);
    return (w.pair = pair).port;
  };
  return { ...w, make, now: w };
}
const kinds = (p: WorkerPair): string[] => p.sent.map(({ message }) => (message === 'pause' ? 'pause' : (message as { t: string }).t));

describe('saved lighting read by a worker', () => {
  it('is what was saved, to the last number, and what the page reads itself', async () => {
    const saved = bake(SAVED_LIGHT_RECORDS * 2 + 3, SAVED_LIGHT_RECORDS + 1, {
      lights: LIGHTS,
      rings: [
        { terrain: 'hills', first: 1, centres: [[1, 2], [3.5, -4]], texels: halves(2 * RING_HALVES, 40) },
        { terrain: 'far', first: 0, centres: [[0, 0]], texels: halves(RING_HALVES, 90) },
      ],
    });
    const files = await filesOfRows(saved, [3, 200]);
    const before = files.map(told);
    const w = workers();
    const reader = createSavedLightReader(w.make);
    const read = await reader.read(files);
    expect(readAs(read)).toEqual(light(saved));
    expect(readAs(await savedSurfaceFromFiles(files))).toEqual(light(saved));
    expect(readAs(await createSavedLightReader(() => null).read(files))).toEqual(light(saved));
    // The caller's files are still its own.
    expect(files.map(told)).toEqual(before);
    // Its arrays are all of the one file the worker handed over: keeping it keeps nothing twice.
    if (!read.ok) return;
    const { texels, probes, rings } = read.saved;
    expect(new Set([texels, ...probes.flatMap((p) => [p.data, p.validity]), ...rings!.map((r) => r.texels)].map((a) => a.buffer)).size).toBe(1);
    expect(texels.buffer.byteLength % ROW_BYTES).toBe(0);
    reader.dispose();
    expect(w.now.pair!.ended).toBe(true);
  });

  it('goes over a little at a time, with a pause before each message that costs the page something', async () => {
    // Bytes no compression makes smaller: files of several pieces.
    let n = 1;
    const noise = Uint16Array.from({ length: 5 * SURFACE_PAGE_HALVES }, () => (n = (n * 48271) % 2147483647) & 0xffff);
    const files = await filesOfRows(bake(SAVED_LIGHT_RECORDS + 1, SAVED_LIGHT_RECORDS * 2, { pages: 5, texels: noise }), [300]);
    const w = workers();
    const read = await createSavedLightReader(w.make).read(files);
    expect(read.ok && told(read.saved.texels)).toBe(told(noise));
    const { sent } = w.now.pair!;
    const pieces = sent.flatMap(({ message }) => ((message as { t?: string }).t === 'savedLightPiece' ? [message as { bytes: ArrayBuffer }] : []));
    const wanted = files.reduce((all, f) => all + Math.ceil(f.length / SAVED_LIGHT_PIECE_BYTES), 0);
    expect(wanted).toBeGreaterThan(3);
    expect(pieces.length).toBe(wanted);
    // Pieces and the file are handed over, not copied: whoever sent one has it no more.
    const buffers = sent.flatMap(({ message }) => Object.values(message as object).filter((v): v is ArrayBuffer => v instanceof ArrayBuffer));
    expect(buffers.map((b) => b.byteLength)).toEqual(new Array(wanted + 1).fill(0));
    const records = sent.flatMap(({ message }) => ((message as { t?: string }).t === 'savedLightRecords' ? [message as { tiles: unknown[]; probes: unknown[] }] : []));
    expect(records.map((r) => r.tiles.length + r.probes.length)).toEqual([SAVED_LIGHT_RECORDS, 1, SAVED_LIGHT_RECORDS, SAVED_LIGHT_RECORDS]);
    const order = kinds(w.now.pair!);
    order.forEach((k, i) => {
      if (k === 'savedLightMore' || k === 'savedLightRecords') expect(order[i - 1]).toBe('pause');
      // The page sends a piece only when it is asked for one.
      if (k === 'savedLightPiece') expect(order[i - 1]).toBe('savedLightMore');
    });
    expect(w.now.pauses).toBe(pieces.length + records.length);
  });

  it('is refused with the same words as on the page, and the next bake is read by the same worker', async () => {
    const good = await savedSurfaceFiles(encodeSavedSurface(bake(2, 1)));
    const noBake = await encodePng16(SURFACE_BAKE_FILE_WIDTH, 1, new Uint16Array(SURFACE_BAKE_FILE_WIDTH * 4));
    const bytes = encodeSavedSurface(bake(2, 1));
    const [short] = await savedSurfaceFiles(bytes.subarray(0, bytes.length - 3 * ROW_BYTES));
    // A header without the numbers it should have.
    const odd = await savedSurfaceFiles(encodeSavedSurface({ ...bake(0, 0), probes: [{ ...probeTile(1), resolution: ['x'] as never }] }));
    const w = workers();
    const reader = createSavedLightReader(w.make);
    const refused: [Uint8Array[], RegExp][] = [[[], /is not one/], [[new Uint8Array(80)], /could not be read/], [[noBake], /is not one/], [[await encodePng16(4, 4, new Uint16Array(64))], /another width/], [[short!], /cut short/], [odd, /cut short/]];
    for (const [files, why] of refused) {
      const page = await savedSurfaceFromFiles(files);
      expect(page.ok ? 'read' : page.message).toMatch(why);
      expect(await reader.read(files)).toEqual(page);
    }
    // A header the reader falls over: said too, not kept silent about.
    const small = encodeSavedSurface(bake(0, 0, { level: 10, pages: 0, texels: new Uint16Array(0) }));
    const torn = String.fromCharCode(...small).replace('"level":10', '"level":1').replace('"tiles":[]', '"tiles":[0]');
    const fallen = await savedSurfaceFiles(Uint8Array.from(torn, (c) => c.charCodeAt(0)));
    await expect(savedSurfaceFromFiles(fallen)).rejects.toThrow();
    const said = await reader.read(fallen);
    expect(said.ok ? '' : said.message).toMatch(/\w/);
    expect((await reader.read(good)).ok).toBe(true);
    expect([w.now.made, w.now.pair!.ended]).toEqual([1, false]);
  });

  it('of several bakes asked for at once is each its own, one after another', async () => {
    const bakes = [bake(3, 2), bake(1, 0, { level: 2 }), bake(0, 4, { level: 3, lights: LIGHTS })];
    const w = workers();
    const reader = createSavedLightReader(w.make);
    const reads = await Promise.all(bakes.map(async (b) => reader.read(await savedSurfaceFiles(encodeSavedSurface(b)))));
    expect(reads.map((r) => r.ok && r.saved.level).sort()).toEqual([1, 2, 3]);
    reads.forEach((r, i) => expect(readAs(r)).toEqual(light(bakes[i]!)));
    // The worker is given one only when it is done with the one before.
    expect(kinds(w.now.pair!).filter((k) => k === 'savedLight' || k === 'savedLightDone')).toEqual(['savedLight', 'savedLightDone', 'savedLight', 'savedLightDone', 'savedLight', 'savedLightDone']);
  });

  it('is read on the page when the worker breaks, wherever it is with it, and so are all that follow', async () => {
    const saved = bake(SAVED_LIGHT_RECORDS + 1, 2);
    const files = await savedSurfaceFiles(encodeSavedSurface(saved));
    // It breaks before it asks for the first piece, and before each of its three messages of records.
    for (const at of [1, 2, 3, 4]) {
      let pauses = 0;
      const w = workers((pair) => {
        pauses += 1;
        if (pauses === at) pair.fail('it broke');
      });
      const reader = createSavedLightReader(w.make);
      const both = await Promise.all([reader.read(files), reader.read(files)]);
      expect(both.map(readAs)).toEqual([light(saved), light(saved)]);
      expect(w.now.pair!.ended).toBe(true);
      expect(readAs(await reader.read(files))).toEqual(light(saved));
      expect(w.now.made).toBe(1);
    }
  });

  it('is not read any more once the page closed', async () => {
    const files = await savedSurfaceFiles(encodeSavedSurface(bake(1, 1)));
    const w = workers();
    const reader = createSavedLightReader(w.make);
    const reads = [reader.read(files), reader.read(files)];
    reader.dispose();
    expect((await Promise.all(reads)).map((r) => (r.ok ? 'read' : r.message))).toEqual(['the page closed', 'the page closed']);
    expect(w.now.pair!.ended).toBe(true);
  });
});
