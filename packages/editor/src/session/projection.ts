/**
 * Browser projection state.
 *
 * The browser holds a PROJECTION of the backend's authoritative state. It is
 * hydrated from the full state (the establish result / `queryEntities` / a
 * resync) and updated incrementally from `mutation.applied` change data
 * ("a client projection updates from this alone"). The
 * projection is display state only: on ANY gap, conflict, or resync the
 * client re-hydrates from the backend (the sole authority). The browser never
 * writes to browser storage as the authoritative project database.
 *
 * Normative behaviors pinned here:
 *  - the browser DEDUPS its own `requestId` (a `mutation.applied` for an
 *    already-applied command is ignored, not double-applied);
 *  - the GAP RULE: a `mutation.applied` with `revision > lastSeen + 1` means
 *    events were missed ⇒ the projection is stale and a full resync is
 *    required (the incremental change is NOT applied);
 *  - a `revision_conflict` is explained (with `currentRevision`), never
 *    silently lost — the projection stays valid and the caller re-syncs.
 *
 * Pure: no DOM, no I/O, no Node builtins.
 */

import type { EntityV3, LightComponent, SurfaceComponent, ModelAnimationComponent } from '@thirdlight/project-model';
import type { ChangeData, SetBehaviorPropertiesChange } from '@thirdlight/commands';

/** One projected entity (the display projection of a backend Entity). */
export interface ProjectedEntity {
  id: string;
  name: string;
  parentId: string | null;
  kind: 'box' | 'model' | 'light' | 'entity' | 'folder';
  /** Own hierarchy flags; folders pass them down (see session/hierarchy.ts). */
  active: boolean;
  /** False: the game starts it hidden (the Scene view still draws it). */
  visible: boolean;
  locked: boolean;
  static: boolean;
  /** Its own keep-loaded flag (it survives scene changes; folders and kept parents pass it down). */
  keepLoaded: boolean;
  /** The entity's own tag mask (0 = none). */
  tags: number;
  /** Local transform; a folder has none and shows the identity. */
  position: number[];
  rotation: number[];
  scale: number[];
  /**
   * The whole-GLB reference a model entity resolves through
   * (`components.model.asset.assetId`). Reimport never changes it — only the
   * asset's `currentVersion` moves — so placements keep their entity ID,
   * transform and reference.
   */
  assetId?: string;
  /** One named piece of the model file (`components.model.piece`; absent: the whole file). */
  piece?: string;
  /** The object's material mapping (source material name or "*" → materialId). */
  materials?: Record<string, string>;
  /** A fog volume around the entity. */
  fogVolume?: { size: [number, number, number]; density: number; color: string; falloff?: number; heightFalloff?: number };
  /** The animator controller the model plays. */
  animator?: { controller: string; parameters?: Record<string, number | boolean> };
  /** The gameplay block components present on the entity (mover, trigger, switch, health, collectible, patrol, hitbox…). */
  blocks?: Partial<Record<BlockName, Record<string, unknown>>>;
  /**
   * Which prefab part the object is (`components.prefab`, written by
   * assembly on every part of a linked copy; a copy's root names the prefab
   * the copy links). The Hierarchy marks prefab parts by it; the copy's
   * stored link and overrides are read with `queryEntity`.
   */
  prefab?: { prefabId: string; localId: string };
  /** The box primitive's authored size and base color (the runtime draws both). */
  box?: { size: [number, number, number]; color: string };
  /** The entity's behavior component, when present. */
  behaviorId?: string;
  /** The stored declared-property values (declaration order). */
  behaviorValues?: Record<string, unknown>;
  /** The physics collider shape, when present. */
  collider?: unknown;
  /** The controller component is present. */
  controller?: boolean;
  /** The controller's own collision capsule (absent: the default one). */
  capsule?: { radius: number; height: number; offset?: [number, number] };
  /** The field-less spawn marker is present. */
  playerSpawn?: boolean;
  /** The light component, when present. */
  light?: LightComponent;
  /** The copied surface values, when present. */
  surface?: SurfaceComponent;
  /** The model-animation profile, when present. */
  modelAnimation?: ModelAnimationComponent;
  /** The instance set (one model, many placements from a buffer). */
  instances?: { assetId: string; piece?: string; buffer: string; count: number; chunkSize?: number };
  /** The scene the entity is in (v4 projects; absent for older ones). */
  sceneId?: string;
  /**
   * The entity's whole component bag as stored (a private copy,
   * kept current by every change). The generic Inspector reads its fields
   * from here through the descriptors; the typed fields above stay for the
   * viewport and the older panels.
   */
  components: Record<string, unknown>;
}

