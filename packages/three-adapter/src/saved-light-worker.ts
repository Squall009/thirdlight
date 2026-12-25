/**
 * Saved lighting read off the page's frame. A bake's files hold its pages and
 * probes in megabytes and its records in thousands: inflating them, setting
 * their bytes right and reading the header on the page would stop it for
 * several frames.
 *
 * The page gives the files to the worker a piece at a time (others may hold
 * the same bytes, so they are copied, and a copy of a whole file takes
 * milliseconds). The worker answers with the saved file's bytes, handed over,
 * and then with its records, some at a time (a page makes a message's objects
 * all at once when it takes it). Before each message that costs the page
 * something the worker waits a little, so that they fall into different
 * frames or at least between other work. One bake is read after another.
 *
 * Without a worker (none can be started, its script is not shipped, it broke)
 * the page reads the files itself: the same reader, the same answer.
 *
 * This module imports no three.js: the worker bundle stays small.
 */
import { probeTileIn, savedSurfaceBytes, savedSurfaceFromFiles, savedSurfaceIn, savedSurfaceLayout, type PlacedProbeTile, type SavedProbeTile, type SavedSurfaceLayout, type SavedSurfaceRead, type SavedTileRecord } from './surface-bake-file';
import type { MeshEndpoint, MeshWorkerFactory, MeshWorkerPort } from './worker-port';

/** Bytes of the files the page copies at once. */
export const SAVED_LIGHT_PIECE_BYTES = 1024 * 1024;
/** Records a message has at most. */
export const SAVED_LIGHT_RECORDS = 128;
/** What the worker waits between two messages (ms). */
const PAUSE_MS = 4;

/** Page to worker: a bake to be read, by the lengths of its files. The worker asks for their bytes. */
interface BakeJob {
  readonly t: 'savedLight';
  readonly lengths: readonly number[];
}
/** Page to worker: the next bytes of its files, handed over. */
interface BakePiece {
  readonly t: 'savedLightPiece';
  readonly bytes: ArrayBuffer;
}

/** Worker to page: the next piece is wanted. */
interface PieceWanted {
  readonly t: 'savedLightMore';
}
/** Worker to page: the saved file's bytes, handed over, and what its header says but for the records. */
interface BakeFile {
  readonly t: 'savedLightFile';
  readonly file: ArrayBuffer;
  readonly head: Omit<SavedSurfaceLayout, 'tiles' | 'probes'>;
}
/** Worker to page: its next records. */
interface BakeRecords {
  readonly t: 'savedLightRecords';
  readonly tiles: readonly SavedTileRecord[];
  readonly probes: readonly PlacedProbeTile[];
}
/** Worker to page: that was all of it, or why it cannot be read. */
interface BakeDone {
  readonly t: 'savedLightDone';
  readonly failed?: string;
}

const waitALittle = (): Promise<void> => new Promise((done) => setTimeout(done, PAUSE_MS));

/** Serve saved lighting on a worker's end of the channel (other jobs' messages are ignored); `pause` is waited for before what costs the page. */
export function runSavedLightWorker(endpoint: MeshEndpoint, pause: () => Promise<void> = waitALittle): void {
  let job: { readonly bytes: Uint8Array; readonly files: readonly Uint8Array[]; got: number } | null = null;
  const post = (m: PieceWanted | BakeFile | BakeRecords | BakeDone, handed?: ArrayBuffer): void => endpoint.post(m, handed === undefined ? undefined : [handed]);
  const answer = async (files: readonly Uint8Array[]): Promise<string | undefined> => {
    const read = await savedSurfaceBytes(files);
    if (!read.ok) return read.message;
    const { file } = read;
    const r = savedSurfaceLayout(new Uint8Array(file));
    if (!r.ok) return r.message;
    const { tiles, probes, ...head } = r.layout;
    post({ t: 'savedLightFile', file, head }, file);
    for (let at = 0; at < tiles.length; at += SAVED_LIGHT_RECORDS) {
      await pause();
      post({ t: 'savedLightRecords', tiles: tiles.slice(at, at + SAVED_LIGHT_RECORDS), probes: [] });
    }
    for (let at = 0; at < probes.length; at += SAVED_LIGHT_RECORDS) {
      await pause();
      post({ t: 'savedLightRecords', tiles: [], probes: probes.slice(at, at + SAVED_LIGHT_RECORDS) });
    }
    return undefined;
  };
  endpoint.listen((raw) => {
    const m = raw as Partial<BakeJob | BakePiece> | null;
    if (m?.t === 'savedLight') {
      const { lengths } = m as BakeJob;
      const bytes = new Uint8Array(lengths.reduce((n, l) => n + l, 0));
      let at = 0;
      job = { bytes, files: lengths.map((l) => bytes.subarray(at, (at += l))), got: 0 };
    } else if (m?.t === 'savedLightPiece' && job !== null) {
      const piece = new Uint8Array((m as BakePiece).bytes);
      job.bytes.set(piece, job.got);
      job.got += piece.length;
    } else return;
    if (job.got < job.bytes.length) {
      void pause().then(() => post({ t: 'savedLightMore' }));
      return;
    }
    const { files } = job;
    job = null;
    void answer(files)
      .catch((e: unknown) => (e instanceof Error ? e.message : String(e)))
      .then((failed) => post({ t: 'savedLightDone', ...(failed !== undefined ? { failed } : {}) }));
  });
}

