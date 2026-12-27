/**
 * The adapter following the runtime's scene set: scenes realized when they
 * load and released when they unload, a scene list an editing host replaced
 * in place realized again only where its documents changed, the objects kept
 * loaded and the spawned prefab copies (`ctx.spawn` / `ctx.destroy`).
 *
 * Making an object is a twentieth to a tenth of a millisecond of the page, so
 * a scene of two thousand made in one frame stops the picture for several.
 * While frames present (`realizeMs`), a scene that joins the ones loaded comes
 * a few objects a frame, in its list's order (parents before children), each
 * drawn once its programs are there (first-draws.ts); one that leaves goes the
 * same way, its lights at once. A scene that takes another's place is another
 * picture: all of it is made in one frame, and shown when its programs are
 * built. The first scenes of a further picture (somebody joined a game whose
 * others go on) hold no frame up either: they come a few objects a frame, and
 * the picture is shown once all of them are there.
 *
 * Kept apart from the adapter so scene loading is followed in one place.
 */
import { frameArbiter } from '@thirdlight/shared';

import type { AdapterEntities, EntityDoc } from './adapter-entities';
import type { SceneRuntime } from './adapter-types';
import { modelRefsOf } from './entity-refs';
import type { LightmapSet } from './lightmaps';
import type { ModelsRealization } from './models';
import type { ScenePreparations } from './scene-preparation';
import { paintOnlyChange } from './vertex-paint-update';
import { partsOnlyChange } from './part-writes';

type SceneRec = { ids: Set<string>; list: readonly unknown[] };
type SceneSet = NonNullable<ReturnType<NonNullable<SceneRuntime['sceneSet']>>>;

/** A scene on its way into the picture: its list, and how much of it is realized. */
interface Coming {
  readonly sceneId: string;
  readonly rec: SceneRec;
  readonly entities: readonly EntityDoc[];
  at: number;
}

/** Objects realized or let go between two looks at the clock. */
const SLICE_OBJECTS = 4;

/** Something asked once of an object (an effect played on it, a decal stuck to it), or of a play by its handle. */
interface Asked {
  readonly op: string;
  readonly entityId: string | null;
  readonly handle: number;
}

/** What scripts ask once of objects that are not there yet, kept in order until they are. */
export class WaitingRequests<T extends Asked> {
  private kept: T[] = [];

  /** @param comes whether an object is on its way ({@link AdapterScenes.comes}). */
  constructor(private readonly comes: (entityId: string) => boolean) {}

  /** What can be done now: what waited and need not any more, then `asked` but for what waits from now on. */
  ready(asked: readonly T[]): readonly T[] {
    const waits = (r: T, kept: readonly T[]): boolean => (r.entityId !== null && this.comes(r.entityId)) || (r.handle > 0 && kept.some((k) => k.handle === r.handle));
    if (this.kept.length === 0 && !asked.some((r) => waits(r, []))) return asked;
    const out: T[] = [];
    let kept: T[] = [];
    for (const r of [...this.kept, ...asked]) {
      // A new run: everything asked before is off.
      if (r.entityId === null && r.handle === 0 && r.op !== 'play' && r.op !== 'spawn') kept = [];
      if (waits(r, kept)) kept.push(r);
      else out.push(r);
    }
    this.kept = kept;
    return out;
  }
}

/** What following the scene set reaches in the rest of the adapter. */
export interface AdapterScenesHost {
  readonly runtime: SceneRuntime;
  readonly entities: AdapterEntities;
  realization(): ModelsRealization | null;
  lightmaps(): LightmapSet | null;
  /** An entity's look override is forgotten (it is released or realized again). */
  forgetLook(entityId: string): void;
  readonly preparations: ScenePreparations;
  /** Another scene is in the picture's place: its programs are built before the next present. */
  requestPrecompile(): void;
  /** Something came into the scene: its draws wait for their programs, or the next present does. */
  arrived(): void;
  /**
   * How long (ms) this frame may take to realize what comes and to let go what leaves (0: nothing of it now; Infinity:
   * all of it at once, before the first picture and wherever nothing can wait).
   */
  realizeMs(): number;
  /** This is a further picture of a game whose others go on: even its first scenes come as their frames have time for it. */
  joins(): boolean;
  /** The loaded scenes' lights are picked again. */
  selectLights(): void;
  /** These entities' lights go out now (the entities may go later). */
  releaseLights(ids: Iterable<string>): void;
  /** The probe tiles follow these scenes. */
  followProbes(sceneIds: Iterable<string>): void;
  readonly vertexPaint: boolean;
  /** The snapshot's own scene (a host without a scene set draws it). */
  readonly ownScene: string | undefined;
  /**
   * Keep what the loaded scenes' instance sets built past the build keep until the returned release (`node-builds.ts`
   * `pinBuilds`); asked again each time a scene is let go, after the last pin is released. Absent: nothing pinned.
   */
  pinBuilds?(): () => void;
}