/** The result of applying one `mutation.applied` to the projection. */
export interface ApplyMutationResult {
  /** A `mutation.applied` for a requestId already applied (deduped). */
  deduped: boolean;
  /** The gap rule fired: revision jumped past lastSeen + 1 ⇒ resync needed. */
  gap: boolean;
  /** The change was applied to the projection. */
  applied: boolean;
}

/** A full-state hydration input (from establish / queryEntities / resync). */
export interface FullState {
  revision: number;
  entities: readonly EntityV3[];
  /** Each entity's scene (aligned with `entities`), the scenes and the start set. */
  entitySceneIds?: readonly string[];
  scenes?: readonly SceneRowView[];
  startScenes?: readonly string[];
}

/** One scene of the project as the editor shows it. */
export interface SceneRowView {
  sceneId: string;
  name: string;
}

/** A `mutation.applied` event. */
export interface MutationApplied {
  requestId: string;
  revision: number;
  change: ChangeData;
  /** The scene the edit touched (v4). */
  sceneId?: string;
}

/** A structured conflict surfaced to the UI. */
export interface ConflictInfo {
  code: 'revision_conflict';
  /** The backend's authoritative current revision. */
  currentRevision: number;
  /** The revision the failed command expected. */
  expectedRevision: number;
  message: string;
}

function boxOf(b: { size?: number[]; material?: { color?: string } }): { size: [number, number, number]; color: string } {
  const s = b.size ?? [1, 1, 1];
  return { size: [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1], color: b.material?.color ?? '#cccccc' };
}

/** The gameplay block component names (project-model BLOCK_COMPONENT_NAMES). */
export const BLOCK_NAMES = ['mover', 'trigger', 'switch', 'health', 'audioSource', 'faceMovement', 'collectible', 'patrol', 'hitbox', 'climbVolume', 'gravity', 'netObject', 'netTransform', 'climbable', 'ledge'] as const;
export type BlockName = (typeof BLOCK_NAMES)[number];

function blocksOf(components: Record<string, unknown>): Partial<Record<BlockName, Record<string, unknown>>> | undefined {
  const out: Partial<Record<BlockName, Record<string, unknown>>> = {};
  for (const n of BLOCK_NAMES) if (components[n] !== undefined) out[n] = structuredClone(components[n]) as Record<string, unknown>;
  return Object.keys(out).length > 0 ? out : undefined;
}

const IDENTITY = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

/** What an entity is, from its components (a component added or removed can change it). */
function kindOf(c: Record<string, unknown>): ProjectedEntity['kind'] {
  return c['folder'] !== undefined ? 'folder' : c['model'] ? 'model' : c['box'] ? 'box' : c['light'] ? 'light' : 'entity';
}

/** A controller component's capsule, copied (undefined when it has none). */
function capsuleOf(controller: unknown): ProjectedEntity['capsule'] {
  const c = (controller as { capsule?: { radius?: unknown; height?: unknown; offset?: unknown } } | null | undefined)?.capsule;
  if (c === undefined || typeof c.radius !== 'number' || typeof c.height !== 'number') return undefined;
  const o = Array.isArray(c.offset) ? (c.offset as number[]) : undefined;
  return { radius: c.radius, height: c.height, ...(o !== undefined ? { offset: [o[0] ?? 0, o[1] ?? 0] as [number, number] } : {}) };
}