/** What reads the bakes' files away from the page's frame. */
export interface SavedLightReader {
  /** The saved light in a bake's files, in order. They stay the caller's. */
  read(files: readonly Uint8Array[]): Promise<SavedSurfaceRead>;
  dispose(): void;
}

/** A bake asked for: what is yet to be sent of its files, and what came of its light. */
interface Asked {
  readonly files: readonly Uint8Array[];
  readonly pieces: Iterator<ArrayBuffer>;
  readonly answer: (r: SavedSurfaceRead | Promise<SavedSurfaceRead>) => void;
  came: BakeFile | null;
  readonly tiles: SavedTileRecord[];
  readonly probes: SavedProbeTile[];
}

/** The files' bytes in copies, each made when it is asked for. */
function* piecesOf(files: readonly Uint8Array[]): Generator<ArrayBuffer, undefined> {
  for (const f of files) for (let at = 0; at < f.length; at += SAVED_LIGHT_PIECE_BYTES) yield new Uint8Array(f.subarray(at, at + SAVED_LIGHT_PIECE_BYTES)).buffer;
  return undefined;
}

/** A reader on one worker of the view's worker script, started at the first bake (`make` absent, or null from it: on the page). */
export function createSavedLightReader(make?: MeshWorkerFactory): SavedLightReader {
  let port: MeshWorkerPort | null | undefined;
  let disposed = false;
  /** Those not read yet, the one in hand first. */
  const asked: Asked[] = [];
  const begin = (): void => {
    const [a] = asked;
    if (a !== undefined) port?.post({ t: 'savedLight', lengths: a.files.map((f) => f.length) } satisfies BakeJob);
  };
  const take = (raw: unknown): void => {
    const m = raw as Partial<PieceWanted | BakeFile | BakeRecords | BakeDone> | null;
    const [a] = asked;
    if (a === undefined) return;
    if (m?.t === 'savedLightMore') {
      const { value } = a.pieces.next();
      if (value !== undefined) port?.post({ t: 'savedLightPiece', bytes: value } satisfies BakePiece, [value]);
    } else if (m?.t === 'savedLightFile') a.came = m as BakeFile;
    else if (m?.t === 'savedLightRecords') {
      const { tiles, probes } = m as BakeRecords;
      a.tiles.push(...tiles);
      for (const p of probes) a.probes.push(probeTileIn(a.came!.file, p));
    } else if (m?.t === 'savedLightDone') {
      asked.shift();
      const { failed } = m as BakeDone;
      a.answer(failed !== undefined ? { ok: false, message: failed } : { ok: true, saved: savedSurfaceIn(a.came!.file, { ...a.came!.head, tiles: a.tiles }, a.probes) });
      begin();
    }
  };
  const stop = (): void => {
    port?.terminate();
    port = null;
    // What it did not finish is read here (a closed page reads nothing more).
    for (const a of asked.splice(0)) a.answer(disposed ? { ok: false, message: 'the page closed' } : savedSurfaceFromFiles(a.files));
  };
  const start = (): MeshWorkerPort | null => {
    if (port !== undefined) return port;
    port = make?.() ?? null;
    port?.listen(take);
    port?.onError(stop);
    return port;
  };
  return {
    read(files) {
      if (start() === null) return savedSurfaceFromFiles(files);
      return new Promise((answer) => {
        asked.push({ files, pieces: piecesOf(files), answer, came: null, tiles: [], probes: [] });
        if (asked.length === 1) begin();
      });
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
