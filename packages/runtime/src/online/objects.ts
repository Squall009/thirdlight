/**
 * Which of the game's objects an online game knows, and the numbers they go
 * by: the scenes' objects as they come in, the copies made here, and the
 * copies other machines made.
 *
 * What came into the game waits until the start of a step (`enroll`), when
 * the scenes, the copies and the players of that step are all in.
 */
import { sharedObjects, type EntityV3 } from '@thirdlight/project-model';

import { MAX_LIVE_SPAWNED } from '../spawn';
import type { CopyOrigin, OnlineGame } from './game';
import { copyId, copyRef, MACHINES_MAX, prefabSharing, SceneNumbers, serialOf, serialOfRef, type PrefabSharing } from './numbers';
import { SERVER, type CopyNews, type NewObject, type Replica } from './replica';

/** Steps an object that left the game is remembered with the machine that decided it: its script has a last word, and what that makes comes in after it. */
const LEFT_STEPS = 4;

type Came = { readonly scene: number; readonly document: readonly EntityV3[] } | { readonly objects: readonly EntityV3[]; readonly from: CopyOrigin };

/** What a copy was spawned with, beside its prefab and its place (short keys: it travels). */
interface CopyExtra {
  /** Its root's own property values, that it stays through scene changes, and the player it was made for. */
  readonly p?: Readonly<Record<string, unknown>>;
  readonly k?: true;
  readonly s?: number;
  /** The spawn numbers of all its objects, where they do not follow each other (a loaded save's). */
  readonly n?: readonly number[];
}

export class OnlineObjects {
  readonly numbers: SceneNumbers;
  /** Which time each scene is in (by number): on a server how often it came in, on a player's machine which of the server's times that is. */
  readonly times = new Map<number, number>();
  /** The shared objects a player's machine decides when it plays them (their roots). */
  readonly playable = new Set<string>();
  /** The numbers of the kept objects, which stay when their scene goes. */
  private readonly keptRefs = new Map<string, number>();
  /** The objects of the scenes that are in, by their place among their scene's ids, and the number of each. */
  private readonly places = new Map<number, readonly string[]>();
  private readonly refs = new Map<string, number>();
  private readonly prefabs = new Map<string, PrefabSharing | null>();
  private came: Came[] = [];
  /** The networked objects that left the game, or their player, just now: who decided each, and the steps since. */
  private readonly left = new Map<string, { readonly machine: number; steps: number }>();
  /** The copy being brought in from another machine. */
  private bringing: CopyNews | null = null;

  constructor(private readonly game: OnlineGame) {
    // Sorted: every machine counts them alike, whichever of them its own game starts in.
    this.numbers = new SceneNumbers(game.scenes.rows?.map((r) => r.sceneId).sort() ?? ['']);
  }

  /** Nothing is known of what is in the game. */
  forget(): void {
    this.came = [];
    this.times.clear();
    this.keptRefs.clear();
    this.playable.clear();
    this.places.clear();
    this.refs.clear();
    this.left.clear();
  }

  /** A run begins: the scenes that are in, whenever they came, and the copies made since it began are what is new. */
  begin(): void {
    const copies = this.came.filter((c) => !('scene' in c));
    this.forget();
    const { scenes, startObjects } = this.game;
    this.came = scenes.rows === null ? [{ scene: 0, document: startObjects }] : [...scenes.documents()].map(([id, document]) => ({ scene: this.numbers.of(id), document }));
    this.came.push(...copies);
  }

  // ---- Coming and going --------------------------------------------------------

  /** A scene came in: everything its document has. */
  sceneArrived(sceneId: string, document: readonly EntityV3[]): void {
    this.came.push({ scene: this.numbers.of(sceneId), document });
  }

  /** A spawned copy came in. */
  copyArrived(table: Replica, objects: readonly EntityV3[], from: CopyOrigin): void {
    // One another machine made is known already: it is in the game now.
    if (this.bringing !== null) table.add(this.copyObjects(this.bringing) ?? [], SERVER, this.bringing);
    else this.came.push({ objects, from });
  }

  /** Objects stay without the player they were with, and begin anew: their scripts have a last word, as if they left. */
  putBack(table: Replica, ids: ReadonlySet<string>): void {
    for (const id of ids) {
      const machine = table.ownerOf(id);
      if (machine !== null) this.left.set(id, { machine, steps: 0 });
    }
  }

