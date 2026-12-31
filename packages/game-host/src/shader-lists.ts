/**
 * Where an exported page's lists of GPU programs come from (three-adapter's program-list.ts compiles them): the file
 * the export ships beside index.html, and what this player's machine met beyond it, kept in the browser for the
 * page's next start. The levels its textures reached are kept beside them.
 *
 * What the machine keeps is let go once the shipped file or the game's build is another: another engine build writes
 * other programs, and the next start meets what is still lacking.
 */
import { mergeProgramLists, programListOf, type ProgramListDoc, type ProgramListPort, type ReachedLevels, type SceneAdapter } from '@thirdlight/three-adapter';

const DATABASE = 'thirdlight-shaders';
const STORE = 'lists';
/** How many parts a game's list may be in before a start makes them one again. */
const PARTS_MAX = 8;

interface Kept {
  readonly of: string;
  readonly list: ProgramListDoc;
}

/** The machine's own store (absent parts: a browser that keeps nothing, and the list is what is shipped). */
export interface KeptLists {
  get(game: string): Promise<unknown>;
  put(game: string, value: unknown): Promise<void>;
}

export function browserKeptLists(): KeptLists | null {
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (idb === undefined || idb === null) return null;
  const settled = <T>(r: IDBRequest<T>): Promise<T> => new Promise((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error ?? new Error('IndexedDB refused'));
  });
  let db: Promise<IDBDatabase> | null = null;
  const store = async (mode: IDBTransactionMode): Promise<IDBObjectStore> => {
    if (db === null) {
      const open = idb.open(DATABASE, 1);
      open.onupgradeneeded = () => void open.result.createObjectStore(STORE);
      db = settled(open);
    }
    return (await db).transaction(STORE, mode).objectStore(STORE);
  };
  return {
    get: async (game) => settled((await store('readonly')).get(game)),
    put: async (game, value) => void (await settled((await store('readwrite')).put(value, game))),
  };
}

/** A shipped list file's list and engine (null: not one). */
export async function readShaderListFile(bytes: ArrayBuffer): Promise<{ engine: string; list: ProgramListDoc } | null> {
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  const doc = JSON.parse(text) as { engine?: unknown };
  const list = programListOf(doc);
  return list === null ? null : { engine: typeof doc.engine === 'string' ? doc.engine : '', list };
}

export interface PageShaderLists {
  /** Reads the shipped file. */
  readonly file: () => Promise<ArrayBuffer>;
  /** The game (its saves' name) and its build. */
  readonly game: string;
  readonly build: string;
  readonly kept?: KeptLists | null;
}

export function pageShaderLists(o: PageShaderLists): ProgramListPort {
  const kept = o.kept === undefined ? browserKeptLists() : o.kept;
  // In parts, each under a key of its own (the first under the game's): what is met while the game goes on is written
  // alone, for all of it again would be a long picture.
  const part = (n: number): string => (n === 0 ? o.game : `${o.game}|${n}`);
  /** The build the parts are of, and where the next one goes (known once read). */
  let of = '';
  let next = 0;
  // Nothing is lost that a next run would not meet again.
  const put = (list: ProgramListDoc): void => void kept?.put(part(next++), { of, list } satisfies Kept).catch(() => undefined);
  return {
    async read() {
      const shipped = await o.file().then(readShaderListFile).catch(() => null);
      if (shipped === null) console.warn('[thirdlight] the list of this game\'s shaders is missing or not one: only what this machine met is compiled ahead');
      of = `${o.build}|${shipped?.engine ?? ''}`;
      const mine: ProgramListDoc[] = [];
      for (next = 0; ; next += 1) {
        const had = (await kept?.get(part(next)).catch(() => undefined)) as Kept | undefined;
        const list = had?.of === of ? programListOf(had.list) : null;
        if (list === null) break;
        mine.push(list);
      }
      if (mine.length > PARTS_MAX) {
        // One part again: those after it hold nothing it lacks, and are written over.
        next = 0;
        put(mergeProgramLists(mine));
      }
      return [shipped?.list ?? null, ...mine].filter((l) => l !== null);
    },
    keep: put,
  };
}

/**
 * The levels a game's textures reached: those its file says (`textures.json`, recorded by playing it), and those of this
 * machine, kept for the next start (texture-streaming.ts reads them ahead).
 */
export function pageTextureLevels(game: string, file: () => Promise<ArrayBuffer>, kept: KeptLists | null = browserKeptLists()): ReachedLevels {
  const key = `${game}|textures`;
  const add = (to: Map<string, number>, had: unknown): void => {
    if (typeof had !== 'object' || had === null) return;
    for (const [id, level] of Object.entries(had)) if (Number.isInteger(level) && level >= 0) to.set(id, Math.min(level as number, to.get(id) ?? Infinity));
  };
  const read = async (): Promise<ReadonlyMap<string, number>> => {
    const levels = new Map<string, number>();
    const [shipped, mine] = await Promise.all([
      file().then((b) => (JSON.parse(new TextDecoder().decode(b)) as { levels?: unknown }).levels).catch(() => null),
      kept?.get(key).catch(() => null),
    ]);
    add(levels, shipped);
    add(levels, mine);
    return levels;
  };
  let had: Promise<ReadonlyMap<string, number>> | null = null;
  return {
    read: () => (had ??= read()),
    keep: (levels) => void kept?.put(key, Object.fromEntries(levels)).catch(() => undefined),
  };
}

/** How many textures are opened ahead at once: the page's own loads go between. */
const OPENED_AT_ONCE = 8;

/**
 * Opens the textures `levels` names and holds them until the answer is called: a streamed one is a few kilobytes then,
 * and its larger levels come while there is room for them, before the first object that wears it.
 */
export function holdReachedTextures(levels: Pick<ReachedLevels, 'read'>, adapter: Pick<SceneAdapter, 'holdAssets'>): () => void {
  const holds: { release(): void }[] = [];
  let over = false;
  void (async () => {
    const ids = [...(await levels.read()).keys()];
    for (let i = 0; i < ids.length && !over; i += OPENED_AT_ONCE) {
      const hold = adapter.holdAssets?.([], ids.slice(i, i + OPENED_AT_ONCE));
      if (hold === undefined) return;
      holds.push(hold);
      await hold.ready;
    }
  })().catch(() => undefined);
  return () => {
    over = true;
    for (const h of holds.splice(0)) h.release();
  };
}
