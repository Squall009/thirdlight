/**
 * Prefab-definition and published-declaration projection.
 *
 * The editor's projection of `content.prefabs` and `content.behaviors`
 * (definitions and declarations only — never bytes, never source). The
 * declarations come with a full state (`queryBehaviors` with
 * `includeDeclaration: true`), a definition when something shows it
 * (`queryPrefabs` with `includeEntities: true`), both bounded; both advance
 * from the **same applied `mutation.applied` change records** the scene
 * projection uses. `change.next` carries the full record, so no partial merge
 * is ever needed; a gap is resolved by a fresh full state.
 *
 * "Copies, not links" is a property of this module:
 *
 *  - `createPrefab` adds a definition and touches no entity; `updatePrefab`
 *    replaces one, and touches no entity either;
 *  - `removePrefab` (the undo of a capture) removes the definition and still
 *    touches no entity — materialized copies are ordinary scene entities;
 *  - `publishBehavior` updates the declaration/record and leaves every stored
 *    `components.behavior.values` map untouched (a changed default affects new
 *    values only);
 *  - there is no operation that rewrites an instance from a definition, and
 *    this module exposes none.
 *
 * Pure: no DOM, no I/O, no Node builtins.
 */

import type { ChangeData } from '@thirdlight/commands';
import type { BehaviorRecord, BehaviorSourceRecord, GraphData, PrefabDefinition, PropertyDeclaration, TrustEntry } from '@thirdlight/project-model';

import { applyGraphOpsLocal } from '../graph/model';
import { parseBehaviorOwnerId } from './behavior-graph';
import { deepEqual } from './descriptor-fields';

/** The published declaration part of a behavior record (never its source bytes). */
export interface BehaviorDeclarationView {
  behaviorId: string;
  displayName: string;
  declaration: PropertyDeclaration;
  /** The digest-bound source record, or `null` (a declaration-only behavior). */
  source: BehaviorSourceRecord | null;
  publishedRevision: number;
  /** The visual script (absent: not a visual script). */
  graph?: GraphData;
  /** The script's functions (sorted by id; absent: none). */
  functions?: { functionId: string; graph: GraphData }[];
}

/** One definition summary as `queryPrefabs`/full state returns it. */
export interface PrefabSummaryView {
  prefabId: string;
  displayName: string;
  createdRevision: number;
  entityCount: number;
  depth: number;
}

/**
 * The editor's projection of `content.prefabs` + `content.behaviors`.
 * Definitions are stored whole (they are the override/materialization source);
 * declarations are stored whole (they are the only schema source for the
 * property controls).
 */
export class PrefabProjection {
  private definitions = new Map<string, PrefabDefinition>();
  private behaviors = new Map<string, BehaviorDeclarationView>();

  /** Start again from these definitions and scripts. */
  hydrate(definitions: readonly PrefabDefinition[], behaviors: readonly BehaviorRecord[]): void {
    this.definitions.clear();
    this.put(definitions);
    this.hydrateBehaviors(behaviors);
  }

  /** The project's scripts, all of them (every full state carries them; the definitions are read by id). */
  hydrateBehaviors(behaviors: readonly BehaviorRecord[]): void {
    this.behaviors.clear();
    for (const b of behaviors) this.behaviors.set(b.behaviorId, toDeclarationView(b));
  }

  /**
   * Add or replace definitions read by id (a list shows the index; a
   * definition is read when it is used). One read again and unchanged stays
   * the same object, so nothing made from it is made again.
   */
  put(definitions: readonly PrefabDefinition[]): void {
    for (const d of definitions) {
      const next = cloneDefinition(d);
      if (!deepEqual(this.definitions.get(d.prefabId), next)) this.definitions.set(d.prefabId, next);
    }
  }

  /** Let go of prefabs the project no longer has. */
  drop(prefabIds: readonly string[]): void {
    for (const id of prefabIds) this.definitions.delete(id);
  }

  /** Whether a prefab's definition is read. */
  has(prefabId: string): boolean {
    return this.definitions.has(prefabId);
  }

  /** Ascending `prefabId` order (the definitions read so far). */
  listDefinitions(): PrefabDefinition[] {
    return [...this.definitions.values()].sort((a, b) => (a.prefabId < b.prefabId ? -1 : a.prefabId > b.prefabId ? 1 : 0));
  }

  listSummaries(): PrefabSummaryView[] {
    return this.listDefinitions().map((d) => ({
      prefabId: d.prefabId,
      displayName: d.displayName,
      createdRevision: d.createdRevision,
      entityCount: d.entityCount,
      depth: d.depth,
    }));
  }

  getDefinition(prefabId: string): PrefabDefinition | undefined {
    return this.definitions.get(prefabId);
  }

  get prefabCount(): number {
    return this.definitions.size;
  }

  /** The ids of the definitions read so far (a new id is checked against the index, not this). */
  ids(): string[] {
    return this.listDefinitions().map((d) => d.prefabId);
  }

  /** Ascending `behaviorId` order. */
  listDeclarations(): BehaviorDeclarationView[] {
    return [...this.behaviors.values()].sort((a, b) => (a.behaviorId < b.behaviorId ? -1 : a.behaviorId > b.behaviorId ? 1 : 0));
  }

  getBehavior(behaviorId: string): BehaviorDeclarationView | undefined {
    return this.behaviors.get(behaviorId);
  }

  getDeclaration(behaviorId: string): PropertyDeclaration | undefined {
    return this.behaviors.get(behaviorId)?.declaration;
  }