  /** Objects leave the game. */
  gone(table: Replica, ids: ReadonlySet<string>): void {
    this.putBack(table, ids);
    for (const id of ids) {
      this.keptRefs.delete(id);
      this.playable.delete(id);
      this.refs.delete(id);
    }
  }

  /** The machine that decides an object, or did until it left just now (null: every machine by itself). */
  ownerOf(table: Replica, id: string): number | null {
    return table.ownerOf(id) ?? this.left.get(id)?.machine ?? null;
  }

  /** An object left the game that another machine decided: its last word is said there. */
  leftElsewhere(table: Replica, id: string): boolean {
    const left = this.left.get(id);
    return left !== undefined && left.machine !== table.machine;
  }

  /** A step passed. */
  stepped(): void {
    for (const [id, left] of this.left) if ((left.steps += 1) > LEFT_STEPS) this.left.delete(id);
  }

  /** What came in goes into the table (`timeOf`: which time a scene is in). */
  enroll(table: Replica, timeOf: (scene: number) => number): void {
    if (this.came.length === 0) return;
    const { came } = this;
    this.came = [];
    for (const c of came) {
      if ('scene' in c) this.enrollScene(table, c.scene, c.document, timeOf(c.scene));
      else this.enrollCopy(table, c.objects, c.from);
    }
  }

  private enrollScene(table: Replica, scene: number, document: readonly EntityV3[], time: number): void {
    this.times.set(scene, time);
    const { kept, sim } = this.game;
    // By their ids: the order of a document is nobody's promise.
    const ids = document.map((e) => e.id).sort();
    const placeOf = new Map(ids.map((id, i) => [id, i]));
    this.places.set(scene, ids);
    const shared = sharedObjects(document as unknown as Parameters<typeof sharedObjects>[0]);
    const roots: NewObject[] = [];
    const rest: NewObject[] = [];
    for (const { id } of document) {
      const ref = this.numbers.ref(scene, placeOf.get(id)!);
      if (kept.has(id)) this.keptRefs.set(id, ref);
      if (!sim.entities.has(id)) continue;
      if (!this.refs.has(id)) this.refs.set(id, ref);
      const s = shared.get(id);
      if (s === undefined || table.has(id)) continue;
      (s.root === id ? roots : rest).push({ id, ref, scene, root: s.root });
      if (s.root === id && s.by === 'player') this.playable.add(id);
    }
    table.add([...roots, ...rest], SERVER);
  }

  private enrollCopy(table: Replica, objects: readonly EntityV3[], from: CopyOrigin): void {
    const root = objects[0]!;
    const prefabId = (root.components as { prefab?: { prefabId?: string } }).prefab?.prefabId;
    if (prefabId === undefined || !this.game.sim.entities.has(root.id)) return;
    const sharing = this.sharingOf(prefabId);
    // One that is every machine's own is made on every machine when a shared object's script made it.
    const bare = sharing === null;
    if (bare && (from.origin === undefined || this.ownerOf(table, from.origin) !== table.machine)) return;
    const serials = objects.map((e) => serialOf(e.id));
    const inOrder = serials.every((n, i) => n === serials[0]! + i * MACHINES_MAX);
    const t = root.components.transform;
    const extra: CopyExtra = {
      ...(from.properties !== undefined ? { p: from.properties } : {}),
      ...((root as { keepLoaded?: boolean }).keepLoaded === true ? { k: true } : {}),
      ...(from.slot !== undefined ? { s: from.slot } : {}),
      ...(inOrder ? {} : { n: serials }),
    };
    const copy: CopyNews = { prefabId, serial: serials[0]!, position: t.position, rotation: t.rotation, scale: t.scale, extra };
    if (sharing?.by === 'player') this.playable.add(root.id);
    table.add(this.copyObjects(copy) ?? [], table.machine, copy, bare);
  }

  // ---- Copies ----------------------------------------------------------------------

  /** How copies of a prefab are shared (null: every machine makes its own). */
  sharingOf(prefabId: string): PrefabSharing | null {
    const known = this.prefabs.get(prefabId);
    if (known !== undefined) return known;
    const def = this.game.entities.prefabs.get(prefabId);
    const sharing = def === undefined ? null : prefabSharing(def);
    this.prefabs.set(prefabId, sharing);
    return sharing;
  }