export class AdapterScenes {
  /** Scenes realized so far (the start scenes came with the snapshot): their entities, and the list they came in. */
  private readonly realized = new Map<string, SceneRec>();
  /** The scene set revision followed (-1: realize it again at the next sync). */
  realizedRevision = -1;
  /** The last one that is realized whole. */
  private wholeRevision = -1;
  /** The scene set revision the last presented frame drew. */
  presentedRevision = -1;
  /** The scenes realized since the last drawn frame (for `onFrameDrawn`). */
  readonly frameRealized: string[] = [];
  /** The realized spawned entities: id → the runtime's (frozen) entity object. */
  private readonly spawned = new Map<string, unknown>();
  /** Bumped when what was realized is to stand where the runtime has it now (its documents say where it began). */
  placed = 0;
  /** The realized lights are others than when they were last picked. */
  private lightsStale = false;
  /** The scenes on their way in, and the ids of theirs that are not realized yet. */
  private readonly coming: Coming[] = [];
  private readonly comingIds = new Set<string>();
  /** The entities of scenes gone that are still in the picture, children before parents, and how many of them went. */
  private leaving: string[] = [];
  private left = 0;
  private readonly leavingIds = new Set<string>();
  /** Lets go of the builds pinned since the last scene was let go. */
  private unpin: () => void;

  constructor(private readonly host: AdapterScenesHost) {
    this.unpin = host.pinBuilds?.() ?? (() => undefined);
    const set = host.runtime.sceneSet?.();
    if (set !== undefined) {
      // A batch counts as realized when the snapshot brought its entities (the others are realized at the first sync).
      for (const b of set.batches) if (b.entities.every((e) => host.entities.docs.has(e.id))) this.realized.set(b.sceneId, { ids: new Set(b.entities.map((e) => e.id)), list: b.entities });
      // Batches the snapshot did not bring are realized at the first sync.
      if (this.realized.size === set.batches.length) this.realizedRevision = this.wholeRevision = set.revision;
    }
  }

  /** Whether `id` is of a scene on its way and not there yet: what is asked of it waits for it. */
  readonly comes = (id: string): boolean => this.comingIds.has(id);

  /** The loaded scenes, those still on their way too. */
  get ids(): Iterable<string> {
    return this.realized.keys();
  }

  /** Whether every loaded scene is realized: nothing of one is still on its way. */
  get whole(): boolean {
    return this.coming.length === 0;
  }

  /** Whether only a part of what comes or leaves did in the last sync (more in the next one). */
  get underway(): boolean {
    return this.coming.length > 0 || this.leaving.length > 0;
  }

  /** A frame was presented: it drew the scene set as far as it was realized whole. */
  presented(): void {
    this.presentedRevision = this.wholeRevision;
  }

  /** The load rank of an entity's scene (higher: loaded later; -1: in none). */
  readonly rankOf = (id: string): number => {
    let i = 0;
    for (const rec of this.realized.values()) {
      if (rec.ids.has(id)) return i;
      i += 1;
    }
    return -1;
  };

  /** The probe tiles follow the realized scenes (a host without a scene set draws its snapshot's scene). */
  followProbes(): void {
    const own = this.host.ownScene;
    const coming = new Set(this.coming.map((c) => c.sceneId));
    this.host.followProbes(this.realized.size > 0 ? [...this.realized.keys()].filter((id) => !coming.has(id)) : own !== undefined ? [own] : []);
  }

  /** Release some of a scene's entities, children before parents (reverse document order of `order`). */
  private releaseIds(ids: ReadonlySet<string>, order: readonly string[]): void {
    for (const id of ids) this.host.lightmaps()?.release(id);
    this.host.realization()?.removeEntities(ids);
    for (const id of ids) this.host.forgetLook(id);
    for (const id of [...order].reverse()) if (ids.has(id)) this.host.entities.release(id);
  }

  /** The runtime's scene set as realized now (a change since the last sync), and what is on its way a frame further. */
  sync(): void {
    const set = this.host.runtime.sceneSet?.();
    if (set !== undefined && set.revision !== this.realizedRevision) this.follow(set);
    if (this.underway) this.advance(this.host.realizeMs());
    if (this.coming.length === 0) this.wholeRevision = this.realizedRevision;
    if (!this.lightsStale) return;
    this.lightsStale = false;
    this.host.selectLights();
    this.followProbes();
  }