export function toProjected(e: EntityV3): ProjectedEntity {
  const flags = e as { active?: boolean; visible?: boolean; locked?: boolean; static?: boolean; keepLoaded?: boolean; tags?: number };
  const c = e.components as {
    folder?: unknown;
    box?: { size?: number[]; material?: { color?: string } };
    camera?: unknown;
    model?: { asset?: { assetId?: string }; piece?: string };
    behavior?: { behaviorId?: string; values?: Record<string, unknown> };
    prefab?: { prefabId?: string; localId?: string };
    collider?: unknown;
    controller?: unknown;
    playerSpawn?: unknown;
    light?: LightComponent;
    surface?: SurfaceComponent;
    modelAnimation?: ModelAnimationComponent;
    instances?: { asset?: { assetId?: string; piece?: string }; buffer?: string; count?: number; chunkSize?: number };
    materials?: Record<string, string>;
    fogVolume?: { size: [number, number, number]; density: number; color: string; falloff?: number; heightFalloff?: number };
    animator?: { controller: string; parameters?: Record<string, number | boolean> };
  };
  const kind = kindOf(c as Record<string, unknown>);
  const t = (e.components as { transform?: typeof IDENTITY }).transform ?? IDENTITY;
  const blocks = blocksOf(e.components as unknown as Record<string, unknown>);
  const projected: ProjectedEntity = {
    id: e.id,
    name: e.name ?? e.id,
    parentId: e.parentId ?? null,
    kind,
    active: flags.active !== false,
    visible: flags.visible !== false,
    locked: flags.locked === true,
    static: flags.static === true,
    keepLoaded: flags.keepLoaded === true,
    tags: typeof flags.tags === 'number' ? flags.tags >>> 0 : 0,
    position: [...t.position],
    rotation: [...t.rotation],
    scale: [...t.scale],
    components: structuredClone(e.components as unknown as Record<string, unknown>),
    ...(c.box ? { box: boxOf(c.box) } : {}),
    ...(c.model?.asset?.assetId ? { assetId: c.model.asset.assetId } : {}),
    ...(typeof c.model?.piece === 'string' ? { piece: c.model.piece } : {}),
    ...(c.materials !== undefined ? { materials: { ...c.materials } } : {}),
    ...(c.fogVolume !== undefined ? { fogVolume: { ...c.fogVolume, size: [...c.fogVolume.size] as [number, number, number] } } : {}),
    ...(blocks !== undefined ? { blocks } : {}),
    ...(c.animator !== undefined ? { animator: { controller: c.animator.controller, ...(c.animator.parameters !== undefined ? { parameters: { ...c.animator.parameters } } : {}) } } : {}),
    ...(c.prefab?.prefabId && c.prefab.localId ? { prefab: { prefabId: c.prefab.prefabId, localId: c.prefab.localId } } : {}),
    ...(c.behavior?.behaviorId ? { behaviorId: c.behavior.behaviorId } : {}),
    ...(c.behavior?.values ? { behaviorValues: { ...c.behavior.values } } : {}),
    ...(c.collider !== undefined ? { collider: c.collider } : {}),
    ...(c.controller !== undefined ? { controller: true } : {}),
    ...(capsuleOf(c.controller) !== undefined ? { capsule: capsuleOf(c.controller)! } : {}),
    ...(c.playerSpawn !== undefined ? { playerSpawn: true } : {}),
    ...(c.light !== undefined ? { light: { ...c.light, ...(c.light.direction ? { direction: [...c.light.direction] as [number, number, number] } : {}) } } : {}),
    ...(c.surface !== undefined ? { surface: { ...c.surface } } : {}),
    ...(c.instances?.asset?.assetId !== undefined && typeof c.instances.buffer === 'string' && typeof c.instances.count === 'number'
      ? { instances: { assetId: c.instances.asset.assetId, ...(typeof c.instances.asset.piece === 'string' ? { piece: c.instances.asset.piece } : {}), buffer: c.instances.buffer, count: c.instances.count, ...(typeof c.instances.chunkSize === 'number' ? { chunkSize: c.instances.chunkSize } : {}) } }
      : {}),
    ...(c.modelAnimation !== undefined ? { modelAnimation: { assetId: c.modelAnimation.assetId, version: c.modelAnimation.version, roles: { idle: { ...c.modelAnimation.roles.idle }, run: { ...c.modelAnimation.roles.run }, airborne: { ...c.modelAnimation.roles.airborne } } } } : {}),
  };
  return projected;
}

/** The raw transform follows the projected one (a folder has none). */
function syncRawTransform(p: ProjectedEntity): void {
  if (p.components['transform'] === undefined) return;
  p.components['transform'] = { position: [...p.position], rotation: [...p.rotation], scale: [...p.scale] };
}

/**
 * The editor's projection of the backend scene. A single instance per
 * connection; hydrated from authoritative full state and updated from
 * `mutation.applied` change data.
 */