  /** The objects of a copy that are shared, by the numbers it was told with (one that is every machine's own: its root; null: this game has no such prefab). */
  copyObjects(copy: CopyNews): NewObject[] | null {
    const def = this.game.entities.prefabs.get(copy.prefabId);
    if (def === undefined) return null;
    const serials = this.copySerials(copy, def.entities.length);
    return (this.sharingOf(copy.prefabId)?.places ?? [0]).map((i) => ({ id: copyId(serials[i]!), ref: copyRef(serials[i]!), scene: -1, root: copyId(serials[0]!) }));
  }

  private copySerials(copy: CopyNews, count: number): number[] {
    const own = (copy.extra as CopyExtra | null)?.n;
    if (Array.isArray(own) && own.length === count && own[0] === copy.serial && own.every((n) => Number.isSafeInteger(n) && n > 0)) return own as number[];
    return Array.from({ length: count }, (_, i) => copy.serial + i * MACHINES_MAX);
  }

  /** A copy another machine made comes into the game. */
  bring(copy: CopyNews): void {
    const { entities } = this.game;
    const def = entities.prefabs.get(copy.prefabId);
    if (def === undefined || entities.spawned.size + def.entities.length > MAX_LIVE_SPAWNED) return;
    const extra = (copy.extra ?? {}) as CopyExtra;
    this.bringing = copy;
    try {
      entities.addToldCopy(def, this.copySerials(copy, def.entities.length).map(copyId), {
        position: [copy.position[0]!, copy.position[1]!, copy.position[2]!],
        rotation: [copy.rotation[0]!, copy.rotation[1]!, copy.rotation[2]!, copy.rotation[3]!],
        scale: [copy.scale[0]!, copy.scale[1]!, copy.scale[2]!],
        ...(extra.k === true ? { keepLoaded: true as const } : {}),
        ...(typeof extra.p === 'object' && extra.p !== null ? { properties: extra.p } : {}),
      }, typeof extra.s === 'number' ? extra.s : null);
    } finally {
      this.bringing = null;
    }
    if (this.sharingOf(copy.prefabId)?.by === 'player') this.playable.add(copyId(copy.serial));
  }

  // ---- Numbers -----------------------------------------------------------------------

  /** An object that stays when its scene goes, by its number (null: it is not here). */
  keptId(table: Replica, ref: number): string | null {
    for (const [id, r] of this.keptRefs) if (r === ref) return id;
    return table.idOf(ref + 1);
  }

  /** The number of an object that stays when its scene goes (-1: it has none). */
  keptRef(table: Replica, id: string): number {
    return this.keptRefs.get(id) ?? table.refOf(id) - 1;
  }

  /** Whether a scene (by its number) is in the game here. */
  isIn(scene: number): boolean {
    const { scenes } = this.game;
    const id = this.numbers.id(scene);
    return scenes.rows === null || (id !== undefined && scenes.isLoaded(id));
  }

  /** An object that is every machine's own, by its number (null: it is not in the game here; one of a copy may still come with it). */
  unshared(ref: number): NewObject | null {
    const scene = this.numbers.sceneOf(ref);
    const id = scene < 0 ? copyId(serialOfRef(ref)) : this.places.get(scene)?.[this.numbers.placeOf(ref)];
    return id === undefined || (scene >= 0 && !this.game.sim.entities.has(id)) ? null : { id, ref, scene, root: id };
  }

  /** An object of the game with the number it goes by, shared or not (null: it is not in the game, or a copy only this machine has). */
  known(table: Replica, id: string): NewObject | null {
    if (!this.game.sim.entities.has(id)) return null;
    const serial = serialOf(id);
    const ref = this.refs.get(id) ?? (Number.isSafeInteger(serial) ? copyRef(serial) : undefined);
    if (ref === undefined || (this.refs.get(id) === undefined && !this.toldCopy(table, id))) return null;
    return { id, ref, scene: this.numbers.sceneOf(ref), root: id };
  }

  /** Whether the copy an object is part of is on every machine. */
  private toldCopy(table: Replica, id: string): boolean {
    for (let at: string | null | undefined = id, depth = 0; typeof at === 'string' && depth < 64; at = this.game.sim.entities.get(at)?.parentId, depth += 1) if (table.knows(at)) return true;
    return false;
  }
}