  private follow(set: SceneSet): void {
    // Everything realized is made again (new bakes): as another scene in the picture's place.
    const again = this.realizedRevision < 0;
    this.realizedRevision = set.revision;
    this.placed += 1;
    const removed = this.unloadGone(set);
    const edited = this.releaseEdited(set);
    // The lights follow the scene set; a scene on its way is lit by its own once it is there.
    if (this.realizeEdited(edited) || edited.removed || removed) this.lightsStale = true;
    if (this.takeNew(set)) {
      if (removed || (again && !this.host.joins())) {
        this.host.requestPrecompile();
        this.advance(Infinity);
      } else this.host.arrived();
    }
    this.syncSpawned((set as { spawned?: readonly unknown[] }).spawned ?? []);
  }

  /** What is on its way for `ms` more: what comes, then what leaves. */
  private advance(ms: number): void {
    const t0 = performance.now();
    const n = ms === Infinity ? Infinity : SLICE_OBJECTS;
    let took = 0;
    while (took < ms && (this.coming.length > 0 || this.leaving.length > 0)) {
      const c = this.coming[0];
      if (c === undefined) this.letGo(n);
      else {
        this.realizeOf(c, c.entities.slice(c.at, c.at + n));
        if (c.at >= c.entities.length) this.arrivedWhole(c);
      }
      took = performance.now() - t0;
    }
    if (took > 0 && ms !== Infinity) frameArbiter.took('sceneRealize', took);
  }

  /** All of a scene on its way is realized. */
  private arrivedWhole(c: Coming): void {
    this.forgetComing(c.sceneId);
    // Its entities hold what the preparation held.
    this.host.preparations.realized(c.sceneId);
    this.frameRealized.push(c.sceneId);
    this.lightsStale = true;
    this.placed += 1;
  }

  /** Realize `entities` of a scene (of one on its way: the next ones of its list). */
  private realizeOf(of: { readonly sceneId: string; readonly rec: SceneRec; at?: number }, entities: readonly EntityDoc[]): void {
    for (const e of entities) {
      this.stay(e.id);
      this.host.entities.realize(e, of.sceneId);
      of.rec.ids.add(e.id);
      this.comingIds.delete(e.id);
    }
    if (of.at !== undefined) of.at += entities.length;
    this.host.realization()?.addEntities(modelRefsOf(entities));
  }

  /** The next `n` entities that leave go. */
  private letGo(n: number): void {
    if (this.leaving.length === 0) return;
    const ids = this.leaving.slice(this.left, this.left + n);
    this.left += ids.length;
    for (const id of ids) this.leavingIds.delete(id);
    this.releaseIds(new Set(ids), ids.slice().reverse());
    if (this.left < this.leaving.length) return;
    this.leaving = [];
    this.left = 0;
    this.repin();
  }

  /** `id` comes (again): nothing of what leaves may take it along. */
  private stay(id: string): void {
    if (this.leavingIds.has(id)) this.letGo(Infinity);
  }

  /** Scenes no longer loaded leave: their lights now, their entities as frames have time for it (objects kept loaded move to the scene-less list as they are drawn). */
  private unloadGone(set: SceneSet): boolean {
    const live = new Set(set.batches.map((b) => b.sceneId));
    const staying = new Map<string, unknown>();
    for (const e of (set as { spawned?: readonly unknown[] }).spawned ?? []) staying.set((e as { id: string }).id, e);
    let removed = false;
    for (const [sceneId, rec] of [...this.realized]) {
      if (live.has(sceneId)) continue;
      const ids = [...rec.ids].filter((id) => {
        if (!staying.has(id) || this.spawned.has(id)) return true;
        this.spawned.set(id, staying.get(id));
        return false;
      });
      this.forgetComing(sceneId);
      this.realized.delete(sceneId);
      this.host.releaseLights(ids);
      for (const id of ids) this.leavingIds.add(id);
      this.leaving.push(...ids.reverse());
      removed = true;
    }
    return removed;
  }

  /** The rest of a scene on its way is not realized any more. */
  private forgetComing(sceneId: string): void {
    const i = this.coming.findIndex((c) => c.sceneId === sceneId);
    if (i < 0) return;
    for (const c of this.coming.splice(i, 1)) for (const e of c.entities) this.comingIds.delete(e.id);
  }

