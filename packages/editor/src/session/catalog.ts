/**
 * The editor's view of the project catalog at any size: the project index
 * paged from the backend (`queryIndex`) for lists, pickers and search, and
 * the records the editor needs read by id — asset summaries
 * (`queryAssets {ids}`), prefab definitions (`queryPrefabs {ids}`) and
 * resource records (`queryIndex {kind, ids, records: true}`). Nothing here
 * assumes the editor holds a whole list: what is not read yet is asked for,
 * in batches, and the caller is told when it arrived.
 *
 * `version` goes up whenever an applied change may have changed what the
 * index lists (anything but an edit of objects in a scene), so a list reads
 * its pages again; `loaded` counts arrivals of records read by id.
 *
 * Pure transport logic: the caller injects the query function (the session
 * client's authenticated command route). No DOM.
 */
import type { AssetSummary } from '@thirdlight/commands';
import { ASSET_QUERY_PAGE_MAX, INDEX_PAGE_MAX } from '@thirdlight/project-model/limits';
import type { PrefabDefinition, SpriteSheet } from '@thirdlight/project-model';

/** One index entry as a list shows it (no reference lists: `refs: false`). */
export interface IndexEntryView {
  readonly kind: string;
  readonly id: string;
  readonly path: string | null;
  readonly name: string;
  readonly labels: readonly string[];
  readonly address?: string;
}

/** What a list or picker asks the index for (every field optional: all entries). */
export interface IndexQuery {
  readonly kinds?: readonly string[];
  /** Every word of it is in the name, the id or the file. */
  readonly text?: string;
  readonly label?: string;
  readonly loadable?: boolean;
  /** Only the entries that name this id (what uses it). */
  readonly referencing?: string;
  /** Only entries with every one of these labels. */
  readonly labels?: readonly string[];
  /** Only the materials with every one of these badges (`materialBadges`). */
  readonly badges?: readonly string[];
  /** Only the parts of this rig (model assets whose `partFor` names it). */
  readonly partFor?: string;
  /** Only entries whose file is in this folder of the game folder (`""`: its top). */
  readonly folder?: string;
  /** With `folder`: its subfolders too. */
  readonly recursive?: boolean;
  /** The order (absent: kind, then id; `match`: the names closest to `text` first). */
  readonly sort?: 'name' | 'kind' | 'path' | 'match';
  readonly descending?: boolean;
}

/** One subfolder of a folder (the project window's tree). */
export interface FolderView {
  readonly path: string;
  readonly name: string;
  readonly hasFolders: boolean;
}

export interface IndexPage {
  readonly total: number;
  readonly entries: readonly IndexEntryView[];
}


/** Changes that edit the objects of a scene only: the index lists the same entries after them. */
const ENTITY_CHANGES: ReadonlySet<string> = new Set([
  'setTransform',
  'setComponent',
  'updateEntity',
  'createEntity',
  'deleteEntity',
  'moveEntities',
  'pasteEntities',
  'restoreSubtree',
  'instantiatePrefab',
  'applySurfacePreset',
  'setBehaviorProperties',
  'editBlocks',
]);

/** The kinds of resource whose records are read by id (a game holds many, or long ones); the others come whole with a full state. */
const RECORD_KINDS = ['dialogue', 'spritesheet'] as const;
type RecordKind = (typeof RECORD_KINDS)[number];