export class Projection {
  private entities = new Map<string, ProjectedEntity>();
  private order: string[] = [];
  private lastSeen = 0;
  private applied = new Set<string>();
  /** The project's scenes (empty for a pre-v4 project) and start set. */
  private sceneRows: SceneRowView[] = [];
  private startSet: string[] = [];
  /** Set when the gap rule fires; the client must resync. */
  needsResync = false;
  /**
   * Incremental updates. Every applied change replaces only the
   * entity objects it touched (copy-on-write: an untouched entity keeps its
   * object identity, so memoised views skip it), bumps `version`, and bumps
   * `structureVersion` when what the tree shows changed (entities added or
   * removed, parents, order, names, flags, kinds). The ids a change touched
   * accumulate until `takeDirty()`.
   */
  private versionN = 0;
  private structureN = 0;
  private listCache: ProjectedEntity[] | null = null;
  private dirtyIds = new Set<string>();
  private dirtyAll = true;

  /** Bumped by every hydrate and every applied change. */
  get version(): number {
    return this.versionN;
  }

  /** Bumped when the tree's shape or labels changed (not by a transform or component value edit). */
  get structureVersion(): number {
    return this.structureN;
  }

  /**
   * The entity ids changed since the last call (`all`: a hydrate replaced
   * everything). Consumers that sync incrementally read this once per update.
   */
  takeDirty(): { all: boolean; ids: ReadonlySet<string> } {
    const out = { all: this.dirtyAll, ids: this.dirtyIds };
    this.dirtyAll = false;
    this.dirtyIds = new Set();
    return out;
  }

  /** Copy-on-write: a fresh object for the entity about to change (undefined when unknown). */
  private edit(id: string): ProjectedEntity | undefined {
    const old = this.entities.get(id);
    if (old === undefined) return undefined;
    const next: ProjectedEntity = { ...old, components: { ...old.components } };
    this.entities.set(id, next);
    this.touch(id);
    return next;
  }

  private touch(id: string): void {
    this.dirtyIds.add(id);
    this.listCache = null;
  }

  private structural(): void {
    this.structureN += 1;
    this.listCache = null;
  }

  /** Hydrate from authoritative full state (establish / queryEntities / resync). */
  hydrate(full: FullState): void {
    this.versionN += 1;
    this.structureN += 1;
    this.listCache = null;
    this.dirtyAll = true;
    this.dirtyIds = new Set();
    this.entities.clear();
    this.order = [];
    full.entities.forEach((e, i) => {
      const p = toProjected(e);
      const sceneId = full.entitySceneIds?.[i];
      if (sceneId !== undefined) p.sceneId = sceneId;
      this.entities.set(p.id, p);
      this.order.push(p.id);
    });
    this.sceneRows = (full.scenes ?? []).map((r) => ({ sceneId: r.sceneId, name: r.name }));
    this.startSet = [...(full.startScenes ?? [])];
    this.lastSeen = full.revision;
    this.needsResync = false;
  }

  /** The scenes, in index order (empty: a single-scene project). */
  get scenes(): readonly SceneRowView[] {
    return this.sceneRows;
  }

  /** The scenes the game starts with. */
  get startScenes(): readonly string[] {
    return this.startSet;
  }

  /** The current revision the projection reflects. */
  get revision(): number {
    return this.lastSeen;
  }

  /** Whether the projection is stale (a gap was observed) and needs a resync. */
  get stale(): boolean {
    return this.needsResync;
  }

  /** Document order (array of entity ids). */
  get entityOrder(): readonly string[] {
    return this.order;
  }

  getEntity(id: string): ProjectedEntity | undefined {
    return this.entities.get(id);
  }

  /**
   * All projected entities in document order. The same array
   * until something changes (callers must not mutate it).
   */
  listEntities(): ProjectedEntity[] {
    if (this.listCache !== null) return this.listCache;
    const out: ProjectedEntity[] = [];
    for (const id of this.order) {
      const e = this.entities.get(id);
      if (e) out.push(e);
    }
    this.listCache = out;
    return out;
  }