  /**
   * A realized scene whose list was replaced in place (an editing host's scene): only the entities whose
   * document changed are realized again, and the ones gone released (all releases first: an entity may move to
   * another scene's list).
   */
  private releaseEdited(set: SceneSet): { list: { sceneId: string; rec: SceneRec; entities: readonly EntityDoc[] }[]; removed: boolean } {
    const docs = this.host.entities.docs;
    // One on its way is realized as it was first: what changed is told from that.
    for (const b of set.batches) {
      const c = this.coming.find((of) => of.sceneId === b.sceneId);
      if (c === undefined || c.rec.list === b.entities) continue;
      this.realizeOf(c, c.entities.slice(c.at));
      this.arrivedWhole(c);
    }
    const list: { sceneId: string; rec: SceneRec; entities: readonly EntityDoc[] }[] = [];
    let removed = false;
    for (const b of set.batches) {
      const rec = this.realized.get(b.sceneId);
      if (rec === undefined || rec.list === b.entities) continue;
      const entities = b.entities as unknown as EntityDoc[];
      const next = new Map(entities.map((e) => [e.id, e]));
      const gone = new Set<string>();
      for (const id of rec.ids) {
        const doc = next.get(id);
        if (doc === docs.get(id)) continue;
        if (doc !== undefined && this.host.vertexPaint && paintOnlyChange(docs.get(id), doc)) this.host.entities.repaintInPlace(doc);
        else if (doc !== undefined && this.host.realization() !== null && partsOnlyChange(docs.get(id), doc)) this.host.entities.rewearInPlace(doc);
        else gone.add(id);
      }
      if (gone.size > 0) {
        this.releaseIds(gone, (rec.list as readonly { id: string }[]).map((e) => e.id));
        for (const id of gone) rec.ids.delete(id);
        removed = true;
      }
      rec.list = b.entities;
      list.push({ sceneId: b.sceneId, rec, entities });
    }
    return { list, removed };
  }

  private realizeEdited(edited: { list: { sceneId: string; rec: SceneRec; entities: readonly EntityDoc[] }[] }): boolean {
    let added = false;
    for (const { sceneId, rec, entities } of edited.list) {
      const fresh = entities.filter((e) => !rec.ids.has(e.id));
      if (fresh.length === 0) continue;
      this.realizeOf({ sceneId, rec }, fresh);
      added = true;
    }
    return added;
  }

  /** Scenes loaded since are on their way. */
  private takeNew(set: SceneSet): boolean {
    let added = false;
    for (const b of set.batches) {
      if (this.realized.has(b.sceneId)) continue;
      const entities = b.entities as unknown as EntityDoc[];
      const rec: SceneRec = { ids: new Set(), list: b.entities };
      this.realized.set(b.sceneId, rec);
      this.coming.push({ sceneId: b.sceneId, rec, entities, at: 0 });
      for (const e of entities) this.comingIds.add(e.id);
      added = true;
    }
    return added;
  }

  /** Release every realized scene; the next sync realizes the scene set again (new bakes). */
  releaseAll(): void {
    this.letGo(Infinity);
    this.coming.length = 0;
    this.comingIds.clear();
    for (const [sceneId, rec] of [...this.realized]) {
      this.releaseIds(rec.ids, (rec.list as readonly { id: string }[]).map((e) => e.id));
      this.realized.delete(sceneId);
    }
    this.realizedRevision = -1;
    this.repin();
  }

  /**
   * A scene was let go: what the pin kept goes back to the build keep (let go in its keep time unless a draw uses it
   * again), and a new pin keeps what the scenes still loaded let go from now on.
   */
  private repin(): void {
    this.unpin();
    this.unpin = this.host.pinBuilds?.() ?? (() => undefined);
  }

  /** The adapter is disposed: nothing stays pinned. */
  dispose(): void {
    this.unpin();
    this.unpin = () => undefined;
  }

  /** Spawned prefab copies: gone ones (or the same id spawned again in a new run) released, new ones realized. */
  private syncSpawned(spawned: readonly unknown[]): void {
    const live = new Map<string, unknown>();
    for (const e of spawned) live.set((e as { id: string }).id, e);
    const gone = [...this.spawned].filter(([id, e]) => live.get(id) !== e).map(([id]) => id);
    if (gone.length > 0) {
      const ids = new Set(gone);
      this.host.realization()?.removeEntities(ids);
      for (const id of gone.reverse()) {
        this.host.entities.release(id);
        this.spawned.delete(id);
        this.host.forgetLook(id);
      }
    }
    const added = spawned.filter((e) => !this.spawned.has((e as { id: string }).id)) as unknown as EntityDoc[];
    if (added.length === 0) return;
    for (const e of added) {
      this.stay(e.id);
      this.host.entities.realize(e);
      this.spawned.set(e.id, e);
    }
    this.host.realization()?.addEntities(modelRefsOf(added));
  }
}