  /** The `behaviorId → declaration` map the planners consume. */
  declarationMap(): Map<string, PropertyDeclaration> {
    const m = new Map<string, PropertyDeclaration>();
    for (const [id, b] of this.behaviors) m.set(id, b.declaration);
    return m;
  }

  /**
   * The acknowledged script sources: read with the scripts at a full state
   * (`queryBehaviors` with `includeTrust`) and advanced by
   * `acknowledgeBehaviorTrust` change records (an acknowledgment, a
   * revocation, their undo), which carry the whole list.
   */
  private trust: TrustEntry[] = [];

  /** The list a full state read. */
  hydrateTrust(entries: readonly TrustEntry[]): void {
    this.trust = entries.map((e) => ({ ...e }));
  }

  listTrust(): TrustEntry[] {
    return this.trust.map((e) => ({ ...e }));
  }

  isDigestAcknowledged(sourceDigest: string): boolean {
    return this.trust.some((e) => e.sourceDigest === sourceDigest);
  }

  get behaviorCount(): number {
    return this.behaviors.size;
  }

  /**
   * Apply one applied change record. Definition/declaration changes update
   * this projection; scene changes leave it untouched. Returns whether the
   * projection changed.
   */
  applyChange(change: ChangeData): boolean {
    switch (change.type) {
      case 'createPrefab': {
        this.definitions.set(change.prefabId, cloneDefinition(change.definition));
        return true;
      }
      case 'updatePrefab': {
        // New contents under the same id; copies already placed are untouched.
        this.definitions.set(change.prefabId, cloneDefinition(change.next));
        return true;
      }
      case 'prefabLinkEdit': {
        // An apply changes the prefabs it wrote overrides into.
        for (const p of change.prefabs ?? []) this.definitions.set(p.prefabId, cloneDefinition(p.next));
        return (change.prefabs ?? []).length > 0;
      }
      case 'removePrefab': {
        // The undo of a capture: the definition disappears; materialized copies
        // and their `components.prefab` provenance are untouched.
        return this.definitions.delete(change.prefabId);
      }
      case 'deleteResources': {
        let changed = false;
        for (const { kind, ids } of change.removed) {
          const held = kind === 'prefab' ? this.definitions : kind === 'behavior' ? this.behaviors : null;
          if (held !== null) for (const id of ids) changed = held.delete(id) || changed;
        }
        return changed;
      }
      case 'publishBehavior': {
        const next = change.next;
        if (next === null) return this.behaviors.delete(change.behaviorId);
        this.behaviors.set(change.behaviorId, toDeclarationView(next));
        return true;
      }
      case 'setScriptLibrary':
      case 'setScriptLibraries': {
        // The scripts recompiled against the changed library (their new records).
        for (const b of change.behaviors) this.behaviors.set(b.behaviorId, toDeclarationView(b.next));
        return change.behaviors.length > 0;
      }
      case 'graphEdit': {
        // A visual script's graph advances from the change's ops
        // (the backend applied and validated the same ops).
        if (change.owner.kind !== 'behavior') return false;
        // `<behaviorId>#<functionId>` is one of the script's functions
        // (it exists while it has nodes, like the backend's record).
        const target = parseBehaviorOwnerId(change.owner.id);
        const b = this.behaviors.get(target.behaviorId);
        if (b === undefined || b.graph === undefined) throw new Error(`stale visual script "${change.owner.id}"`);
        if (target.functionId === null) {
          const next = applyGraphOpsLocal(b.graph, change.ops);
          if (next === null) throw new Error(`stale visual script "${change.owner.id}"`);
          this.behaviors.set(b.behaviorId, { ...b, graph: next });
          return true;
        }
        const fid = target.functionId;
        const current = b.functions?.find((f) => f.functionId === fid)?.graph ?? { nodes: [], edges: [] };
        const next = applyGraphOpsLocal(current, change.ops);
        if (next === null) throw new Error(`stale visual script function "${change.owner.id}"`);
        const functions = (b.functions ?? []).filter((f) => f.functionId !== fid);
        if (next.nodes.length > 0) functions.push({ functionId: fid, graph: next });
        functions.sort((x, y) => (x.functionId < y.functionId ? -1 : x.functionId > y.functionId ? 1 : 0));
        const view: BehaviorDeclarationView = { ...b, functions };
        if (functions.length === 0) delete view.functions;
        this.behaviors.set(b.behaviorId, view);
        return true;
      }
      case 'acknowledgeBehaviorTrust': {
        // Full entry arrays in the direction applied.
        this.trust = change.next.map((e) => ({ ...e }));
        return true;
      }
      // Every other change is scene-only or carries no definition/declaration:
      // `instantiatePrefab` materializes copies (it never edits a definition).
      default:
        return false;
    }
  }
}

function toDeclarationView(b: BehaviorRecord): BehaviorDeclarationView {
  return {
    behaviorId: b.behaviorId,
    displayName: b.displayName,
    declaration: { properties: b.declaration.properties.map((p) => ({ ...p })) },
    source: b.source === null ? null : { ...b.source, requiredModules: [...b.source.requiredModules], ...(b.source.ownedTransforms !== undefined ? { ownedTransforms: [...b.source.ownedTransforms] } : {}) },
    publishedRevision: b.publishedRevision,
    ...(b.graph !== undefined ? { graph: structuredClone(b.graph) } : {}),
    ...(b.functions !== undefined && b.functions.length > 0 ? { functions: structuredClone(b.functions) } : {}),
  };
}

/**
 * A deep copy of the whole definition: it is what copies are placed from, so
 * every field of it (tags, the gameplay components, the part counter) stays.
 */
function cloneDefinition(d: PrefabDefinition): PrefabDefinition {
  return structuredClone(d);
}