  /**
   * Apply one `mutation.applied`.
   * Returns the outcome; NEVER throws. The gap rule and dedup are checked
   * before any mutation so a stale event cannot corrupt the projection.
   */
  applyMutationApplied(ev: MutationApplied): ApplyMutationResult {
    // Gap rule first: a jump past lastSeen+1 means we missed events. The
    // incremental change is NOT applied; the client must resync.
    if (ev.revision > this.lastSeen + 1) {
      this.needsResync = true;
      return { deduped: false, gap: true, applied: false };
    }
    // Dedup: a command we already applied (our own, or replayed) is ignored.
    if (this.applied.has(ev.requestId)) {
      this.lastSeen = Math.max(this.lastSeen, ev.revision);
      return { deduped: true, gap: false, applied: false };
    }
    const created: string[] = [];
    this.created = created;
    const ok = this.applyChange(ev.change);
    this.created = null;
    this.versionN += 1;
    this.listCache = null;
    if (ok) {
      this.applied.add(ev.requestId);
      this.lastSeen = Math.max(this.lastSeen, ev.revision);
      // Entities that just appeared live in the edited scene
      // (or their parent's; the first scene as the last resort), parents first.
      if (this.sceneRows.length > 0) {
        for (const id of created) {
          const p = this.entities.get(id);
          if (p === undefined) continue;
          p.sceneId = ev.sceneId ?? (p.parentId !== null ? this.entities.get(p.parentId)?.sceneId : undefined) ?? this.sceneRows[0]?.sceneId;
        }
      }
    }
    return { deduped: false, gap: false, applied: ok };
  }

  /** The ids a change in progress created (the scene assignment above reads them). */
  private created: string[] | null = null;

  /** A new entity object (created, pasted, restored, instantiated). */
  private add(p: ProjectedEntity, at?: number): void {
    this.entities.set(p.id, p);
    if (at === undefined) this.order.push(p.id);
    else this.order.splice(at, 0, p.id);
    this.created?.push(p.id);
    this.touch(p.id);
  }

  private applyChange(change: ChangeData): boolean {
    const structureBefore = this.structureN;
    const kinds = new Map<string, ProjectedEntity['kind']>();
    const result = this.applyChangeInner(change, kinds);
    // Components written with the change (the further objects of an edit of several, terrains shaped by splines): their values as written.
    for (const f of (change as { follows?: readonly { entityId: string; component: string; next: unknown }[] }).follows ?? []) {
      // A transform is the object's place, as a setTransform, and a script its own value, as a setBehaviorProperties.
      if (f.component === 'transform') this.applyChangeInner({ type: 'setTransform', id: f.entityId, next: f.next } as unknown as ChangeData, kinds);
      else if (f.component === 'behavior') this.applyChangeInner({ type: 'setBehaviorProperties', id: f.entityId, next: f.next } as unknown as ChangeData, kinds);
      else this.applyChangeInner({ type: 'setComponent', id: f.entityId, component: f.component, previous: null, next: f.next, changedFields: [] } as unknown as ChangeData, kinds);
    }
    // The objects linked prefab copies make, as the change left them (whole values in, ids out).
    const assembled = (change as { assembled?: { upsert: readonly { sceneId: string; entities: readonly EntityV3[] }[]; removedIds: readonly string[] } }).assembled;
    if (assembled !== undefined) this.applyAssembled(assembled);
    // A component added or removed can change what the tree shows (the kind icon).
    if (this.structureN === structureBefore) {
      for (const [id, k] of kinds) if (this.entities.get(id)?.kind !== k) this.structural();
    }
    return result;
  }

  /** Assembled objects replace what the projection holds under their id (or join it); removed ones leave. */
  private applyAssembled(assembled: { upsert: readonly { sceneId: string; entities: readonly EntityV3[] }[]; removedIds: readonly string[] }): void {
    for (const group of assembled.upsert) {
      for (const entity of group.entities) {
        const p = toProjected(entity);
        if (this.sceneRows.length > 0) p.sceneId = group.sceneId;
        // Not filed as created: the group names the scene (the change's own scene may be another).
        if (!this.entities.has(p.id)) this.order.push(p.id);
        this.entities.set(p.id, p);
        this.touch(p.id);
      }
    }
    if (assembled.removedIds.length > 0) {
      const gone = new Set(assembled.removedIds);
      for (const id of gone) {
        this.entities.delete(id);
        this.touch(id);
      }
      this.order = this.order.filter((id) => !gone.has(id));
    }
    this.structural();
  }