export type QueryFn = (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** Where the records of one kind that were read by id are kept. */
interface RecordStore<T> {
  /** The ids held. */
  ids(): readonly string[];
  has(id: string): boolean;
  /** Take in records read. */
  put(records: readonly T[]): void;
  /** Let go of the ones the project no longer has. */
  drop(ids: readonly string[]): void;
}

/** What the backend answered for some ids: each record under its id, and the ids that name nothing. */
interface ReadRecords<T> {
  records: readonly (readonly [id: string, record: T])[];
  missing: readonly string[];
}

/**
 * One kind of record read by id: ids asked for in the same task go out
 * together, a page at a time; an id being read is not asked for twice; an id
 * the backend does not know is remembered until the index changes. After a
 * full state all of them are read again, and what is held stays until its
 * new record is here.
 */
class ByIdReader<T> {
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly absent = new Set<string>();
  /** Held from before the last full state and not read again yet. */
  private outdated = new Set<string>();
  /** Goes up with every full state: tells an answer asked for before it from one asked for since. */
  private era = 0;
  private queued = new Set<string>();
  private flush: Promise<void> | null = null;

  constructor(
    private readonly store: RecordStore<T>,
    private readonly read: (ids: string[]) => Promise<ReadRecords<T>>,
    private readonly arrived: () => void,
    private readonly pageSize: number,
  ) {}

  /** Read the ids not held as they are now; resolves when every one arrived or is known not to exist. */
  ensure(ids: Iterable<string>): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const id of ids) {
      if (id === '' || this.current(id) || this.absent.has(id)) continue;
      const running = this.inFlight.get(id);
      if (running !== undefined) {
        waits.push(running);
        continue;
      }
      this.queued.add(id);
    }
    if (this.queued.size > 0) {
      this.flush ??= Promise.resolve().then(() => this.send());
      waits.push(this.flush);
    }
    return waits.length === 0 ? Promise.resolve() : Promise.all(waits).then(() => undefined);
  }

  /** Whether the backend said there is no such record (since the index last changed). */
  isAbsent(id: string): boolean {
    return this.absent.has(id);
  }

  /** Forget which ids were missing (the index changed: one may exist now). */
  reset(): void {
    this.absent.clear();
  }

  /** Read again everything held or being read: a full state may follow changes none of it has. */
  again(): void {
    const asked = [...this.inFlight.keys()];
    this.era += 1;
    this.inFlight.clear();
    this.absent.clear();
    this.outdated = new Set(this.store.ids());
    void this.ensure([...this.outdated, ...asked]);
  }

  /** Held, and read since the last full state. */
  private current(id: string): boolean {
    return this.store.has(id) && !this.outdated.has(id);
  }

  private async send(): Promise<void> {
    const ids = [...this.queued];
    this.queued = new Set();
    this.flush = null;
    const { era } = this;
    const pages: string[][] = [];
    for (let i = 0; i < ids.length; i += this.pageSize) pages.push(ids.slice(i, i + this.pageSize));
    let any = false;
    await Promise.all(
      pages.map((page) => {
        const p = this.read(page).then(
          (r) => {
            any = this.take(r, era) || any;
          },
          () => undefined,
        );
        const done = p.finally(() => {
          for (const id of page) if (this.inFlight.get(id) === done) this.inFlight.delete(id);
        });
        for (const id of page) this.inFlight.set(id, done);
        return done;
      }),
    );
    // Records arrived, or ids turned out to name none: views waiting on them draw again.
    if (any) this.arrived();
  }

  /** Take in an answer; false: it brought nothing. */
  private take(r: ReadRecords<T>, era: number): boolean {
    if (era !== this.era) {
      // Asked for before the last full state: shown until the ids' new records are here, never in place of one.
      const wanted = r.records.filter(([id]) => !this.current(id));
      this.store.put(wanted.map(([, record]) => record));
      for (const [id] of wanted) this.outdated.add(id);
      return wanted.length > 0;
    }
    this.store.put(r.records.map(([, record]) => record));
    for (const [id] of r.records) this.outdated.delete(id);
    for (const id of r.missing) this.absent.add(id);
    this.store.drop(r.missing.filter((id) => this.outdated.delete(id)));
    return r.records.length > 0 || r.missing.length > 0;
  }
}

export interface CatalogStores {
  readonly assets: RecordStore<AssetSummary>;
  readonly prefabs: RecordStore<PrefabDefinition> & { getDefinition(id: string): PrefabDefinition | undefined };
  /** Resource records read by id (conversations, sprite sheets), each kind's on their own. */
  readonly resources: { ids(kind: string): readonly string[]; get(kind: string, id: string): object | undefined; put(kind: string, records: readonly Record<string, unknown>[]): void; drop(kind: string, ids: readonly string[]): void };
}

export class Catalog {
  private versionValue = 0;
  private loadedValue = 0;
  private readonly listeners = new Set<() => void>();
  private readonly assetReader: ByIdReader<AssetSummary>;
  private readonly prefabReader: ByIdReader<PrefabDefinition>;
  private readonly resourceReaders = new Map<string, ByIdReader<Record<string, unknown>>>();

  constructor(
    private readonly query: QueryFn,
    private readonly stores: CatalogStores,
  ) {
    const notify = (): void => {
      this.loadedValue += 1;
      this.emit();
    };
    this.assetReader = new ByIdReader(
      stores.assets,
      async (ids) => {
        const r = await query('queryAssets', { ids, includeVersions: true, limit: ASSET_QUERY_PAGE_MAX });
        if (r['ok'] !== true) return { records: [], missing: [] };
        return { records: ((r['assets'] as AssetSummary[] | undefined) ?? []).map((a) => [a.assetId, a] as const), missing: (r['missing'] as string[] | undefined) ?? [] };
      },
      notify,
      ASSET_QUERY_PAGE_MAX,
    );
    this.prefabReader = new ByIdReader(
      stores.prefabs,
      async (ids) => {
        const r = await query('queryPrefabs', { ids, includeEntities: true, limit: ASSET_QUERY_PAGE_MAX });
        if (r['ok'] !== true) return { records: [], missing: [] };
        return { records: ((r['prefabs'] as PrefabDefinition[] | undefined) ?? []).map((d) => [d.prefabId, d] as const), missing: (r['missing'] as string[] | undefined) ?? [] };
      },
      notify,
      ASSET_QUERY_PAGE_MAX,
    );
    this.notify = notify;
  }

  private readonly notify: () => void;

  /** Goes up when what the index lists may have changed (lists read their pages again). */
  get version(): number {
    return this.versionValue;
  }

  /** Goes up when records read by id arrived (views that were waiting for one draw again). */
  get loaded(): number {
    return this.loadedValue;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }

  /** Records read earlier were changed by an applied change (an asset's options): views that show them draw again. */
  recordsChanged(): void {
    this.notify();
  }

  /** An applied change: a change other than an edit of scene objects may change what the index lists. */
  changed(changeType: string): void {
    if (ENTITY_CHANGES.has(changeType)) return;
    this.invalidate();
  }

  /** The index may list other things now: lists read their pages again. */
  invalidate(): void {
    this.versionValue += 1;
    this.assetReader.reset();
    this.prefabReader.reset();
    for (const r of this.resourceReaders.values()) r.reset();
    this.emit();
  }

  /**
   * Everything may have changed (a full state): lists read their pages again,
   * and every record read by id is read again. What is held stays until its
   * new record is here, so a view that shows one never goes blank meanwhile.
   */
  readAgain(): void {
    this.assetReader.again();
    this.prefabReader.again();
    for (const kind of RECORD_KINDS) this.resourceReader(kind).again();
    this.invalidate();
  }

  /** One page of the index (entries without their reference lists). */
  async page(q: IndexQuery, offset: number, limit: number): Promise<IndexPage> {
    const args: Record<string, unknown> = { refs: false, offset, limit: Math.max(1, Math.min(INDEX_PAGE_MAX, limit)) };
    if (q.kinds !== undefined && q.kinds.length > 0) args['kinds'] = [...q.kinds];
    if (q.text !== undefined && q.text.trim() !== '') args['text'] = q.text.trim();
    if (q.label !== undefined) args['label'] = q.label;
    if (q.loadable !== undefined) args['loadable'] = q.loadable;
    if (q.referencing !== undefined) args['referencing'] = q.referencing;
    if (q.labels !== undefined && q.labels.length > 0) args['labels'] = [...q.labels];
    if (q.badges !== undefined && q.badges.length > 0) args['badges'] = [...q.badges];
    if (q.partFor !== undefined) args['partFor'] = q.partFor;
    if (q.folder !== undefined) args['folder'] = q.folder;
    if (q.recursive === true) args['recursive'] = true;
    if (q.sort !== undefined) args['sort'] = q.sort;
    if (q.descending === true) args['descending'] = true;
    const r = await this.query('queryIndex', args);
    if (r['ok'] !== true) throw new Error(String((r['error'] as { message?: string } | undefined)?.message ?? 'the index could not be read'));
    return { total: Number(r['total'] ?? 0), entries: (r['entries'] as IndexEntryView[] | undefined) ?? [] };
  }

  /** Every entry a query matches, a page at a time (for a set a view needs whole, e.g. what uses one model). */
  async all(q: IndexQuery): Promise<IndexEntryView[]> {
    const out: IndexEntryView[] = [];
    for (;;) {
      const page = await this.page(q, out.length, INDEX_PAGE_MAX);
      out.push(...page.entries);
      if (page.entries.length === 0 || out.length >= page.total) return out;
    }
  }

  /** Where an entry is among a query's (its place in the query's order), or null when the query does not have it. */
  async placeOf(q: IndexQuery, kind: string, id: string): Promise<number | null> {
    for (let from = 0; ; ) {
      const page = await this.page(q, from, INDEX_PAGE_MAX);
      const at = page.entries.findIndex((e) => e.kind === kind && e.id === id);
      if (at >= 0) return from + at;
      from += page.entries.length;
      if (page.entries.length === 0 || from >= page.total) return null;
    }
  }

  /** The subfolders of a folder of the game folder (`""`: its top), as they are now. */
  async folders(folder: string): Promise<FolderView[]> {
    const r = await this.query('queryIndex', { folder, folders: true, refs: false, limit: 1 });
    if (r['ok'] !== true) throw new Error(String((r['error'] as { message?: string } | undefined)?.message ?? 'the folders could not be read'));
    return (r['folders'] as FolderView[] | undefined) ?? [];
  }