  private applyChangeInner(change: ChangeData, kinds: Map<string, ProjectedEntity['kind']>): boolean {
    switch (change.type) {
      case 'createEntity': {
        for (const entity of [change.entity, ...(change.children ?? [])]) {
          if (this.entities.has(entity.id)) continue; // idempotent
          this.add(toProjected(entity));
        }
        this.structural();
        return true;
      }
      case 'setTransform': {
        const p = this.edit(change.id);
        if (!p) return false;
        p.position = [...change.next.position];
        p.rotation = [...change.next.rotation];
        p.scale = [...change.next.scale];
        syncRawTransform(p);
        return true;
      }
      case 'updateEntity': {
        for (const h of [{ id: change.id, next: change.next }, ...(change.others ?? [])]) {
          const p = this.edit(h.id);
          if (!p) return false;
          p.name = h.next.name ?? p.id;
          p.parentId = h.next.parentId;
          p.active = h.next.active !== false;
          p.visible = h.next.visible !== false;
          p.locked = h.next.locked === true;
          p.static = h.next.static === true;
          p.keepLoaded = h.next.keepLoaded === true;
          p.tags = typeof h.next.tags === 'number' ? h.next.tags >>> 0 : 0;
        }
        const p = this.edit(change.id);
        if (p && change.transform !== undefined) {
          p.position = [...change.transform.next.position];
          p.rotation = [...change.transform.next.rotation];
          p.scale = [...change.transform.next.scale];
          syncRawTransform(p);
        }
        if (change.order !== null) this.order = [...change.order.next];
        this.structural();
        return true;
      }
      case 'moveEntities': {
        for (const m of change.entities) {
          const p = this.edit(m.id);
          if (!p) return false;
          p.parentId = m.next.parentId;
          if (m.next.transform !== null) {
            p.position = [...m.next.transform.position];
            p.rotation = [...m.next.transform.rotation];
            p.scale = [...m.next.transform.scale];
            syncRawTransform(p);
          }
        }
        this.order = [...change.order.next];
        this.structural();
        return true;
      }
      case 'moveEntitiesScene': {
        // Objects moved into another scene: the same ids, now in that scene (with their new parent and transform).
        for (const entity of change.entities) {
          const prev = this.entities.get(entity.id);
          const p = toProjected(entity);
          p.sceneId = change.toSceneId;
          this.entities.set(p.id, p);
          if (prev === undefined) this.order.push(p.id);
          this.touch(p.id);
        }
        this.structural();
        return true;
      }
      case 'pasteEntities': {
        for (const entity of change.entities) {
          if (this.entities.has(entity.id)) continue;
          this.add(toProjected(entity));
        }
        this.structural();
        return true;
      }
      case 'deleteEntity': {
        const ids = new Set(change.deletedIds);
        for (const id of ids) {
          this.entities.delete(id);
          this.touch(id);
        }
        this.order = this.order.filter((id) => !ids.has(id));
        this.structural();
        return true;
      }
      case 'prefabLinkEdit': {
        // Stored objects replaced. A linked copy's root and the objects hanging from its parts are assembled:
        // their values come with the change's assembled objects, so only plain objects are taken from here.
        const gone = new Set(change.removedIds);
        for (const id of gone) {
          this.entities.delete(id);
          this.touch(id);
        }
        if (gone.size > 0) this.order = this.order.filter((id) => !gone.has(id));
        for (const n of [...change.next].sort((a, b) => a.index - b.index)) {
          const e = n.entity as unknown as { parentPart?: unknown; components: { prefab?: { localId?: unknown } } };
          const link = e.components.prefab !== undefined && e.components.prefab.localId === undefined;
          if (link || typeof e.parentPart === 'string') continue;
          const p = toProjected(n.entity);
          if (this.entities.has(p.id)) {
            const was = this.entities.get(p.id);
            if (was?.sceneId !== undefined) p.sceneId = was.sceneId;
            this.entities.set(p.id, p);
            this.touch(p.id);
          } else this.add(p, Math.max(0, Math.min(this.order.length, n.index)));
        }
        this.structural();
        return true;
      }
      case 'restoreSubtree': {
        for (const e of change.entities) {
          const p = toProjected(e);
          if (!this.entities.has(p.id)) this.add(p);
        }
        this.structural();
        return true;
      }
      // ---- scene changes ------------------------------------
      case 'instantiatePrefab': {
        // The change carries the full created entity values with their
        // insertion indices. Applying them is a
        // projection update — never a local mutation path of its own.
        const entries = [...change.entries].sort((a, b) => a.index - b.index);
        for (const entry of entries) {
          const p = toProjected(entry.entity as unknown as EntityV3);
          if (this.entities.has(p.id)) continue; // idempotent
          const at = Math.max(0, Math.min(this.order.length, entry.index));
          this.add(p, at);
        }
        this.structural();
        return true;
      }
      case 'setComponent': {
        const k = this.entities.get(change.id)?.kind;
        if (k !== undefined) kinds.set(change.id, k);
        const p = this.edit(change.id);
        if (!p) return false;
        // The raw bag first (every component, box/camera/model added or removed too).
        if (change.next === null) delete p.components[change.component];
        else p.components[change.component] = structuredClone(change.next);
        p.kind = kindOf(p.components);
        if (change.component === 'box') {
          if (change.next !== null) p.box = boxOf(change.next as { size?: number[]; material?: { color?: string } });
          else delete p.box;
        } else if (change.component === 'model') {
          const next = change.next as { asset?: { assetId?: string }; piece?: string } | null;
          if (next?.asset?.assetId) {
            p.assetId = next.asset.assetId;
            if (typeof next.piece === 'string') p.piece = next.piece;
            else delete p.piece;
          } else if (next === null) {
            delete p.assetId;
            delete p.piece;
          }
        } else if (change.component === 'animator') {
          if (change.next === null) delete p.animator;
          else p.animator = structuredClone(change.next as NonNullable<ProjectedEntity['animator']>);
        } else if ((BLOCK_NAMES as readonly string[]).includes(change.component)) {
          const blocks = { ...(p.blocks ?? {}) };
          if (change.next === null) delete blocks[change.component as BlockName];
          else blocks[change.component as BlockName] = structuredClone(change.next) as Record<string, unknown>;
          if (Object.keys(blocks).length > 0) p.blocks = blocks;
          else delete p.blocks;
        } else if (change.component === 'fogVolume') {
          if (change.next === null) delete p.fogVolume;
          else p.fogVolume = { ...(change.next as NonNullable<ProjectedEntity['fogVolume']>) };
        } else if (change.component === 'materials') {
          if (change.next === null) delete p.materials;
          else p.materials = { ...(change.next as Record<string, string>) };
        } else if (change.component === 'collider') {
          // Add/edit/remove converge without a reload.
          if (change.next === null) delete p.collider;
          else p.collider = change.next;
        } else if (change.component === 'controller') {
          if (change.next === null) delete p.controller;
          else p.controller = true;
          const capsule = capsuleOf(change.next);
          if (capsule !== undefined) p.capsule = capsule;
          else delete p.capsule;
        } else if (change.component === 'playerSpawn') {
          if (change.next === null) delete p.playerSpawn;
          else p.playerSpawn = true;
        } else if (change.component === 'light') {
          // The light component converges add/edit/remove the
          // same way (the change carries the full component value or null).
          if (change.next === null) delete p.light;
          else {
            const l = change.next as LightComponent;
            p.light = { ...l, ...(l.direction ? { direction: [...l.direction] as [number, number, number] } : {}) };
          }
        } else if (change.component === 'surface') {
          if (change.next === null) delete p.surface;
          else p.surface = { ...(change.next as SurfaceComponent) };
        } else if (change.component === 'instances') {
          const next = change.next as { asset: { assetId: string; piece?: string }; buffer: string; count: number; chunkSize?: number } | null;
          if (next === null) delete p.instances;
          else p.instances = { assetId: next.asset.assetId, ...(next.asset.piece !== undefined ? { piece: next.asset.piece } : {}), buffer: next.buffer, count: next.count, ...(typeof next.chunkSize === 'number' ? { chunkSize: next.chunkSize } : {}) };
        } else if (change.component === 'modelAnimation') {
          if (change.next === null) delete p.modelAnimation;
          else {
            const a = change.next as ModelAnimationComponent;
            p.modelAnimation = { assetId: a.assetId, version: a.version, roles: { idle: { ...a.roles.idle }, run: { ...a.roles.run }, airborne: { ...a.roles.airborne } } };
          }
        }
        return true;
      }
      // Content-only changes advance the revision without touching the scene
      // (the content projection consumes the same records).
      case 'publishAsset':
      case 'publishBehavior':
      case 'setSettings':
      case 'acknowledgeBehaviorTrust':
      case 'createPrefab':
      case 'updatePrefab':
      case 'removePrefab':
      // A deleted asset record, many items deleted at once; a folder's files imported (or, undone, forgotten); files imported again.
      case 'removeAsset':
      case 'deleteResources':
      case 'importAssets':
      case 'updateAssets':
        return true;
      // A declared-property edit converges the projection
      // without a reload — an MCP-origin change is applied exactly like a
      // browser-origin one.
      case 'setBehaviorProperties':
        return this.applySetBehaviorProperties(change);
      // Content changes the client tracks from the change data; an
      // `applySurfacePreset` change updates a component the
      // projection does not display — advance the revision (no gap) and let
      // the next full state / `queryEntity` carry the value.
      case 'setTags':
      case 'setAssetOptions':
      // Labels and addresses (the content projection and the client's content track them).
      case 'setLabels':
      case 'setAddress':
      // Files and folders moved (ids stay; the content projection follows the assets' paths).
      case 'moveResources':
      case 'setMaterial':
      case 'setEnvironment':
      // A scene's default plane (the scene list carries it from the next full state).
      case 'setScenePlane':
      case 'setLighting':
      case 'setAnimator':
      case 'setInput':
      case 'setCollisionLayers':
      case 'setLightLayers':
      case 'setNetEndpoints':
      // Game modes and behavior groups (tracked by the client from the change data).
      case 'setModes':
      case 'setBehaviorGroups':
      // The event → cue table (tracked by the client from the change data).
      case 'setEventCues':
      // The game shell (tracked by the client from the change data).
      case 'setShell':
      // The players and online play (tracked by the client from the change data).
      case 'setPlayers':
      case 'setOnline':
      case 'setSaveSchema':
      // Graphs are tracked by the client from the change data.
      case 'graphEdit':
      case 'setGraph':
      // Effects are tracked by the client from the change data.
      case 'setEffect':
      // Script libraries too (their dependents' records by the prefab projection).
      case 'setScriptLibrary':
      case 'setScriptLibraries':
      // Kits too.
      case 'setKit':
      // Voxel kits (the editor reads them from the next full state).
      case 'setVoxelKit':
      // Dressings (read from the next full state).
      case 'setDressing':
      // Biomes (read from the next full state).
      case 'setBiome':
      // Sprite sheets (read from the project index by id: a sheet lists its frames, and a game holds many).
      case 'setSpriteSheet':
      case 'editSpriteSheet':
      // Physical profiles (read from the next full state).
      case 'setMaterialProfile':
      // UI documents and themes too.
      case 'setUi':
      // Dialogue content too.
      case 'setDialogue':
      // Timelines too.
      case 'setTimeline':
        return true;
      case 'setSceneIndex':
        // The scene list and start set (files come and go with it).
        this.sceneRows = change.next.scenes.map((r) => ({ sceneId: r.sceneId, name: r.name }));
        this.startSet = [...change.next.startScenes];
        this.structural();
        return true;
      case 'applySurfacePreset': {
        const p = this.edit(change.id);
        if (!p) return false;
        if (change.next === null) delete p.surface;
        else p.surface = { ...(change.next as SurfaceComponent) };
        if (change.next === null) delete p.components['surface'];
        else p.components['surface'] = structuredClone(change.next);
        return true;
      }
      default:
        return false;
    }
  }

  private applySetBehaviorProperties(change: SetBehaviorPropertiesChange): boolean {
    const p = this.edit(change.id);
    if (!p) return false;
    const next = change.next;
    if (next === null) {
      delete p.behaviorId;
      delete p.behaviorValues;
      delete p.components['behavior'];
      return true;
    }
    p.behaviorId = next.behaviorId;
    p.behaviorValues = { ...next.values };
    p.components['behavior'] = structuredClone(next);
    return true;
  }

  /**
   * Explain a `revision_conflict`. The projection is left
   * valid; the caller re-syncs (re-reads the current revision + entity) and,
   * if permitted, auto-retries at most once. Never silently loses the edit.
   */
  describeConflict(expectedRevision: number, currentRevision: number, message: string): ConflictInfo {
    return { code: 'revision_conflict', currentRevision, expectedRevision, message };
  }
}