  /** The index entries of these ids (names for values a picker shows, whatever page they are on). */
  async entries(ids: readonly string[], kinds?: readonly string[]): Promise<IndexEntryView[]> {
    const out: IndexEntryView[] = [];
    for (let i = 0; i < ids.length; i += INDEX_PAGE_MAX) {
      const args: Record<string, unknown> = { refs: false, ids: ids.slice(i, i + INDEX_PAGE_MAX), limit: INDEX_PAGE_MAX };
      if (kinds !== undefined && kinds.length > 0) args['kinds'] = [...kinds];
      const r = await this.query('queryIndex', args);
      if (r['ok'] === true) out.push(...((r['entries'] as IndexEntryView[] | undefined) ?? []));
    }
    return out;
  }

  /**
   * Which of these ids the index has (of these kinds). Unlike `entries` it
   * throws when a page cannot be read: a caller choosing a new id must never
   * take a used one for free.
   */
  async taken(ids: readonly string[], kinds?: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += INDEX_PAGE_MAX) {
      const args: Record<string, unknown> = { refs: false, ids: ids.slice(i, i + INDEX_PAGE_MAX), limit: INDEX_PAGE_MAX };
      if (kinds !== undefined && kinds.length > 0) args['kinds'] = [...kinds];
      const r = await this.query('queryIndex', args);
      if (r['ok'] !== true) throw new Error(String((r['error'] as { message?: string } | undefined)?.message ?? 'the index could not be read'));
      for (const e of (r['entries'] as IndexEntryView[] | undefined) ?? []) out.add(e.id);
    }
    return out;
  }

  private readonly firsts = new Map<string, { version: number; id: string | null | 'reading' }>();

  /**
   * The first index entry of these kinds (a starting choice for a new
   * reference), when it has been read since the index last changed; the
   * first ask reads it and the caller is told when it arrived.
   */
  firstOf(kinds: readonly string[]): string | undefined {
    const key = [...kinds].sort().join(',');
    const have = this.firsts.get(key);
    if (have !== undefined && have.version === this.versionValue) return have.id === null || have.id === 'reading' ? undefined : have.id;
    const version = this.versionValue;
    this.firsts.set(key, { version, id: 'reading' });
    void this.page({ kinds }, 0, 1).then(
      (r) => {
        this.firsts.set(key, { version, id: r.entries[0]?.id ?? null });
        this.notify();
      },
      () => this.firsts.delete(key),
    );
    return undefined;
  }

  /** Asset summaries by id (resolves when they arrived; unknown ids are skipped). */
  ensureAssets(ids: Iterable<string>): Promise<void> {
    return this.assetReader.ensure(ids);
  }

  /** Whether the backend said there is no asset with this id (since the index last changed). */
  assetAbsent(assetId: string): boolean {
    return this.assetReader.isAbsent(assetId);
  }

  /** Whether the backend said there is no resource of this kind with this id (since the index last changed). */
  resourceAbsent(kind: string, id: string): boolean {
    return this.resourceReaders.get(kind)?.isAbsent(id) === true;
  }

  /** A sprite sheet read so far (undefined: not read yet, or none). */
  spriteSheet(sheetId: string): SpriteSheet | undefined {
    return this.stores.resources.get('spritesheet', sheetId) as SpriteSheet | undefined;
  }

  /** Prefab definitions by id. */
  ensurePrefabs(ids: Iterable<string>): Promise<void> {
    return this.prefabReader.ensure(ids);
  }

  /** A prefab definition read so far (undefined: not read yet, or none). */
  prefab(prefabId: string): PrefabDefinition | undefined {
    return this.stores.prefabs.getDefinition(prefabId);
  }

  /** Resource records of one kind by id (`queryIndex {kind, ids, records: true}`). */
  ensureResources(kind: RecordKind, ids: Iterable<string>): Promise<void> {
    return this.resourceReader(kind).ensure(ids);
  }

  private resourceReader(kind: RecordKind): ByIdReader<Record<string, unknown>> {
    let reader = this.resourceReaders.get(kind);
    if (reader === undefined) {
      const { resources } = this.stores;
      reader = new ByIdReader<Record<string, unknown>>(
        { ids: () => resources.ids(kind), has: (id) => resources.get(kind, id) !== undefined, put: (records) => resources.put(kind, records), drop: (ids) => resources.drop(kind, ids) },
        async (page) => {
          const r = await this.query('queryIndex', { kind, ids: page, records: true, refs: false, limit: INDEX_PAGE_MAX });
          if (r['ok'] !== true) return { records: [], missing: [] };
          const entries = (r['entries'] as { id: string; record?: Record<string, unknown> }[] | undefined) ?? [];
          const found = new Set(entries.map((e) => e.id));
          return { records: entries.flatMap((e) => (e.record !== undefined ? [[e.id, e.record] as const] : [])), missing: page.filter((id) => !found.has(id)) };
        },
        this.notify,
        INDEX_PAGE_MAX,
      );
      this.resourceReaders.set(kind, reader);
    }
    return reader;
  }
}
